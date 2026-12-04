# GrantMatch

**Pairwise-Bounded Quadratic Funding & Anti-Collusion Public Goods Matching Realm on Gno.land (`gno v0.9`)**

[![Gno Realm CI (Linux)](https://github.com/cocvn157/grant-match/actions/workflows/gno-test.yml/badge.svg)](https://github.com/cocvn157/grant-match/actions/workflows/gno-test.yml)

- **Live Civic Matching Workbench:** https://cocvn157.github.io/grant-match/
- **Demo Video (1280×720 H.264):** https://cdn.jsdelivr.net/gh/cocvn157/grant-match@media/grant-match-demo.mp4
- **Target Gno.land Realm (`onyx-1`):** `gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch`

![GrantMatch Civic Workbench](demo/screenshot.png)

## Why GrantMatch

Standard Quadratic Funding (`((Sum sqrt(c_i))^2 - Sum c_i) / 2`) collapses whenever a single whale splits capital across even 3–4 coordinated wallets: four colluding wallets each donating 25 GNOT can capture **>88%** of a 100 GNOT matching pool away from dozens of grassroots community donors.

**GrantMatch** implements Vitalik Buterin / CLR **Pairwise-Bounded Quadratic Funding** natively on Gno.land in **100% pure 128-bit integer arithmetic (zero floating-point operations)** with deterministic GnoVM execution, on-chain anti-Sybil wash-funding guards, progressive zero-dust grant claims, and strict Checks-Effects-Interactions (CEI) pull-withdrawals.

## Core On-Chain Architecture (`realm/`)

- **`realm/math.gno`**
  - `ISqrtInt64(n int64) int64` — exact binary digit-by-digit integer square root across `[0, MaxInt64]`, guaranteeing `r*r <= n < (r+1)*(r+1)` with zero floats.
  - `MulDivInt64(a, b, denom int64) int64` — overflow-safe unsigned 128-bit multiplication and division (`mul64To128` + `divMod128By64`).
  - `PairwiseDampedTerm(k, pairwiseM, C_ij)` — computes `floor((k * pairwiseM) / (pairwiseM + C_ij))`, mathematically bounding any donor pair `(i, j)`'s total matching weight across all projects combined strictly below `pairwiseM`.
- **`realm/grantmatch.gno`**
  - `CreateRound` / `FundMatchingPool` — creates rounds with bounded `pairwiseM`, contribution floor, per-wallet project cap, and optional initial matching pool deposit.
  - `RegisterProject` — enforces unique recipient addresses per round and bounded capacity (`MaxProjectsPerRound = 32`).
  - `Contribute` — enforces `[StartHeight, EndHeight]`, **Self-Funding Wash-Attack Guard** (`caller != project.Recipient`), minimum contribution floor, cumulative per-wallet cap, and `MaxContributorsPerRound = 128`.
  - `FinalizeRound` — permissionlessly computes deterministic Standard QF telemetry and authoritative Pairwise-Bounded QF weights over AVL-sorted donors; enters `FINALIZED_UNMATCHED` if zero qualifying pairs exist so sponsors recover 100% via `ClaimSponsorRefund` (zero trapped funds).
  - `ClaimProjectGrant` & `ClaimSponsorRefund` — progressive zero-dust shares (`MulDivInt64(RemainingPool, weight, RemainingWeight)`), proving exact `0 ugnot` dust in any claim order.
  - `Withdraw` — strict CEI pull-pattern committing state and running `assertConservation()` (`Delta = 0 ugnot`) strictly before `banker.SendCoins`.
  - `Render(path)` — native `gnoweb` Markdown routes (`""`, `"round/<id>"`, `"audit"`, `"safety"`) backed by a SHA-256 hash-chained audit trail.
- **`realm/grantmatch_test.gno`** — 10 Gno unit tests executed on Linux Gno `v1.8.0` via GitHub Actions.

## Interactive Civic Workbench (`src/`)

- **1:1 `BigInt` Engine Parity (`src/engine/`):** Exact TypeScript port of `realm/math.gno` and `realm/grantmatch.gno` (including synchronous SHA-256 receipt chains and `gnoweb Render()`).
- **Standard QF vs Pairwise-Bounded QF SVG Chart:** Side-by-side comparison showing exact `ugnot` match shifts and **Collusion Savings Reclaimed**.
- **Attack Lab & Round Controls:** 4 built-in civic scenarios (*Whale Sybil Split Defeated*, *Grassroots vs Single Whale*, *Strict Cross-Project Ceiling*, *Zero-Quorum Sponsor Refund*), live `Pairwise M` counterfactual tuner, 4-wallet collusion cluster injection, on-chain blocked self-funding test, zero-dust settlement, and CEI withdrawal verification.

## Quick Verification

```bash
# TypeScript type check, 85 Vitest tests across 6 suites, and production build
npm.cmd install
npx.cmd tsc --noEmit
npx.cmd vitest run
npm.cmd run build

# Gno Realm unit tests (Linux / Gno v1.8.0)
cd realm && gno test -v .
```

## Deploy to Gno.land `onyx-1`

```bash
# 1) Publish GrantMatch realm package
gnokey maketx addpkg \
  -pkgpath "gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch" \
  -pkgdir "./realm" \
  -gas-fee 1000000ugnot -gas-wanted 12000000 \
  -broadcast -chainid onyx-1 -remote https://rpc.onyx.gno.land:443 \
  tavern-builder

# 2) Open Round #1 with 10 GNOT matching pool (M = 0.25 GNOT)
gnokey maketx call \
  -pkgpath "gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch" \
  -func "CreateRound" \
  -args "Gno Public Goods Round #15" -args "250000" -args "10000" -args "50000000" -args "100" -args "5000" \
  -send "10000000ugnot" \
  -gas-fee 1000000ugnot -gas-wanted 5000000 \
  -broadcast -chainid onyx-1 -remote https://rpc.onyx.gno.land:443 \
  tavern-builder
```
