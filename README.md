# Second-Bounce Graduation Sniper

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/eager-otter-56/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/eager-otter-56/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)


Bounty: https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750

A deterministic paper-trading bot for the pump.fun 6-hour replay (10 SOL paper
capital, ranked by net PnL, guardrails: round trips on at least 20 distinct
coins, max drawdown at most 50%).

## Strategy

Two entry shapes, neither of them plain momentum-chasing:

- **Dip-rebound** — a coin that already proved demand (a real run from its
  first print, many distinct traders, real SOL still in the curve), pulled
  back from its peak, and is rebounding off the trough with buy-dominated
  recent flow. Buy the confirmed bounce, not the fall.
- **Graduation-zone dip** — the same dip shape in a coin whose real reserve
  is already in graduation territory (>= 25 SOL). Buying near-peak
  graduation strength measured badly on the dev window; buying its pullback
  did not.

Hard vetoes: creator dumping, one whale dominating lifetime buy volume.
One entry per mint, ever. Stake scales with signal strength and is capped by
the harness size cap (1% of real reserve); stakes halve after realized losses
pile up.

**Quota-aware pacing:** entry strictness follows a pace target of ~30 distinct
coins by hour 5 of the 6-hour window. Ahead of pace only the strict tier
trades; behind pace a relaxed tier opens; in the last hour, if the 20-coin
guardrail is still short, a desperate tier takes minimum-size trades rather
than miss it (minimum stake only). No new entries in the final 20 minutes.

**Exits:** take-profit, hard stop-loss, a trailing stop once meaningfully in
profit, and stale/hard time stops.

## Layout

- `main.ts` — the strategy (entrypoint, run as `node main.ts`)
- `vendor/makefun-bot.ts` — the kit SDK shim, copied verbatim
- `LICENSE` — MIT

Deterministic: no clock, no randomness, no network; time comes from event
block times, so the two grading executions produce identical action logs.
