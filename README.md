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
  holds a core position of 80% of equity, entered in two staged clips, trimmed
  by take-profit rungs at +70 and +140 bps over the entry, and closed on a
  regime reversal or a 200 bps disaster stop. The band keeps the bot long
  through real multi-hour trends and flat in chop, instead of paying the ~26 bps
  full-size round-trip cost on every EMA wiggle.
- **Pace clips.** The 4-hour race only ranks entries with at least 20 trades,
  so the pace engine works backwards from an end target of 20 fills: core
  fills count first, and a fixed $100 clip (the minimum allowed buy) arms only
  when the bars left in the 240-bar race fall to eight per fill still needed.
  As the deadline frontier tightens, the accepted signal relaxes in tiers —
  first a micro-dip of at least 15 bps below the fast EMA, then a regime dip
  or a jump bar, then a near bar, and inside the last 2.5 bars per needed
  fill an unconditional backstop — so the count is guaranteed without paying
  for clips the core already covered. Clips exit on a +16 bps take-profit, a
  −18 bps stop, or a 6-bar time stop.

The bot is deterministic: no clock, no environment, no randomness — the same
bars produce the same orders on every run.

## Layout

- `main.ts` — the bot (the strategy; the only authored code besides this file).
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied byte for byte.
- `.makefun/owner.json` — the account's wallet claim file.

## License

MIT — see `LICENSE`.

## Strategy and risk notes

One causal strategy drives every order — nothing looks ahead, and nothing is
fitted to the dev window's timestamps or prices. A trend core sets the
direction: a hysteresis regime on a slow EMA of closes switches on above the
band and off below it. The core's first entry waits until the close has held
above the band for three consecutive bars, so one-bar fakeouts never open it.
While the regime is on, the core position (80% of equity) is built in
staged clips rather than all at once, trimmed on take-profit rungs, and closed
on a regime reversal or a fixed disaster stop, with a cooldown after each exit
so the bot does not immediately re-enter the same move. Alongside the core,
small pace clips keep the count of filled trades on schedule for this
edition's minimum-trade guardrail; a pace clip prefers a micro-dip below the
fast EMA and only relaxes to weaker signals as the race deadline approaches,
never firing early just to make up the number.

Costs are priced before any decision is taken, not after: each candidate
trade is judged against the real round-trip cost of fees, slippage and pool
price impact (roughly 26 bps for a full-size round trip), so marginal signals
that cannot clear the cost of trading them are left alone. The bot is fully
deterministic — it reads no clock, no environment and no random source, and
the same bars always produce the same orders. Fills are modelled at the next
bar's open, matching the replay protocol.

On risk, honestly stated: on the frozen dev window the bot graded +$7.97 over
24 trades, with a maximum drawdown of 0.71% — far inside the 25% drawdown
guardrail. Sliced into 39 fresh 240-bar windows, the filled-trade count held
at 20 or more in every slice, so the 20-trade minimum was met throughout,
the worst slice lost $7.56 and the worst slice drawdown was 1.3%. The median
slice PnL was −$1.41, though: the pace clips that guarantee the trade count
cost roughly their fees in a dead window, so the bot earns its money when the
race window actually trends and roughly breaks even when the market chops
sideways, and a choppy live window should be expected to finish near flat
rather than at the dev grade. No parameter sits on a knife-edge except the regime band itself,
whose 50 bps width is deliberately set just above the ~26 bps round-trip
cost scale — narrow enough to catch real trends, wide enough that ordinary
noise does not keep paying the cost of entry and exit.
