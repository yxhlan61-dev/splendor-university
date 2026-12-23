import {
  buyCard,
  canBuyCard,
  discardToken,
  getPaymentOptions,
  getPermanentCounts,
  reserveBlindCard,
  reserveMarketCard,
  takeDifferent,
  takeSame,
  totalTokens,
} from './game.js';
import { TOKEN_SUPPLY_BY_PLAYERS, RESERVE_LIMIT, TASK_TYPES, TOKEN_LIMIT, TOKEN_TYPES, WINNING_HAPPINESS } from './data.js';

export const AI_ACTION_DELAY_MS = 2000;

export const AI_LEVELS = {
  haiku: {
    id: 'haiku',
    name: 'haiku',
    label: '初级 AI · haiku',
    description: '瞄准一张容易到手的牌，不预留。',
  },
  sonnet: {
    id: 'sonnet',
    name: 'sonnet',
    label: '中级 AI · sonnet',
    description: '规划永久折扣和得分牌，用预留补万能卡。',
  },
  opus: {
    id: 'opus',
    name: 'opus',
    label: '高级 AI · opus',
    description: '观察对手可购买的牌，拦截冲线并安排下一手。',
  },
  fable: {
    id: 'fable',
    name: 'fable',
    label: '顶级 AI · fable',
    description: '评估机遇优势、备选路线和对手的终局威胁。',
  },
};

export const AI_LEVEL_ORDER = ['haiku', 'sonnet', 'opus', 'fable'];

export function normalizeAILevel(level) {
  return AI_LEVELS[level] ? level : 'haiku';
}

export function makeAIPlayerName(level) {
  return AI_LEVELS[normalizeAILevel(level)].name;
}

export function isAIPlayer(player) {
  return Boolean(player?.isAI || player?.aiLevel);
}

export function decorateAIPlayer(player, level) {
  const aiLevel = normalizeAILevel(level);
  player.isAI = true;
  player.aiLevel = aiLevel;
  player.name = makeAIPlayerName(aiLevel);
  return player;
}

export function hydrateAIPlayers(game, aiSeats = []) {
  if (!game) return game;
  for (const seat of aiSeats || []) {
    const index = Number(seat?.index);
    if (!Number.isInteger(index) || !game.players[index]) continue;
    decorateAIPlayer(game.players[index], seat.aiLevel || seat.level);
  }
  return game;
}

function allVisibleCards(game) {
  return [
    ...game.market.level2.map((card) => ({ card, source: 'market', level: 2 })),
    ...game.market.level1.map((card) => ({ card, source: 'market', level: 1 })),
  ];
}

function ownReservedCards(player) {
  return (player.reservedCards || []).map((card) => ({ card, source: 'reserved', level: card.level || 1 }));
}

function safeApply(game, action, rng = Math.random) {
  try {
    switch (action.type) {
      case 'buyCard':
        return buyCard(game, action.payload.instanceId, action.payload.optionIndex || 0, rng);
      case 'reserveMarket':
        reserveMarketCard(game, action.payload.level, action.payload.instanceId);
        return null;
      case 'reserveBlind':
        reserveBlindCard(game, action.payload.level);
        return null;
      case 'takeSame':
        takeSame(game, action.payload.tokenType);
        return null;
      case 'takeDifferent':
        takeDifferent(game, action.payload.types || []);
        return null;
      case 'discardToken':
        discardToken(game, action.payload.tokenType);
        return null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

function combinations(items, size, start = 0, prefix = []) {
  if (prefix.length === size) return [prefix];
  const result = [];
  for (let i = start; i < items.length; i += 1) {
    result.push(...combinations(items, size, i + 1, [...prefix, items[i]]));
  }
  return result;
}

// Estimate collection time separately from the purchase turn. A pair is legal
// only while four remain. A shortage must be covered by wilds or discounts.
function distance(card, tokens, discounts, supply) {
  let cost = 0, missing = 0, blocked = 0, longest = 0;
  const flex = card.flexCost;
  if (flex?.type === 'abc-total') {
    cost = Math.max(0, flex.amount - discounts.a - discounts.b - discounts.c);
    missing = Math.max(0, cost - tokens.a - tokens.b - tokens.c);
    blocked = Math.max(0, missing - supply.a - supply.b - supply.c);
  } else if (flex?.type === 'same-kind') {
    let best = Infinity;
    for (const type of TASK_TYPES) {
      const need = Math.max(0, flex.amount - discounts[type]);
      const gap = Math.max(0, need - tokens[type] - tokens.wild);
      const shortage = Math.max(0, gap - supply[type]);
      const score = gap + 1.5 * shortage;
      if (score < best) {
        best = score;
        cost = need;
        missing = gap + tokens.wild;
        blocked = shortage + tokens.wild;
        longest = gap;
      }
    }
  } else {
    for (const type of TASK_TYPES) {
      const need = Math.max(0, (card.cost[type] || 0) - discounts[type]);
      const gap = Math.max(0, need - tokens[type]);
      cost += need;
      missing += gap;
      blocked += Math.max(0, gap - supply[type]);
      const pairs = Math.min(Math.floor(gap / 2), Math.max(0, Math.floor((supply[type] - 2) / 2)));
      longest = Math.max(longest, gap - pairs);
    }
  }
  const gap = Math.max(0, missing - tokens.wild);
  const shortage = Math.max(0, blocked - tokens.wild);
  const turns = Math.max(Math.ceil(gap / 3), flex ? longest : longest - tokens.wild);
  return { gap, turns, shortage, excess: Math.max(0, cost - TOKEN_LIMIT) };
}

function tokenActions(supply) {
  const available = TASK_TYPES.filter(t => supply[t] > 0);
  const actions = available.filter(t => supply[t] >= 4)
    .map(t => ({ type: 'takeSame', payload: { tokenType: t }, tokenTypes: [t, t] }));
  for (const types of combinations(available, Math.min(3, available.length))) {
    actions.push({ type: 'takeDifferent', payload: { types }, tokenTypes: types });
  }
  return actions;
}

function bestOf(items, score) {
  let best = null, value = -Infinity;
  for (const item of items) {
    const next = score(item);
    if (next > value) {
      best = item;
      value = next;
    }
  }
  return best;
}

function buyAction(entry, optionIndex) {
  const { card, source, level } = entry;
  return { card, source, level, type: 'buyCard', payload: { instanceId: card.instanceId, optionIndex } };
}

// Haiku commits to one nearby card. It has no reservation actions at all.
function haikuValue(card, tokens, discounts, supply) {
  const { gap, excess, shortage } = distance(card, tokens, discounts, supply);
  return (gap === 0 ? 10 : 0) + 0.55 * card.happiness - gap - excess * 2 - shortage * 2;
}

// At the hand limit, check the actual discard policy. Reject a pickup
// that would simply return the same tokens when another move changes the hand.
function avoidEmptyTurn(game, plan, candidates) {
  if (totalTokens(plan.player.tokens) !== TOKEN_LIMIT) return bestOf(candidates, x => x.score)?.action;
  candidates.sort((a,b) => b.score - a.score);
  for (const { action } of candidates) {
    if (!action.tokenTypes) return action;
    const tokens = { ...plan.player.tokens }, supply = { ...game.supply };
    for (const t of action.tokenTypes) {
      tokens[t]++;
      supply[t]--;
    }
    for (let n = 0; n < action.tokenTypes.length; n++) {
      const t = discardChoice(plan, tokens, supply);
      tokens[t]--;
      supply[t]++;
    }
    if (TOKEN_TYPES.some(t => tokens[t] !== plan.player.tokens[t])) return action;
  }
  return candidates[0]?.action;
}

function chooseHaiku(game, player) {
  const cards = allVisibleCards(game);
  const discounts = getPermanentCounts(player);
  const evaluate = (card, tokens) => haikuValue(card, tokens, discounts, game.supply);
  const affordable = cards.filter(({card}) => (!game.endgameTriggered || card.happiness) && canBuyCard(player, card));
  if (affordable.length) return buyAction(bestOf(affordable, x => x.card.happiness), 0);
  const target = bestOf(cards, x => evaluate(x.card, player.tokens));
  const candidates = tokenActions(game.supply).map(action => {
    const tokens = { ...player.tokens };
    for (const t of action.tokenTypes) tokens[t]++;
    const score = (target ? evaluate(target.card, tokens) : 0) + action.tokenTypes.length * 0.05;
    return { action, score };
  });
  return avoidEmptyTurn(game, { player, cards, discounts, level: 'haiku' }, candidates);
}

function makePlan(game, player, level) {
  const expert = level === 'fable';
  const tactical = expert || level === 'opus';
  const discounts = getPermanentCounts(player);
  const rivals = tactical ? game.players.filter(p => p !== player && p.active !== false &&
    (!game.endgameTriggered || p.turnsTaken === player.turnsTaken)) : [];
  const rivalCounts = rivals.map(getPermanentCounts);
  const lead = Math.max(player.happiness, ...rivals.map(p => p.happiness));
  const early = Math.max(0, 1 - lead / WINNING_HAPPINESS);
  // Count scarcity from the public supply, without seat-specific roles.
  // A colour already in several hands is a poor speculative investment.
  const crowding = {};
  for (const t of TASK_TYPES) {
    const pool = TOKEN_SUPPLY_BY_PLAYERS[game.players.length][t] - player.tokens[t];
    crowding[t] = game.players.length > 2 && pool > 0 ? Math.max(0, 1 - game.supply[t] / pool) : 0;
  }
  const cards = [...allVisibleCards(game), ...ownReservedCards(player)];
  const demand = Object.fromEntries(TASK_TYPES.map(t => [t, 0]));
  for (const {card} of cards) {
    for (const t of TASK_TYPES) {
      if ((card.cost[t] || 0) > discounts[t] || (card.flexCost?.type === 'abc-total' && 'abc'.includes(t))) {
        demand[t] += card.level === 2 ? 2 : 1;
      }
    }
  }
  for (const entry of cards) {
    const {card, source} = entry;
    const contenders = source === 'market' ? rivals.filter(p => canBuyCard(p, card)) : [];
    entry.danger = contenders.some(p => p.happiness + card.happiness >= WINNING_HAPPINESS);
    // Only players who have not acted this round can answer a finish.
    entry.replies = contenders.filter(p => p.turnsTaken === player.turnsTaken);
    entry.contested = contenders.length > 0;
    entry.finishes = card.happiness > 0 && player.happiness + card.happiness >= WINNING_HAPPINESS;
    entry.engine = card.attribute ? 1.6 + Math.min(2, demand[card.attribute] * 0.22) : 0;
    if (expert && card.attribute) {
      // Two of six events reward the unique student-work leader. Entertainment
      // has no event, but repeated one-point cards can become free.
      const t = card.attribute;
      const rivalMax = Math.max(0, ...rivalCounts.map(counts => counts[t]));
      if (t !== 'e' && discounts[t] <= rivalMax && discounts[t] + 1 >= rivalMax) {
        entry.engine += t === 'c' ? 2.4 : 1.1;
      }
      if (t === 'a' && discounts.a < 3) entry.engine += 1.4;
    }
    entry.value = card.happiness * 2.6 + entry.engine * early;
    // Cheap scoring cards both score now and discount future copies.
    if (card.level === 1 && card.happiness) {
      entry.value += early * (discounts[card.attribute] < 3 ? 1.7 : 0.5);
    }
  }
  return { cards, player, discounts, tactical, expert, demand, level, crowding };
}

// Evaluate the next purchase from the resources left after this action.
// Exclude cards above hand capacity until a permanent discount unlocks them.
function prospects(plan, tokens, discounts, supply, bought = null, held = null) {
  let first = 0, second = 0;
  for (const entry of plan.cards) {
    if (entry === bought) continue;
    const {gap, turns, shortage, excess} = distance(entry.card, tokens, discounts, supply);
    if (excess) continue;
    const secured = entry === held || entry.source === 'reserved';
    const risk = entry.contested && !secured ? 0.4 : 1;
    let value = entry.value / (1 + 0.38 * turns + 0.13 * gap + 0.65 * shortage);
    if (plan.tactical && entry.card.happiness + plan.player.happiness + (bought?.card.happiness || 0) >= WINNING_HAPPINESS) {
      value += gap === 0 ? 45 : 12 / (1 + gap + shortage);
    }
    value *= risk;
    if (value > first) {
      second = first;
      first = value;
    } else if (value > second) second = value;
  }
  return first + second * (plan.expert ? 0.28 : 0.12);
}

function discardChoice(plan, tokens, supply) {
  return bestOf(TOKEN_TYPES.filter(t => tokens[t] > 0), t => {
    const after = { ...tokens, [t]: tokens[t] - 1 };
    if (plan.level === 'haiku') {
      // Break a deadlock when each player is hoarding a different colour.
      const value = Math.max(0, ...plan.cards.map(({card}) =>
        haikuValue(card, after, plan.discounts, { ...supply, [t]: supply[t] + 1 }) + 10));
      return value + tokens[t] * 0.15 + (tokens[t] >= 5 ? 2.5 : 0) - (t === 'wild' ? 3 : 0);
    }
    return prospects(plan, after, plan.discounts, supply) - (t === 'wild' ? 3 : plan.demand[t] * 0.04);
  });
}

// Estimate the final ranking against visible replies. Fewer development
// cards break a tie. Never inspect an opponent's hand or the upcoming refill.
function finalRank(plan, bought) {
  const points = plan.player.happiness + bought.card.happiness;
  let result = 1;
  for (const entry of plan.cards) {
    if (entry === bought) continue;
    for (const rival of entry.replies) {
      const lead = points - rival.happiness - entry.card.happiness;
      if (lead < 0 || (lead === 0 && rival.ownedCards.length < plan.player.ownedCards.length)) return -1;
      if (lead === 0 && rival.ownedCards.length === plan.player.ownedCards.length) result = 0;
    }
  }
  return result;
}

function chooseStrategic(game, player, level) {
  const plan = makePlan(game, player, level);
  const { cards, discounts, tactical, expert } = plan;
  const candidates = [];
  const add = (action, score) => candidates.push({action, score});
  const load = totalTokens(player.tokens);
  const canReserve = player.reservedCards.length < RESERVE_LIMIT;
  const hasWild = game.supply.wild > 0;
  for (const entry of cards) {
    const { card, source, danger, contested, finishes } = entry;
    const options = getPaymentOptions(player, card);
    options.forEach(({pay}, index) => {
      const tokens = { ...player.tokens }, supply = { ...game.supply }, next = { ...discounts };
      for (const t of TOKEN_TYPES) {
        tokens[t] -= pay[t];
        supply[t] += pay[t];
      }
      if (card.attribute) next[card.attribute]++;
      const cost = totalTokens(pay);
      const follow = prospects(plan, tokens, next, supply, entry);
      let score = entry.value + follow * 0.65 - cost * 0.52 - pay.wild * 0.4;
      if (load >= 9) score += 2;
      if (source === 'reserved') score += 0.35;
      if (contested) score += 0.6 * card.happiness;
      if (danger) score += 150;
      if (finishes || (game.endgameTriggered && card.happiness > 0)) {
        const rank = expert ? finalRank(plan, entry) : 0;
        score = 1000 + (rank + 1) * 1500 + card.happiness * 200 + Number(danger) * 100 + score * 0.01;
        // Delay a losing finish only if we can actually remove the threat.
        if (rank < 0 && !game.endgameTriggered && canReserve) {
          const threats = cards.filter(x => x.danger && x.replies.length);
          if (threats.length === 1 && threats[0].card.attribute) score = 90;
        }
      } else if (game.endgameTriggered) {
        score = danger ? 100 : -1;
      }
      add(buyAction(entry, index), score);
    });
    if (game.endgameTriggered && !danger) continue;
    if (!canReserve || source !== 'market' || !card.attribute || options.length) continue;
    if (!danger && (!hasWild || (!load && !player.ownedCards.length))) continue;
    const tokens = { ...player.tokens, wild: player.tokens.wild + Number(hasWild) };
    const {gap, excess} = distance(card, player.tokens, discounts, game.supply);
    let score = prospects(plan, tokens, discounts, game.supply, null, entry) * 0.65;
    if (expert && !excess) score += card.happiness * 0.12 / (1 + gap * 0.3);
    score += 0.45 - player.reservedCards.length * 0.65 + (load >= 9 ? 1.1 : 0);
    if (contested) score += card.happiness * (expert ? 0.95 : 0.55);
    if (tactical && finishes && gap > 3 && !excess && !player.reservedCards.length) score += 2;
    if (danger) score += 130;
    add({ type: 'reserveMarket', level: card.level, card, payload: {level: card.level, instanceId: card.instanceId} }, score);
  }
  for (const action of tokenActions(game.supply)) {
    const tokens = { ...player.tokens }, supply = { ...game.supply };
    for (const t of action.tokenTypes) {
      tokens[t]++;
      supply[t]--;
    }
    const overflow = Math.max(0, load + action.tokenTypes.length - TOKEN_LIMIT);
    let score = prospects(plan, tokens, discounts, supply) * 0.65;
    score += (action.tokenTypes.length - overflow) * 0.45 - overflow * 0.18;
    for (const t of action.tokenTypes) {
      score += Math.min(0.16, plan.demand[t] * 0.02) / tokens[t];
      // Prefer a less crowded alternative for filler tokens. Keep pursuing
      // a concrete payoff when the pick unlocks a purchase.
      if (tokens[t] >= 2 && player.happiness === 0) score -= plan.crowding[t] * 0.85;
    }
    add(action, score);
  }
  return avoidEmptyTurn(game, plan, candidates);
}

export function chooseAIAction(game, playerIndex = game.currentPlayerIndex) {
  if (!game || game.phase === 'game_over') return null;
  const player = game.players[playerIndex];
  if (!isAIPlayer(player) || player.active === false) return null;
  const level = normalizeAILevel(player.aiLevel);

  if (game.phase === 'discard_tokens') {
    if (game.pendingDiscardPlayerIndex !== playerIndex) return null;
    const tokenType = discardChoice(makePlan(game, player, level), player.tokens, game.supply);
    return tokenType ? { type: 'discardToken', payload: { tokenType } } : null;
  }
  if (game.phase !== 'player_action' || game.currentPlayerIndex !== playerIndex) return null;

  if (level === 'haiku') return chooseHaiku(game, player);
  return chooseStrategic(game, player, level);
}

export function applyAIAction(game, action, rng = Math.random) {
  if (!action) return null;
  return safeApply(game, action, rng);
}

export function runNextAIAction(game, rng = Math.random) {
  const playerIndex = game?.phase === 'discard_tokens' ? game.pendingDiscardPlayerIndex : game?.currentPlayerIndex;
  if (!Number.isInteger(playerIndex)) return null;
  const action = chooseAIAction(game, playerIndex);
  if (!action) return null;
  const result = applyAIAction(game, action, rng);
  return { action, result, playerIndex };
}

export function runAIActions(game, { maxActions = 60, onAction = null, rng = Math.random } = {}) {
  const results = [];
  for (let step = 0; step < maxActions; step += 1) {
    const item = runNextAIAction(game, rng);
    if (!item) break;
    results.push(item);
    onAction?.(item);
    if (game.phase === 'game_over') break;
  }
  return results;
}
