import { createAn2Game } from './an2-game.js';
// 3手と自動巻き上げは案2そのもの。結果で止め、明示的な再挑戦を待つ。
export function createAn3Session() {
  let game = null;
  let screen = 'start';
  let plays = 0;
  let wins = 0;
  let result = null;
  return {
    start(mechanism) {
      if (screen === 'playing') return false;
      game = createAn2Game(mechanism); screen = 'playing'; result = null;
      return true;
    },
    press(control) { return screen === 'playing' && game.press(control); },
    release(control) { return screen === 'playing' && game.release(control); },
    releaseActive() { if (screen === 'playing') game.releaseActive(); },
    update(state) {
      if (screen === 'playing') {
        game.update(state);
        const view = game.inspect();
        if (view.history.length) {
          result = view.history[0].outcome;
          plays += 1; if (result === 'win') wins += 1;
          screen = 'result';
        }
      }
      return this.inspect();
    },
    inspect() {
      const view = game?.inspect() || { phase: 'start', active: null, used: {}, canPress: {} };
      return { ...view, screen, plays, wins, result,
        canPress: screen === 'playing' ? view.canPress : {},
      };
    },
    events() { return game?.events() || []; },
  };
}
