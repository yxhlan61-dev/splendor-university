import { createGame } from '../src/game.js';
import { hydrateAIPlayers, runNextAIAction, AI_LEVEL_ORDER } from '../src/ai.js';

// node scripts/arena.js 200 runs each deal once per starting seat.
// An optional third argument names a baseline AI module relative to this file.
const rounds = Number(process.argv[2] || 20);
if (!Number.isSafeInteger(rounds) || rounds < 1) throw Error('Expected a positive number of deals');
const baseline = process.argv[3] ? await import(process.argv[3]) : null;
const groups = baseline ? AI_LEVEL_ORDER.map(level => [level, level]) : [
  ...AI_LEVEL_ORDER.slice(1).map((level, i) => [AI_LEVEL_ORDER[i], level]),
  AI_LEVEL_ORDER.slice(1), AI_LEVEL_ORDER,
];

function play(levels, firstPlayerIndex, seed) {
  let state = seed;
  const rng = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32);
  const game = createGame({ playerCount: levels.length, firstPlayerIndex, rng });
  hydrateAIPlayers(game, levels.map((aiLevel, index) => ({ index, aiLevel })));
  for (let step = 0; step < 200 * levels.length && game.phase !== 'game_over'; step++) {
    const seat = game.phase === 'discard_tokens' ? game.pendingDiscardPlayerIndex : game.currentPlayerIndex;
    const run = baseline && seat === 0 ? baseline.runNextAIAction : runNextAIAction;
    const move = run(game, rng);
    if (!move) throw Error('No move for seed ' + seed);
    if (levels[seat] === 'haiku' && move.action.type.startsWith('reserve')) throw Error('Haiku reserved');
  }
  return game;
}

for (const levels of groups) {
  const wins = levels.map(() => 0);
  let unfinished = 0;
  for (let seed = 1; seed <= rounds; seed++) {
    for (let first = 0; first < levels.length; first++) {
      const game = play(levels, first, seed);
      if (game.phase !== 'game_over') {
        console.warn('Turn limit reached', { seed, first, levels });
        unfinished++;
        process.exitCode = 1;
      }
      for (const winner of game.winners) wins[game.players.indexOf(winner)] += 1 / game.winners.length;
    }
  }
  console.log(levels.join('/'), wins, { unfinished });
}
