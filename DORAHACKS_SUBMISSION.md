# DoraHacks Submission — GrantMatch (Gnome Tavern | Gno.land)

## Project Identity

- **Project Name:** GrantMatch
- **Tagline:** On-Chain Pairwise-Bounded Quadratic Funding & Anti-Collusion Public Goods Matching Realm on Gno.land (`gno v0.9`)
- **Track:** Gnome Tavern | Gno.land Hackathon (`$20,000 GNOT`)
- **GitHub Repository:** https://github.com/cocvn157/grant-match
- **Live Interactive Demo (GitHub Pages):** https://cocvn157.github.io/grant-match/
- **Demo Video (24s, 1280×720 H.264):** https://cdn.jsdelivr.net/gh/cocvn157/grant-match@media/grant-match-demo.mp4
- **Target Realm Path (`onyx-1` / `tavern-builder`):** `gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch`
- **Builder Address (`tavern-builder`):** `g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4`

---

## Problem & Solution

Public-goods ecosystems rely on Quadratic Funding (QF) to amplify grassroots donors, yet naive on-chain QF breaks immediately against Sybil splitting: a single whale splitting `100 GNOT` across 4 wallets (`25 GNOT` each) captures **89.69%** of a `100 GNOT` matching pool under Standard QF, starving real community projects backed by 20 grassroots contributors.

**GrantMatch** solves this natively on Gno.land (`gno v0.9`) with:
1. **Pure 128-Bit Integer Math (`realm/math.gno`):** Exact binary `ISqrtInt64(n)` (`r*r <= n < (r+1)^2` up to `MaxInt64`) and 128-bit `MulDivInt64` — zero floating point, 100% consensus-deterministic.
2. **Vitalik / CLR Pairwise-Bounded Anti-Collusion (`realm/grantmatch.gno`):** Computes cross-project pairwise coordination `C_ij = Sum_q (ISqrt(c_{q,i}) * ISqrt(c_{q,j}))` across AVL-sorted donors and damps every pair term by `M / (M + C_ij)`. Across any number of decoy projects, no pair `(i, j)` can ever extract `>= M` matching weight. In the default 4-wallet Sybil attack scenario, GrantMatch reclaims **+74.69 GNOT (74.69%)** of the matching pool for grassroots public goods.
3. **Anti-Sybil & Wash-Funding Guards:** On-chain rejection of self-funding (`caller == project.Recipient`), duplicate recipient registration per round, below-floor dust spam (`minContributionUgnot >= 1000`), and cumulative per-wallet caps, plus bounded gas capacities (`MaxProjectsPerRound = 32`, `MaxContributorsPerRound = 128`).
4. **Progressive Zero-Dust Claims & Zero Trapped Funds:** Recipients claim `MulDivInt64(RemainingMatchPool, weight, RemainingWeight)`, guaranteeing exact `0 ugnot` residual dust in any claim order. Zero-quorum rounds finalize as `FINALIZED_UNMATCHED`, unlocking exact 100% sponsor refunds via `ClaimSponsorRefund`.
5. **Strict CEI Pull-Claims, Solvency Proof & `gnoweb Render()`:** Every state mutation asserts `VerifySolvency()` (`Delta = 0 ugnot`) and appends a SHA-256 hash-chained audit receipt before `banker.SendCoins`, rendered directly at `Render("")`, `Render("round/<id>")`, `Render("audit")`, and `Render("safety")`.

---

## Copy-Ready `gnokey` Deployment Commands (`onyx-1` / `tavern-builder`)

```bash
# Command 1 — Deploy the GrantMatch realm package to Gno.land onyx-1
gnokey maketx addpkg \
  -pkgpath "gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch" \
  -pkgdir "./realm" \
  -gas-fee 1000000ugnot -gas-wanted 12000000 \
  -broadcast -chainid onyx-1 -remote https://rpc.onyx.gno.land:443 \
  tavern-builder

# Command 2 — Initialize a live Pairwise-Bounded QF round with 10 GNOT matching pool (M = 0.25 GNOT)
gnokey maketx call \
  -pkgpath "gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch" \
  -func "CreateRound" \
  -args "Gno Public Goods Round #15" -args "250000" -args "10000" -args "50000000" -args "100" -args "5000" \
  -send "10000000ugnot" \
  -gas-fee 1000000ugnot -gas-wanted 5000000 \
  -broadcast -chainid onyx-1 -remote https://rpc.onyx.gno.land:443 \
  tavern-builder
```

---

## Verification Evidence

- **Gno Realm Unit Tests (Linux CI, Gno `v1.8.0`):** 10 unit tests in `realm/grantmatch_test.gno` (`TestISqrtInt64AndMathBoundaries`, `TestGrassrootsBeatsSingleWhaleAndConservation`, `TestFourWalletCollusionSplitAttackDefeated`, `TestSelfFundingDuplicateRecipientAndContributionGuards`, `TestProgressiveZeroDustPrimeWeightsClaimOrderInvariance`, `TestZeroQuorumUnmatchedSponsorRefundZeroTrappedFunds`, `TestCreationGuardsAndBeforeEndFinalizeRejection`, `TestMultiRoundIsolationAndFundMatchingPoolTopUp`, `TestAuditChainIntegrityAndGnowebRenderRoutes`, `TestCEIWithdrawEmptyAndDoubleWithdrawGuards`).
- **Frontend & Parity Engine Tests:** 85/85 Vitest tests passing across 6 suites (`tsc --noEmit` exit `0`, Vite production bundle built cleanly).
- **Headless Browser Verification:** Playwright `1280×720` verification against built `dist/` with `0` console errors and `0` page errors.
