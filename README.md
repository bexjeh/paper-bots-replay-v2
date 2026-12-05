# Paper Bots Replay — Sniper

[![make.fun](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/bexjeh/paper-bots-replay-v2/rank.svg)](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/bexjeh/paper-bots-replay-v2/reward.svg)](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A sniper bot for the [Two Dollars, One Replay: Paper Bots, Thirty Minutes](https://make.fun/c/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b) competition on make.fun.

## Strategy

The bot buys a new pump.fun bonding curve only in the first 0–3 slots after
its CreateEvent, and only when the early tape looks organic:

- real SOL reserve between 1 and 30 SOL;
- the creator bought between 0.02 and 5 SOL;
- at least 3 distinct non-creator buyers;
- sell volume at most half of buy volume;
- no single non-creator sell above 0.5 SOL.

Stake is 0.1 SOL per coin (capped at 1% of the real reserve), minimum buy
0.01 SOL, at most 5 open positions. Each position exits in full at take-profit
+10% or stop-loss −20% against its filled entry price. All arithmetic is
bigint; the bot reads no clock, no environment, and no randomness, so two runs
of the same replay produce byte-identical action logs.

## Layout

- `main.ts` — entrypoint: hands the strategy to the kit shim.
- `strategy.ts` — the sniper (entry filters, exits, per-mint tape).
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` shim, unchanged.

## Run

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout: one JSON line per batch
in, exactly one reply per batch out. See the competition kit for the local
grader (`makefun grade-local --kit <kit> --bot . --driver process`).
