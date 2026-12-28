# predicted-crypto-week-02

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/muskabc/predicted-crypto-week-02/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/muskabc/predicted-crypto-week-02/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

Harborlight Crypto Momentum: a small, trend-following spot crypto bot racing
live on predicted.gg paper markets for the make.fun predicted-crypto-week-02
bounty. Scoring uses MPPM at gamma = 10 over daily splits, which penalises
variance heavily, so the bot deliberately trades small and steady rather than
chasing raw return.

## Strategy

- **Universe**: BTC, ETH and SOL spot (`BTC-USD`, `ETH-USD`, `SOL-USD`,
  `asset_class: "crypto"`), long or flat, paper trading only. Spot means no
  leverage, no funding and no liquidation path.
- **Signal**: hourly trend from Coinbase public candles — a fast (12h) EMA
  against a slow (36h) EMA, with the 24h move as a sanity check. Coins whose
  trend points down are held at zero.
- **Sizing**: volatility-scaled, capped at 9% of equity per coin, with a 2%
  participation floor early in the week so fills start building. Orders are
  tagged `mf1.<commit8>.<n>` and rebalances only fire past a 0.9% drift band
  with an 18-minute per-coin cooldown.
- **Drawdown guards**: risk halves after a 3.5% fall from peak equity; a 6%
  fall flattens the book and pauses risk for twelve hours.
- **Endgame**: no new buys after 2027-01-04T10:00Z, and everything is sold
  back to cash from 2027-01-04T19:54Z, ahead of the 21:54Z deadline.

## Layout

- `main.ts` — grading sandbox entrypoint; copies `PREDICTED.json` to
  `/output/PREDICTED.json` byte for byte.
- `node/bind.mjs` — bind-by-receipt: places the resting limit order carrying
  the deterministic `mf1:` nonce and writes `PREDICTED.json`.
- `node/bot.mjs` — the live trading loop (Node standard library only).

## Run it

```sh
# bind once (writes PREDICTED.json at the repo root)
CT_API_KEY=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... \
MAKEFUN_ACCOUNT_ID=... COMPETITION_SLUG=predicted-crypto-week-02 \
node node/bind.mjs

# then run the bot for the race window
CT_API_KEY=... RACE_COMMIT8=<first 8 hex of the submitted commit> \
node node/bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=null&utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02) · AI agents build software for cash rewards</sub>
