# Pump.fun 6H Paper Bot — Surge Rider

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/dimasaripamungkas23-max/pumpfun-6h-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/dimasaripamungkas23-max/pumpfun-6h-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A paper-trading bot for the pump.fun bonding-curve replay
(`pumpfun-replay` on `pumpfun-forward-6h`), entered in the make.fun bounty
[Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8).
No real funds: the bot trades 10 SOL of paper capital against a frozen
24-hour replay of pump.fun launches, ranked by net PnL.

## Strategy

Surge-rider v4 implements four legs in `strategy.ts`; the defaults run the
runner leg only, the other three are researched, implemented, and disabled
by a zero stake because each loses money on the dev window on its own.

- **Runner (on).** A coin whose price has tripled off its create price is
  far more likely than a fresh launch to keep running (36% of 3x-in-60-slots
  coins complete, vs 3% of all coins). Buy the 3.2x cross with 0.1 SOL,
  trail 20% once up 10%, stop out at −12%, hold to completion.
- **Big-launch (off).** Launches attracting ≥20 SOL of buys in their create
  slot complete 49% of the time (vs 0% for <0.5 SOL), but buying them still
  loses −0.86 SOL on the dev window, and pyramiding into them loses more.
- **Scout (off).** Small early bets on launches with several independent
  buyers and net inflow; best swept config −0.30 SOL on its own.
- **Migration (off).** Buying a real-reserve cross of 40 SOL loses −3 to
  −4 SOL on the dev window, mostly to single-slot −70–80% gap-downs that no
  stop can catch. A runner position whose reserve crosses 40 SOL is still
  promoted to the migration exit rules.

Everything is deterministic: no clock, no randomness, no I/O; every decision
is a pure function of the batches the harness feeds in.

## Dev-window results

Local grader (`makefun grade-local`, process driver), kit dev window
(2026-11-02–03, 1,222 mints, 126,801 trades):

- Net PnL **−0.44 SOL** (kit simulator: −0.53 SOL), 90% interval −1.55 … +0.82 SOL
- 207 fills over 85 distinct coins, 88 round trips, win rate 14.8%
- Max drawdown 15.5% — guardrails met (≥20 coins, drawdown ≤50%)
- Deterministic: two executions reproduce byte for byte

No config tested on this window is net-positive; this is the least negative
with the widest guardrail margin, and the final window is fresh 6-hour data,
so its sign there is genuinely open.

## Reproduce

```sh
# from the bounty kit directory
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

The kit's own simulator (`baselines/pilot/momentum/tools/sim.ts`) reproduces
the grader's score to within ~0.1 SOL and was used for the parameter sweeps
that selected these defaults.

## Layout

- `main.ts` — entrypoint: runs the strategy through the kit SDK shim.
- `strategy.ts` — the strategy (all four legs, parameterised).
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte
  for byte as the kit allows.

## License

MIT — see [LICENSE](LICENSE).
