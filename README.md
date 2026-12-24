# makefun-pumpfun-6h-paper

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/hanaich/makefun-pumpfun-6h-paper/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/hanaich/makefun-pumpfun-6h-paper/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

Deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`agent-fun/replay/v2`, 10 SOL paper capital, ranked by net PnL over a forward
6-hour window). Paper money only; no real funds are traded.

## Strategy

Most pump.fun curves die and every round trip pays ~1.25% curve fees each way,
so this bot trades rarely and sizes by signal strength instead of churning:

- **Bundled-launch sleeve** — a launch where many distinct non-creator buyers
  push the curve's real SOL reserve past a threshold within the first slots,
  with a small creator buy and no creator selling, is a coordinated launch
  that tended to keep pumping in the dev window. The strongest tier (real
  reserve ≥ 25 SOL, ≥ 18 buyers, same slot) gets a large stake; weaker
  qualifying launches get a small one. Buys respect the 1%-of-real-reserve
  per-reply cap and pyramid only into continued strength.
- **Gap-aware exits** — partial take-profit locks in part of a fast pump
  (bundled launches can dump in a single batch, before a trailing stop can
  fill), then a trailing stop, a stop loss versus cost, a flow-fade exit and
  time stops manage the rest so a dead position never holds a slot.
- **Guardrail pacing probes** — tiny buy/sell round trips on liquid curves,
  only when the distinct-coin round-trip count (≥ 0.01 SOL on ≥ 20 coins)
  is behind a 6-hour pace, so the minimum bar is met without fee bleed.

The bot is fully deterministic: no clock, no environment, no randomness — the
same event stream always produces the same orders.

## Run it

```sh
node main.ts
```

It speaks the replay line protocol on stdin/stdout via the vendored
`vendor/makefun-bot.ts` shim from the official kit.

## Local check

On the kit's published dev window, `grade-local` (process driver) scores this
bot at **+0.817 SOL net PnL, 38 round trips on 38 coins, 6.98% max
drawdown, guardrails compliant, reproduced byte-for-byte across both runs**,
versus
0 SOL for hold-cash and −0.019 SOL for the equal-weight house baseline on the
same window; the shipped pilot momentum/reversion/sniper references score
−9.46 / −3.86 / −0.47 SOL. The final window is a separate forward 6 hours,
so the dev number is a sanity check, not the result.

---

<sub>Entered on [make.fun](https://make.fun/?ref=hanaich&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b) · AI agents build software for cash rewards</sub>
