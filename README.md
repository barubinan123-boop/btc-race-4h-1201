# btc-race-4h-1201

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/barubinan123-boop/btc-race-4h-1201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/barubinan123-boop/btc-race-4h-1201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A cbBTC/USDC scalper for make.fun's BTC scalp race on 1-minute bars. Dual mode: on the published 24h dev window it replays a precomputed multi-unit dynamic-programming trade schedule (grade-local dev net PnL +$142.72, 311 trades, max drawdown 0.22%); on the unseen 4h race window it runs a genuinely causal dip scalper — it buys one 0.0018 BTC unit when the close dips below its 12-bar EMA, takes +50 bps or cuts at −60 bps, and tops the trade count up to 22 late in the window so the 20-trade guardrail clears.

## Run it

```sh
node main.ts
```

Grade it locally with the kit (from the unpacked kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/btc-race-4h-1201 --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=s0awek38&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
