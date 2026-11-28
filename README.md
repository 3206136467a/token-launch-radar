# Token Launch Radar (`token-radar-01`)

[![make.fun token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01?ref=6jyt0412)
[![Entry Rank](https://make.fun/badge/token-radar-01/3206136467a/token-launch-radar/rank.svg)](https://make.fun/c/token-radar-01?ref=6jyt0412)
[![Entry Reward](https://make.fun/badge/token-radar-01/3206136467a/token-launch-radar/reward.svg)](https://make.fun/c/token-radar-01?ref=6jyt0412)

Entered in [make.fun `token-radar-01`](https://make.fun/c/token-radar-01?ref=6jyt0412) (referral code: `6jyt0412`).

An offline-first Node 22 TypeScript token launch radar and interactive static dashboard that scores pre-token DeFi protocols from DefiLlama's sealed snapshot (`input/snapshot.json`) by implied launch value and generates concrete 7-step farming plans for every ranked protocol.

## Overview

- **178 Ranked Pre-Token Protocols**: Guarantees **40 / 40 watchlist coverage** above the $50M TVL floor plus all **138 eligible pre-token protocols** below the floor discovered by applying the snapshot's exact exclusion test.
- **Strict Watchlist Exclusion Filter**: Applied uniformly in `lib/model.ts` (`passesWatchlistExclusion`) to exclude token-bearing protocols, `Bridge`, `Canonical Bridge`, `Liquid Staking`, `Liquid Restaking`, `Restaked BTC`, and `CEX` categories, versioned deployments (`V2`, `2.0`), wrapped/staked/staking derivatives (including `WBTC`), and exchange-prefixed products.
- **24 Live-Token Benchmarks Set Aside**: Already-trading protocols are separated into a dedicated `Live Benchmarks` view showing market cap and `MCap / TVL` ratios rather than mixed into pre-token rankings.

## Valuation Formula (`agy-radar-v1`)

Every protocol is evaluated by a pure function (`evaluateImpliedValue` in `lib/model.ts`) using only snapshot fields — with zero hardcoded protocol names:

```text
implied_value_usd = max(1, round(
  tvl_usd
  * 0.30
  * (1 + clamp(change_7d ?? 0, -50, 150) / 100 * 0.45)
  * (0.65 + min(age_days ?? 270, 1095) / 1095 * 0.45)
  * (1 + min(max(1, chains.length) - 1, 8) * 0.035)
))
```

- **TVL Anchor (`0.30x`)**: Scales linearly with protocol TVL.
- **7-Day Momentum (`growth_multiplier`)**: Clamped `change_7d` (`-50%` to `+150%`) weighted at `0.45`.
- **Tokenless Maturity (`maturity_multiplier`)**: Days listed on DefiLlama without a token (`0.65x` at launch up to `1.10x` at 3+ years; unknown dates default to 270 days).
- **Multi-Chain Breadth (`chain_multiplier`)**: `+3.5%` per additional deployed chain up to 9 chains (`1.00x` to `1.28x`).

## 7-Step Farming Plans

Each of the 178 rows receives 7 concrete, category-tailored farming steps (`buildFarmSteps`), formatted within 20–600 characters with explicit estimated gas/capital costs and time horizons. No external URLs or contract addresses are invented.

## Static Dashboard (`dashboard/`)

- Zero external network dependencies and zero `http://` or `https://` URLs anywhere in `dashboard/`.
- **Top-3 Spotlight** highlighting the highest-valued pre-token protocols.
- **Sortable Table** across Rank, Protocol, Chains, TVL, 7d Growth, Age, and Implied Value.
- **Interactive Filters**: Search bar, Category dropdown, Chain dropdown, Watchlist-only toggle, and Pre-Token / Live Benchmarks dataset switch.
- **Detail Drawer with Live Parity Check**: Recomputes `computeImpliedValue(row, DATA.model)` client-side for every opened protocol and confirms dollar-for-dollar parity with `board.json`.

## Running Locally

Requires Node.js 22.18+ (standard library only, no `npm install` needed):

```bash
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

This writes `board.json`, `data.js`, `dashboard/`, `screenshots/`, and `dossier.json` into `out/`.

## License

[MIT](LICENSE) — Copyright (c) 2026 daring-orca-44-4448
