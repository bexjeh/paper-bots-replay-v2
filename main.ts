// Paper Bots replay entry: a sniper bot that buys new pump.fun curves early
// (0-3 slots after creation) only when the early tape looks organic, and
// exits full positions at +10% / -20% against the filled entry price.
//
// The wire is owned by the kit shim (vendor/makefun-bot.ts): it reads one JSON
// line per batch from stdin, keeps state current, and writes exactly one reply
// per batch. This file only hands the shim the strategy. No clock, no
// environment, no randomness: the same replay always yields the same orders.

import { runBot } from "./vendor/makefun-bot.ts";
import { Sniper } from "./strategy.ts";

const sniper = new Sniper();

await runBot({
  onBatch(state, batch) {
    return sniper.onBatch(state, batch);
  },
  onDone(state, done) {
    // Diagnostics go to stderr only; stdout carries replies alone.
    console.error(
      `done: ${done.reason}, batches=${state.seq + 1}, ` +
        `cash=${state.cash} lamports, positions=${state.positions.size}`,
    );
  },
});
