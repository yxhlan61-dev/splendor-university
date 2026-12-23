import { createGame, canBuyCard, buyCard, reserveMarketCard, takeSame, takeDifferent,
  discardToken, totalTokens, getPermanentCounts } from '../src/game.js';
import { AI_LEVEL_ORDER, hydrateAIPlayers } from '../src/ai.js';
import { TASK_TYPES, TOKEN_LIMIT } from '../src/data.js';

// node scripts/entertainment.js 100 2001 [AI module] [lineup regex] [minimum opening entertainment cards]
// The first seat plays entertainment. wins is its fractional win count.
// shared counts games with 3 consecutive samples at seat zero's turn
// where every AI is scoreless and holds >=2 of the same a or b resource.
// stalled counts 3 consecutive unchanged hands and card counts for one AI.
// median reports first scoring turn among seats that scored, by seat.
const { runNextAIAction } = await import(process.argv[4] || '../src/ai.js');
const deals = Number(process.argv[2] || 50);
const start = Number(process.argv[3] || 1);
const minimum = Number(process.argv[6] || 0);
if (!Number.isSafeInteger(deals) || deals < 1 || !Number.isSafeInteger(start) ||
    !Number.isInteger(minimum) || minimum < 0 || minimum > 5) throw Error('Invalid simulation parameters');
const priority = ['e', 'd', 'c', 'a', 'b'];

// Both opponents ignore other seats. Pure buys only entertainment points,
// social discounts and related big cards. Hybrid cashes in any affordable
// high card and cycles the level-one market when the route dries up.
function entertainment(game, hybrid, rng) {
  const p = game.players[0], t = p.tokens;
  if (game.phase === 'discard_tokens') {
    const order = ['b','a','c','d','e','wild'];
    const discard = order.find(k => t[k] > (k === 'd' || k === 'e' ? 4 : k === 'wild' ? 10 : 1))
      || order.find(k => t[k]);
    return discardToken(game, discard);
  }
  const owned = getPermanentCounts(p);
  const low = [...game.market.level1, ...p.reservedCards];
  const small = low.filter(c => c.attribute === 'e');
  const big = game.market.level2.filter(c => hybrid || ['d','e'].includes(c.attribute) || c.flexCost?.type === 'same-kind')
    .sort((a,b) => b.happiness - a.happiness);
  const available = c => canBuyCard(p, c);
  const buy = big.find(available) || small.find(available)
    || (owned.d < 2 && low.find(c => c.attribute === 'd' && available(c)));
  if (buy) return buyCard(game, buy.instanceId, 0, rng);
  const reserve = game.market.level1.find(c => c.attribute === 'e');
  if (reserve && p.reservedCards.length < 3 && game.supply.wild) {
    return reserveMarketCard(game, 1, reserve.instanceId);
  }
  if (hybrid && !small.length) {
    const social = game.market.level1.find(c => c.attribute === 'd');
    if (social && owned.d < 2 && game.supply.wild && p.reservedCards.length < 3) {
      return reserveMarketCard(game, 1, social.instanceId);
    }
    const cycle = low.find(available);
    if (cycle && totalTokens(t) >= 5) return buyCard(game, cycle.instanceId, 0, rng);
    const need = (c,k) => Math.max(0, (c.cost[k] || 0) - owned[k] - t[k]);
    const gap = c => TASK_TYPES.reduce((n,k) => n + need(c,k), 0) - t.wild;
    const route = [...big.filter(c => !c.flexCost && ['e','d'].includes(c.attribute) && gap(c) <= 4),
      ...low.filter(c => c.attribute === 'd' && owned.d < 2), ...low.filter(c => !available(c))]
      .find(c => gap(c) > 0 && TASK_TYPES.every(k => need(c,k) <= game.supply[k] + t.wild));
    if (route) {
      const double = priority.find(k => need(route,k) >= 2 && game.supply[k] >= 4);
      if (double) return takeSame(game, double);
      const types = priority.filter(k => game.supply[k]).sort((a,b) => need(route,b) - need(route,a));
      return takeDifferent(game, types.slice(0,3));
    }
  }
  const target = small[0];
  const pair = ['e','d'].find(k => game.supply[k] >= 4 &&
    t[k] + owned[k] < (target ? target.cost[k] || 0 : k === 'e' ? 7 : 5));
  if (pair) return takeSame(game, pair);
  takeDifferent(game, priority.filter(k => game.supply[k]).slice(0,3));
}

function simulate(levels, hybrid, seed, firstPlayerIndex, stats) {
  let state = seed;
  const rng = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32;
  const game = createGame({ playerCount: levels.length + 1, firstPlayerIndex, rng });
  if (game.market.level1.filter(c => c.attribute === 'e').length < minimum) return;
  hydrateAIPlayers(game, levels.map((aiLevel, i) => ({ index: i+1, aiLevel })));
  const bots = game.players.slice(1);
  const first = game.players.map(() => 0);
  const taken = game.players.map(() => []);
  const same = game.players.map(() => 0);
  const last = game.players.map(() => '');
  let stalled = false, shared = false;
  const streak = { a:0, b:0 };
  for (let step = 0; step < 200 * game.players.length && game.phase !== 'game_over'; step++) {
    const main = game.phase === 'player_action';
    const i = main ? game.currentPlayerIndex : game.pendingDiscardPlayerIndex;
    const p = game.players[i];
    if (main && i === 0 && bots.length > 1) {
      for (const k of ['a','b']) {
        streak[k] = bots.every(b => b.tokens[k] >= 2 && !b.happiness) ? streak[k]+1 : 0;
        if (streak[k] >= 3) shared = true;
      }
    }
    if (i === 0) entertainment(game, hybrid, rng);
    else {
      if (main) {
        const key = [p.ownedCards.length, p.reservedCards.length, ...Object.values(p.tokens)].join(',');
        same[i] = last[i] === key ? same[i]+1 : 0;
        if (same[i] >= 3) stalled = true;
        last[i] = key;
      }
      const move = runNextAIAction(game, rng);
      if (!move || (p.aiLevel === 'haiku' && move.action.type.startsWith('reserve'))) throw Error('Invalid AI action');
      if (main && taken[i].length < 3 && move.action.tokenTypes) taken[i].push(move.action.tokenTypes.slice().sort().join(''));
    }
    if (p.happiness && !first[i]) first[i] = p.turnsTaken + Number(game.phase === 'discard_tokens');
  }
  stats.games++;
  stats.small += game.players[0].ownedCards.filter(c => c.level === 1 && c.happiness).length;
  stats.capped += Number(game.players.some(p => totalTokens(p.tokens) > TOKEN_LIMIT));
  if (!game.winners.length) stats.unfinished++;
  if (game.winners.includes(game.players[0])) stats.wins += 1/game.winners.length;
  stats.stalled += Number(stalled);
  stats.shared += Number(shared);
  stats.mirror += Number(taken[1].length === 3 && taken.slice(1).every(x => x.join() === taken[1].join()));
  stats.zero += Number(bots.every(b => !b.happiness));
  stats.zero10 += Number(bots.every((b,i) => !first[i+1] || first[i+1] > 10));
  for (const [i, turn] of first.entries()) {
    if (turn) stats.first[i].push(turn);
  }
}

for (const hybrid of [true,false]) {
  for (const levels of [...AI_LEVEL_ORDER.map(l => [l]), AI_LEVEL_ORDER.slice(2), AI_LEVEL_ORDER.slice(1),
    ...AI_LEVEL_ORDER.slice(1).map(l => [l,l,l])]) {
    if (process.argv[5] && !levels.join('/').match(process.argv[5])) continue;
    const stats = { games:0, small:0, capped:0, wins:0, unfinished:0, stalled:0, shared:0, mirror:0, zero:0, zero10:0,
      first: Array.from({length:levels.length+1}, () => []) };
    for (let seed=start; seed<start+deals; seed++) {
      for (let first=0; first<=levels.length; first++) simulate(levels, hybrid, seed, first, stats);
    }
    if (stats.unfinished || stats.capped || !stats.games) process.exitCode = 1;
    const median = stats.first.map(x => x.sort((a,b)=>a-b)[Math.floor(x.length/2)]);
    delete stats.first;
    if (levels.length === 1) { delete stats.shared; delete stats.mirror; }
    console.log(hybrid ? 'hybrid' : 'pure', levels.join('/'), JSON.stringify({...stats, median}));
  }
}
