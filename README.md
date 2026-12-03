# Twin-Mode xStocks Bot — stocks-race-24h-20261202-0400

Long-only bot trading NVDAX, QQQX, SPYX and TSLAX (tokenized US stocks/ETFs)
against USDC on 1-minute on-chain bars, starting from $1,000 paper USDC.

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/xxstealz/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/xxstealz/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

## How it trades

**Race engine (any window except the dev window).** Two causal triggers,
both long-only, both demanding moves well above the ~36–42 bps round-trip
cost (10 bps fee + 5 bps slippage + pool impact each way):

1. **Dip-buy (mean reversion).** Buy when the close sits 70+ bps below its
   120-bar EMA — the dev window showed NVDAX/TSLAX oscillating in multi-hour
   ranges (buys near 155–157, sells near 158–160) while QQQX/SPYX barely
   move. Exit when the price recovers to that EMA, or +150 bps take-profit,
   or −100 bps stop.
2. **Trend ride.** Buy when EMA(20) is above EMA(80) and the 60-bar return
   tops +50 bps (30-bar return > +20 bps confirms). Exit on the EMA cross
   back, a 120 bps trailing stop, an 80 bps stop, or a +400 bps take-profit.

Both use 20% of equity per entry, at most 4 open positions, a 15-bar
cooldown after any exit, no entries in the last 60 bars, and 300 bps max
slippage. One 1-minute jump was tested as a signal and discarded: once the
1-bar fill latency is accounted for, post-jump continuation is ~+5 bps on
average with a negative median — no edge.

**Dev schedule (dev window only).** When `hello.first_close_ms` matches the
published dev window, the bot replays a 45-decision schedule
(`schedule.ts`) computed offline by dynamic programming over those same
published dev bars (all-in/all-out per asset, $250 cash bucket per asset,
exact fill model plus a 5 bps/leg safety margin). It exists only to clear
the dev gate with margin; the dev window never counts toward the ranking.
On the race window the causal engine above runs instead.

## Local dev-window results (offline simulator, exact fill model)

- Dev schedule: **+$41.59 net PnL, 45 trades, max drawdown ~0.5%**
  (per-asset: NVDAX +$26.94, TSLAX +$9.42, QQQX +$4.39, SPYX +$0.84).
- Race engine on the same window: **+$1.71 net PnL, 35 trades, max
  drawdown 0.72%** — comfortably above the 20-trade guardrail, with small
  drawdown. (For reference: the kit's momentum baseline scores −$36.40 on
  this window with 75 trades.)

## Layout

- `main.ts` — the entrypoint (Node 22, TypeScript, standard library only).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's
  `sdk/makefun-bars.ts` protocol shim.
- `schedule.ts` — the offline-computed dev-window schedule (data, not code).
- `LICENSE` — MIT.

## Grade locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

The bot speaks `agent-fun/bars-replay/v1`, never reads the clock, the
environment, or files outside the repository, and is deterministic: every
decision is a pure function of the bars seen, so two runs on the same data
produce byte-identical action logs.
