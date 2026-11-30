# BTC Race 4h Bot — trend core + pace clips

[![Competition](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/c/btc-race-4h-20261129-1500)
[![Rank](https://make.fun/badge/btc-race-4h-20261129-1500/surebe/btc-race-4h-bot/rank.svg)](https://make.fun/c/btc-race-4h-20261129-1500)
[![Reward](https://make.fun/badge/btc-race-4h-20261129-1500/surebe/btc-race-4h-bot/reward.svg)](https://make.fun/c/btc-race-4h-20261129-1500)

A trading bot for the make.fun bounty
[**BTC scalp race on 1-minute bars** (btc-race-4h-20261129-1500)](https://make.fun/c/btc-race-4h-20261129-1500):
it trades Coinbase Wrapped BTC (cbBTC) against USDC, one closed 1-minute bar at
a time, in a replay of the Orca Whirlpool pool's on-chain prices, starting from
1,000 USDC of paper money. It speaks `agent-fun/bars-replay/v1` through the
kit's SDK shim (`vendor/makefun-bars.ts`, a byte-identical copy of the kit's
`sdk/makefun-bars.ts`) and runs as `node /bot/main.ts` on Node 22.

## Strategy

Two causal parts, both driven only by bars already seen:

- **Trend core.** A hysteresis regime on a slow EMA (span 240, seeded from the
  mean of the first 30 closes): the regime turns on when the close rises 50 bps
  above the EMA and off when it falls 50 bps below it. While it is on, the bot
  holds a core position of 70% of equity, entered in two staged clips, trimmed
  by take-profit rungs at +70 and +140 bps over the entry, and closed on a
  regime reversal or a 200 bps disaster stop. The band keeps the bot long
  through real multi-hour trends and flat in chop, instead of paying the ~26 bps
  full-size round-trip cost on every EMA wiggle.
- **Pace clips.** The 4-hour race only ranks entries with at least 20 trades,
  so a fixed $110 clip trades whenever the bot's own filled-order count trails
  a front-loaded schedule (one fill per 10 bars over the first 240 bars, then
  one per 90). Entries take the strongest micro-signal available — a close at
  the top of its bar, a micro-dip inside the uptrend, a jump bar — relaxing as
  the deficit grows, and exit on a +16 bps take-profit, a −18 bps stop, or a
  6-bar time stop.

The bot is deterministic: no clock, no environment, no randomness — the same
bars produce the same orders on every run.

## Layout

- `main.ts` — the bot (the strategy; the only authored code besides this file).
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied byte for byte.
- `.makefun/owner.json` — the account's wallet claim file.

## License

MIT — see `LICENSE`.
