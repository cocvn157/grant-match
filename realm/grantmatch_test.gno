package grantmatch

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"strconv"
	"strings"
	"testing"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/seqid/v0"
)

const (
	creatorAddr = address("g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4")
	sponsor2    = address("g1mkthqavfqeq47aj0u2xprh6qd5d889fwx2gtra")
	proj1Rec    = address("g19usmxt8xfa0ajxfcswuxtsw468vpg46p3qxrru")
	proj2Rec    = address("g14645zns72yy37kw6d2877v9xqjjlmhyvqzqsxs")
	proj3Rec    = address("g1d3jn86gj2s986wsam9jn4u8wkz5me0szu67cjm")
)

func realmAddr() address {
	return chain.PackageAddress("gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch")
}

func actorAddr(tag string) address {
	return chain.PackageAddress("gno.land/r/grantmatch/test/" + tag)
}

func resetForTest() {
	roundsByID = avl.NewTree()
	projectsByKey = avl.NewTree()
	recipientRegistry = avl.NewTree()
	roundContributors = avl.NewTree()
	contributions = avl.NewTree()
	sponsorContribs = avl.NewTree()
	pendingClaims = avl.NewTree()
	withdrawnByAddr = avl.NewTree()
	auditsBySeq = avl.NewTree()
	nextRoundSeq = seqid.ID(0)
	nextAuditSeq = seqid.ID(0)
	latestAuditDigest = genesisDigest
	totalDepositedUgnot = 0
	totalRoundReservesUgnot = 0
	totalPendingClaimsUgnot = 0
	totalWithdrawnUgnot = 0
}

func assertPanics(t *testing.T, label string, fn func()) {
	t.Helper()
	if rec := revive(fn); rec == nil {
		t.Fatalf("expected panic for %s, but succeeded", label)
	}
}

func assertPurePanics(t *testing.T, label string, fn func()) {
	t.Helper()
	panicked := false
	func() {
		defer func() {
			if recover() != nil {
				panicked = true
			}
		}()
		fn()
	}()
	if !panicked {
		t.Fatalf("expected pure panic for %s, but succeeded", label)
	}
}

func fundSend(addr address, ugnot int64) {
	testing.SetOriginCaller(addr)
	if ugnot > 0 {
		coins := chain.NewCoins(chain.NewCoin(DenomUgnot, ugnot))
		testing.SetOriginSend(coins)
		testing.IssueCoins(realmAddr(), coins)
	} else {
		testing.SetOriginSend(chain.Coins{})
	}
}

func TestISqrtInt64AndMathBoundaries(t *testing.T) {
	cases := []struct {
		in   int64
		want int64
	}{
		{0, 0},
		{1, 1},
		{2, 1},
		{3, 1},
		{4, 2},
		{15, 3},
		{16, 4},
		{10000, 100},
		{250000, 500},
		{999999, 999},
		{1000000, 1000},
		{1000001, 1000},
		{25000000, 5000},
		{100000000, 10000},
		{MaxInt64, 3037000499},
	}
	for _, tc := range cases {
		got := ISqrtInt64(tc.in)
		if got != tc.want {
			t.Fatalf("ISqrtInt64(%d) = %d, want %d", tc.in, got, tc.want)
		}
		if tc.in < MaxInt64 {
			sq := uint64(got) * uint64(got)
			nextSq := uint64(got+1) * uint64(got+1)
			if sq > uint64(tc.in) || nextSq <= uint64(tc.in) {
				t.Fatalf("ISqrtInt64 invariant failed for %d: r=%d", tc.in, got)
			}
		}
	}

	assertPurePanics(t, "negative ISqrtInt64", func() {
		ISqrtInt64(-1)
	})
	assertPurePanics(t, "zero denom MulDivInt64", func() {
		MulDivInt64(100, 200, 0)
	})

	// 128-bit overflow safety: (10^15 * 10^9) / 10^12 = 10^12
	bigProd := MulDivInt64(1000000000000000, 1000000000, 1000000000000)
	if bigProd != 1000000000000 {
		t.Fatalf("128-bit MulDivInt64 mismatch: got %d", bigProd)
	}

	// Pairwise ceiling theorem: even if k = 100,000,000 and M = 250,000, damped < M
	damped := PairwiseDampedTerm(100000000, 250000, 100000000)
	if damped >= 250000 || damped != 249376 {
		t.Fatalf("unexpected pairwise damped term: %d", damped)
	}
}

func TestGrassrootsBeatsSingleWhaleAndConservation(cur realm, t *testing.T) {
	resetForTest()

	curH := runtime.ChainHeight()
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 10000000) // 10 GNOT matching pool
	rid := CreateRound(
		cross(cur),
		"Gno Public Goods Round #1",
		250000,     // M = 0.25 GNOT
		10000,      // min = 0.01 GNOT
		200000000,  // max = 200 GNOT
		curH,
		curH+20,
	)
	if rid != 1 {
		t.Fatalf("expected round id 1, got %d", rid)
	}

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	p1 := RegisterProject(cross(cur), rid, "Gno Stdlib Docs", proj1Rec.String())
	p2 := RegisterProject(cross(cur), rid, "Solo Whale Vanity Repo", proj2Rec.String())

	// 8 independent grassroots donors each give 0.25 GNOT (250,000 ugnot) -> 2 GNOT direct
	for i := 0; i < 8; i++ {
		donor := actorAddr("grass_" + strconv.Itoa(i))
		testing.SetRealm(testing.NewUserRealm(donor))
		fundSend(donor, 250000)
		Contribute(cross(cur), rid, p1)
	}

	// 1 single whale donates 100 GNOT (100,000,000 ugnot) to Project 2
	whale := actorAddr("solo_whale")
	testing.SetRealm(testing.NewUserRealm(whale))
	fundSend(whale, 100000000)
	Contribute(cross(cur), rid, p2)

	testing.SkipHeights(21)

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	status := FinalizeRound(cross(cur), rid)
	if status != RoundStatusFinalized {
		t.Fatalf("expected FINALIZED, got %s", status)
	}

	proj1 := mustGetProject(rid, p1)
	proj2 := mustGetProject(rid, p2)
	// Project 1 has C(8,2)=28 pairs, each k=250,000, damped=250000*250000/500000=125,000 -> 3,500,000
	if proj1.PairwiseWeight != 3500000 {
		t.Fatalf("expected proj1 pairwiseWeight 3500000, got %d", proj1.PairwiseWeight)
	}
	// Single whale has 0 pairs -> 0 matching weight!
	if proj2.PairwiseWeight != 0 || proj2.StandardWeight != 0 {
		t.Fatalf("expected single whale weight 0, got pw=%d std=%d", proj2.PairwiseWeight, proj2.StandardWeight)
	}

	// Project 1 receives 2 GNOT direct + 100% of 10 GNOT matching pool = 12,000,000 ugnot
	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	got1 := ClaimProjectGrant(cross(cur), rid, p1)
	if got1 != 12000000 {
		t.Fatalf("expected proj1 payout 12000000, got %d", got1)
	}

	// Project 2 receives only its 100 GNOT direct donation, 0 matching
	testing.SetRealm(testing.NewUserRealm(proj2Rec))
	fundSend(proj2Rec, 0)
	got2 := ClaimProjectGrant(cross(cur), rid, p2)
	if got2 != 100000000 {
		t.Fatalf("expected proj2 payout 100000000, got %d", got2)
	}

	// Withdraw and verify exact banker deltas
	for _, item := range []struct {
		addr address
		exp  int64
	}{{proj1Rec, 12000000}, {proj2Rec, 100000000}} {
		before := banker.NewReadonlyBanker().GetCoin(item.addr, DenomUgnot)
		testing.SetRealm(testing.NewUserRealm(item.addr))
		fundSend(item.addr, 0)
		w := Withdraw(cross(cur))
		after := banker.NewReadonlyBanker().GetCoin(item.addr, DenomUgnot)
		if w != item.exp || after-before != item.exp {
			t.Fatalf("withdraw mismatch for %s: got=%d delta=%d exp=%d", item.addr, w, after-before, item.exp)
		}
	}

	if !VerifySolvency() {
		t.Fatalf("VerifySolvency returned false")
	}
	st := GetStats()
	if st.ConservationDiscrepancy != 0 || st.ExpectedRealmBalanceUgnot != 0 || st.TotalWithdrawnUgnot != 112000000 {
		t.Fatalf("unexpected final stats: disc=%d expected=%d withdrawn=%d", st.ConservationDiscrepancy, st.ExpectedRealmBalanceUgnot, st.TotalWithdrawnUgnot)
	}
}

func TestFourWalletCollusionSplitAttackDefeated(cur realm, t *testing.T) {
	resetForTest()

	curH := runtime.ChainHeight()
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 100000000) // 100 GNOT matching pool
	rid := CreateRound(
		cross(cur),
		"Anti-Collusion Stress Round",
		250000,    // M = 0.25 GNOT
		10000,     // min = 0.01 GNOT
		50000000,  // max = 50 GNOT
		curH,
		curH+15,
	)

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	pGrass := RegisterProject(cross(cur), rid, "Grassroots Gno Indexer", proj1Rec.String())
	pSybil := RegisterProject(cross(cur), rid, "Colluding Whale Cluster", proj2Rec.String())

	// 10 independent grassroots donors @ 0.25 GNOT (250,000 ugnot) -> 2.5 GNOT direct, 45 pairs
	for i := 0; i < 10; i++ {
		d := actorAddr("civic_donor_" + strconv.Itoa(i))
		testing.SetRealm(testing.NewUserRealm(d))
		fundSend(d, 250000)
		Contribute(cross(cur), rid, pGrass)
	}

	// Whale splits 100 GNOT across 4 colluding wallets @ 25 GNOT (25,000,000 ugnot) each -> 6 pairs
	for i := 0; i < 4; i++ {
		s := actorAddr("sybil_ring_" + strconv.Itoa(i))
		testing.SetRealm(testing.NewUserRealm(s))
		fundSend(s, 25000000)
		Contribute(cross(cur), rid, pSybil)
	}

	testing.SkipHeights(16)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	FinalizeRound(cross(cur), rid)

	grass := mustGetProject(rid, pGrass)
	sybil := mustGetProject(rid, pSybil)

	// Verify Standard QF would have been captured by the 4-wallet ring:
	// Grass std = 45 * 250,000 = 11,250,000; Sybil std = 6 * 25,000,000 = 150,000,000 (93.02%!)
	if grass.StandardWeight != 11250000 || sybil.StandardWeight != 150000000 {
		t.Fatalf("unexpected standard weights: grass=%d sybil=%d", grass.StandardWeight, sybil.StandardWeight)
	}
	if sybil.EstimatedStandardMatchUgnot <= 90000000 {
		t.Fatalf("expected standard QF to let sybil capture >90 GNOT, got %d", sybil.EstimatedStandardMatchUgnot)
	}

	// Verify Pairwise-Bounded QF flips the outcome decisively:
	// Grass pw = 45 * 125,000 = 5,625,000; Sybil pw = 6 * floor(25e6*250000/25250000) = 6 * 247,524 = 1,485,144
	if grass.PairwiseWeight != 5625000 || sybil.PairwiseWeight != 1485144 {
		t.Fatalf("unexpected pairwise weights: grass=%d sybil=%d", grass.PairwiseWeight, sybil.PairwiseWeight)
	}

	// Claim both grants and confirm grassroots gets >79 GNOT of the 100 GNOT matching pool!
	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	totalGrass := ClaimProjectGrant(cross(cur), rid, pGrass)
	matchGrass := totalGrass - 2500000

	testing.SetRealm(testing.NewUserRealm(proj2Rec))
	fundSend(proj2Rec, 0)
	totalSybil := ClaimProjectGrant(cross(cur), rid, pSybil)
	matchSybil := totalSybil - 100000000

	if matchGrass+matchSybil != 100000000 {
		t.Fatalf("matching pool conservation failed: %d + %d != 100000000", matchGrass, matchSybil)
	}
	if matchGrass <= 79000000 || matchSybil >= 21000000 {
		t.Fatalf("pairwise damping failed to reclaim pool: grassMatch=%d sybilMatch=%d", matchGrass, matchSybil)
	}
	VerifySolvency()
}

func TestSelfFundingDuplicateRecipientAndContributionGuards(cur realm, t *testing.T) {
	resetForTest()

	curH := runtime.ChainHeight()
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 1000000)
	rid := CreateRound(
		cross(cur),
		"Guard Enforcement Round",
		100000,
		50000,   // min = 0.05 GNOT
		200000,  // max per wallet = 0.20 GNOT
		curH+5,  // starts in 5 blocks
		curH+15,
	)

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	p1 := RegisterProject(cross(cur), rid, "Open Source Wallet", proj1Rec.String())

	// Duplicate recipient in same round must panic
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	assertPanics(t, "duplicate recipient registration", func() {
		RegisterProject(cross(cur), rid, "Clone Project", proj1Rec.String())
	})

	// Contribute before StartHeight must panic
	donor := actorAddr("guard_donor")
	testing.SetRealm(testing.NewUserRealm(donor))
	fundSend(donor, 100000)
	assertPanics(t, "contribute before startHeight", func() {
		Contribute(cross(cur), rid, p1)
	})

	testing.SkipHeights(5) // now at StartHeight

	// Self-funding wash attack (recipient donating to own project) must panic!
	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 100000)
	assertPanics(t, "self-funding wash attack", func() {
		Contribute(cross(cur), rid, p1)
	})

	// Below minimum contribution must panic
	testing.SetRealm(testing.NewUserRealm(donor))
	fundSend(donor, 49999)
	assertPanics(t, "below minContributionUgnot", func() {
		Contribute(cross(cur), rid, p1)
	})

	// First valid contribution: 120,000 ugnot
	testing.SetRealm(testing.NewUserRealm(donor))
	fundSend(donor, 120000)
	if tot := Contribute(cross(cur), rid, p1); tot != 120000 {
		t.Fatalf("expected wallet total 120000, got %d", tot)
	}

	// Second contribution exceeding cumulative maxContributionPerWalletUgnot (120,000 + 80,001 > 200,000) must panic
	testing.SetRealm(testing.NewUserRealm(donor))
	fundSend(donor, 80001)
	assertPanics(t, "cumulative per-wallet cap exceeded", func() {
		Contribute(cross(cur), rid, p1)
	})

	// Exact cap hit (120,000 + 80,000 = 200,000) succeeds
	testing.SetRealm(testing.NewUserRealm(donor))
	fundSend(donor, 80000)
	if tot := Contribute(cross(cur), rid, p1); tot != 200000 {
		t.Fatalf("expected exact wallet cap 200000, got %d", tot)
	}

	// Advance past EndHeight -> Contribute must panic
	testing.SkipHeights(11)
	donor2 := actorAddr("late_donor")
	testing.SetRealm(testing.NewUserRealm(donor2))
	fundSend(donor2, 50000)
	assertPanics(t, "contribute after endHeight", func() {
		Contribute(cross(cur), rid, p1)
	})

	// Finalize and check non-recipient claim + double claim guards
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	FinalizeRound(cross(cur), rid)

	testing.SetRealm(testing.NewUserRealm(donor))
	fundSend(donor, 0)
	assertPanics(t, "non-recipient ClaimProjectGrant", func() {
		ClaimProjectGrant(cross(cur), rid, p1)
	})

	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	ClaimProjectGrant(cross(cur), rid, p1)

	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	assertPanics(t, "double ClaimProjectGrant", func() {
		ClaimProjectGrant(cross(cur), rid, p1)
	})

	VerifySolvency()
}

func TestProgressiveZeroDustPrimeWeightsClaimOrderInvariance(cur realm, t *testing.T) {
	resetForTest()

	primePool := int64(1000003) // prime matching pool ugnot
	curH := runtime.ChainHeight()

	// Create 2 identical rounds to test forward vs reverse claim order
	var roundIDs [2]uint64
	for idx := 0; idx < 2; idx++ {
		testing.SetRealm(testing.NewUserRealm(creatorAddr))
		fundSend(creatorAddr, primePool)
		rid := CreateRound(cross(cur), "Prime Dust Round", 100003, 1000, 10000000, curH, curH+10)
		roundIDs[idx] = rid

		testing.SetRealm(testing.NewUserRealm(creatorAddr))
		fundSend(creatorAddr, 0)
		p1 := RegisterProject(cross(cur), rid, "Prime Project Alpha", proj1Rec.String())
		p2 := RegisterProject(cross(cur), rid, "Prime Project Beta", proj2Rec.String())
		p3 := RegisterProject(cross(cur), rid, "Prime Project Gamma", proj3Rec.String())

		// Give each project distinct prime contribution combinations (>=2 donors each)
		donors := []address{
			actorAddr("pd_1"), actorAddr("pd_2"), actorAddr("pd_3"),
			actorAddr("pd_4"), actorAddr("pd_5"), actorAddr("pd_6"),
		}
		// P1: d0 (100003), d1 (100019), d2 (100043)
		for k, amt := range []int64{100003, 100019, 100043} {
			testing.SetRealm(testing.NewUserRealm(donors[k]))
			fundSend(donors[k], amt)
			Contribute(cross(cur), rid, p1)
		}
		// P2: d2 (100049), d3 (100057) -> d2 overlaps P1/P2 for cross-project C_ij!
		for k, amt := range []int64{100049, 100057} {
			testing.SetRealm(testing.NewUserRealm(donors[k+2]))
			fundSend(donors[k+2], amt)
			Contribute(cross(cur), rid, p2)
		}
		// P3: d3 (100069), d4 (100103), d5 (100109)
		for k, amt := range []int64{100069, 100103, 100109} {
			testing.SetRealm(testing.NewUserRealm(donors[k+3]))
			fundSend(donors[k+3], amt)
			Contribute(cross(cur), rid, p3)
		}
	}

	testing.SkipHeights(11)
	for _, rid := range roundIDs {
		testing.SetRealm(testing.NewUserRealm(creatorAddr))
		fundSend(creatorAddr, 0)
		FinalizeRound(cross(cur), rid)
	}

	recs := []address{proj1Rec, proj2Rec, proj3Rec}

	// Round 1: claim in forward order (1, 2, 3)
	var sumMatchForward int64
	for i := 0; i < 3; i++ {
		pid := uint64(i + 1)
		p := mustGetProject(roundIDs[0], pid)
		direct := p.DirectUgnot
		testing.SetRealm(testing.NewUserRealm(recs[i]))
		fundSend(recs[i], 0)
		tot := ClaimProjectGrant(cross(cur), roundIDs[0], pid)
		sumMatchForward += tot - direct
	}
	if sumMatchForward != primePool {
		t.Fatalf("forward claim dust detected: sum=%d want=%d", sumMatchForward, primePool)
	}

	// Round 2: claim in reverse order (3, 2, 1)
	var sumMatchReverse int64
	for i := 2; i >= 0; i-- {
		pid := uint64(i + 1)
		p := mustGetProject(roundIDs[1], pid)
		direct := p.DirectUgnot
		testing.SetRealm(testing.NewUserRealm(recs[i]))
		fundSend(recs[i], 0)
		tot := ClaimProjectGrant(cross(cur), roundIDs[1], pid)
		sumMatchReverse += tot - direct
	}
	if sumMatchReverse != primePool {
		t.Fatalf("reverse claim dust detected: sum=%d want=%d", sumMatchReverse, primePool)
	}

	for _, rid := range roundIDs {
		r := mustGetRound(rid)
		if r.RemainingMatchPoolUgnot != 0 || r.RemainingMatchWeight != 0 || r.RemainingDirectPoolUgnot != 0 {
			t.Fatalf("non-zero residual in round %d: matchPool=%d weight=%d direct=%d", rid, r.RemainingMatchPoolUgnot, r.RemainingMatchWeight, r.RemainingDirectPoolUgnot)
		}
	}
	VerifySolvency()
}

func TestZeroQuorumUnmatchedSponsorRefundZeroTrappedFunds(cur realm, t *testing.T) {
	resetForTest()

	curH := runtime.ChainHeight()
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 3000000) // Sponsor 1 seeds 3 GNOT
	rid := CreateRound(cross(cur), "Zero Quorum Refund Round", 200000, 10000, 5000000, curH, curH+10)

	// Sponsor 2 adds 2 GNOT via FundMatchingPool
	testing.SetRealm(testing.NewUserRealm(sponsor2))
	fundSend(sponsor2, 2000000)
	if pool := FundMatchingPool(cross(cur), rid); pool != 5000000 {
		t.Fatalf("expected 5000000 matching pool, got %d", pool)
	}

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	p1 := RegisterProject(cross(cur), rid, "Lonely Prototype", proj1Rec.String())

	// Only 1 donor contributes 0.5 GNOT -> 0 pairs -> TotalPairwiseWeight == 0
	soloDonor := actorAddr("only_donor")
	testing.SetRealm(testing.NewUserRealm(soloDonor))
	fundSend(soloDonor, 500000)
	Contribute(cross(cur), rid, p1)

	testing.SkipHeights(11)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	status := FinalizeRound(cross(cur), rid)
	if status != RoundStatusFinalizedUnmatched {
		t.Fatalf("expected FINALIZED_UNMATCHED, got %s", status)
	}

	// Project 1 still claims its exact 500,000 ugnot direct donation
	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	if got := ClaimProjectGrant(cross(cur), rid, p1); got != 500000 {
		t.Fatalf("expected 500000 direct claim, got %d", got)
	}

	// Both sponsors reclaim 100% of their matching pool deposits
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	if ref1 := ClaimSponsorRefund(cross(cur), rid); ref1 != 3000000 {
		t.Fatalf("expected sponsor1 refund 3000000, got %d", ref1)
	}

	testing.SetRealm(testing.NewUserRealm(sponsor2))
	fundSend(sponsor2, 0)
	if ref2 := ClaimSponsorRefund(cross(cur), rid); ref2 != 2000000 {
		t.Fatalf("expected sponsor2 refund 2000000, got %d", ref2)
	}

	// Double sponsor refund must panic
	testing.SetRealm(testing.NewUserRealm(sponsor2))
	fundSend(sponsor2, 0)
	assertPanics(t, "double ClaimSponsorRefund", func() {
		ClaimSponsorRefund(cross(cur), rid)
	})

	// Withdraw all three actors -> realm balance drops to exact 0
	for _, a := range []address{proj1Rec, creatorAddr, sponsor2} {
		testing.SetRealm(testing.NewUserRealm(a))
		fundSend(a, 0)
		Withdraw(cross(cur))
	}

	st := GetStats()
	if st.ExpectedRealmBalanceUgnot != 0 || st.ConservationDiscrepancy != 0 {
		t.Fatalf("trapped funds detected: expected=%d disc=%d", st.ExpectedRealmBalanceUgnot, st.ConservationDiscrepancy)
	}
}

func TestCreationGuardsAndBeforeEndFinalizeRejection(cur realm, t *testing.T) {
	resetForTest()
	curH := runtime.ChainHeight()

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	assertPanics(t, "short title", func() {
		CreateRound(cross(cur), "ab", 10000, 1000, 100000, curH, curH+10)
	})
	assertPanics(t, "pairwiseM below floor", func() {
		CreateRound(cross(cur), "Low M Round", 999, 1000, 100000, curH, curH+10)
	})
	assertPanics(t, "minContrib below floor", func() {
		CreateRound(cross(cur), "Low Min Round", 10000, 999, 100000, curH, curH+10)
	})
	assertPanics(t, "maxContrib < minContrib", func() {
		CreateRound(cross(cur), "Inverted Cap Round", 10000, 50000, 49999, curH, curH+10)
	})
	assertPanics(t, "endHeight <= startHeight", func() {
		CreateRound(cross(cur), "Bad Window Round", 10000, 1000, 100000, curH+5, curH+5)
	})
	assertPanics(t, "past startHeight", func() {
		CreateRound(cross(cur), "Past Start Round", 10000, 1000, 100000, curH-1, curH+10)
	})

	rid := CreateRound(cross(cur), "Valid Guard Round", 100000, 1000, 1000000, curH, curH+10)
	p1 := RegisterProject(cross(cur), rid, "Core Bridge Tooling", proj1Rec.String())

	// Finalize at EndHeight (not strictly greater) must panic
	testing.SkipHeights(10)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	assertPanics(t, "finalize at endHeight", func() {
		FinalizeRound(cross(cur), rid)
	})

	// Two donors contribute at exact EndHeight (still inclusive!)
	d1 := actorAddr("end_d1")
	d2 := actorAddr("end_d2")
	testing.SetRealm(testing.NewUserRealm(d1))
	fundSend(d1, 10000)
	Contribute(cross(cur), rid, p1)
	testing.SetRealm(testing.NewUserRealm(d2))
	fundSend(d2, 10000)
	Contribute(cross(cur), rid, p1)

	// 1 block past EndHeight -> finalize succeeds
	testing.SkipHeights(1)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	if st := FinalizeRound(cross(cur), rid); st != RoundStatusFinalized {
		t.Fatalf("expected FINALIZED, got %s", st)
	}

	// Double finalize & ClaimSponsorRefund on matched round must panic
	assertPanics(t, "double FinalizeRound", func() {
		FinalizeRound(cross(cur), rid)
	})
	assertPanics(t, "ClaimSponsorRefund on FINALIZED round", func() {
		ClaimSponsorRefund(cross(cur), rid)
	})
}

func TestMultiRoundIsolationAndFundMatchingPoolTopUp(cur realm, t *testing.T) {
	resetForTest()
	curH := runtime.ChainHeight()

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 1000000)
	r1 := CreateRound(cross(cur), "Round Alpha", 100000, 10000, 10000000, curH, curH+10)

	testing.SetRealm(testing.NewUserRealm(sponsor2))
	fundSend(sponsor2, 0)
	r2 := CreateRound(cross(cur), "Round Beta", 500000, 10000, 10000000, curH, curH+20)

	// Top up Round Beta via FundMatchingPool
	testing.SetRealm(testing.NewUserRealm(sponsor2))
	fundSend(sponsor2, 4000000)
	FundMatchingPool(cross(cur), r2)

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	p1 := RegisterProject(cross(cur), r1, "Alpha Tool", proj1Rec.String())
	p2 := RegisterProject(cross(cur), r2, "Beta Tool", proj1Rec.String()) // same recipient allowed in a DIFFERENT round!

	d1 := actorAddr("iso_d1")
	d2 := actorAddr("iso_d2")
	for _, d := range []address{d1, d2} {
		testing.SetRealm(testing.NewUserRealm(d))
		fundSend(d, 100000)
		Contribute(cross(cur), r1, p1)
		testing.SetRealm(testing.NewUserRealm(d))
		fundSend(d, 250000)
		Contribute(cross(cur), r2, p2)
	}

	// Finalize Round 1 at height +11 while Round 2 remains ACTIVE
	testing.SkipHeights(11)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	FinalizeRound(cross(cur), r1)

	stMid := GetStats()
	if stMid.ActiveRoundCount != 1 || stMid.FinalizedRoundCount != 1 || stMid.ConservationDiscrepancy != 0 {
		t.Fatalf("unexpected mid-state stats: active=%d fin=%d disc=%d", stMid.ActiveRoundCount, stMid.FinalizedRoundCount, stMid.ConservationDiscrepancy)
	}

	// Claim Round 1 grant (200,000 direct + 1,000,000 match = 1,200,000)
	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	if got := ClaimProjectGrant(cross(cur), r1, p1); got != 1200000 {
		t.Fatalf("expected 1200000 from Round 1, got %d", got)
	}
	VerifySolvency()
}

func TestAuditChainIntegrityAndGnowebRenderRoutes(cur realm, t *testing.T) {
	resetForTest()
	curH := runtime.ChainHeight()

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 5000000)
	rid := CreateRound(cross(cur), "Gnoweb Audit Round", 250000, 10000, 10000000, curH, curH+10)

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	p1 := RegisterProject(cross(cur), rid, "Gno Explorer", proj1Rec.String())

	d1 := actorAddr("aud_d1")
	d2 := actorAddr("aud_d2")
	testing.SetRealm(testing.NewUserRealm(d1))
	fundSend(d1, 250000)
	Contribute(cross(cur), rid, p1)
	testing.SetRealm(testing.NewUserRealm(d2))
	fundSend(d2, 250000)
	Contribute(cross(cur), rid, p1)

	// Verify cryptographic SHA-256 hash chain across all audit entries
	prev := genesisDigest
	count := 0
	auditsBySeq.Iterate("", "", func(_ string, val any) bool {
		e := val.(*AuditEntry)
		if e.PrevDigest != prev {
			t.Fatalf("broken audit chain at seq %d: got prev=%s want=%s", e.Seq, e.PrevDigest, prev)
		}
		recomputed := computeReceiptDigest(e.PrevDigest, e.Action, e.RoundID, e.ProjectID, e.Height, e.Actor, e.AmountUgnot, e.Note)
		if e.Digest != recomputed {
			t.Fatalf("digest mismatch at seq %d", e.Seq)
		}
		prev = e.Digest
		count++
		return false
	})
	if count != 4 || prev != latestAuditDigest {
		t.Fatalf("unexpected audit count=%d or head digest mismatch", count)
	}

	// Verify all Render() routes and JSON queries
	overview := Render("")
	if !strings.Contains(overview, "GrantMatch") || !strings.Contains(overview, "Gnoweb Audit Round") {
		t.Fatalf("unexpected Render overview output")
	}
	detail := Render("round/1")
	if !strings.Contains(detail, "Standard QF vs Pairwise-Bounded QF") || !strings.Contains(detail, "Gno Explorer") {
		t.Fatalf("unexpected Render round/1 output")
	}
	audit := Render("audit")
	if !strings.Contains(audit, "CONTRIBUTION_RECORDED") {
		t.Fatalf("unexpected Render audit output")
	}
	safety := Render("safety")
	if !strings.Contains(safety, "Delta = 0 ugnot") {
		t.Fatalf("unexpected Render safety output")
	}
	unknown := Render("round/999")
	if !strings.Contains(unknown, "Round not found") {
		t.Fatalf("unexpected Render missing round output")
	}
	statsJSON := GetStatsJSON()
	if !strings.Contains(statsJSON, `"conservationDiscrepancy":0`) {
		t.Fatalf("unexpected GetStatsJSON: %s", statsJSON)
	}
	roundJSON := GetRoundJSON(rid)
	if !strings.Contains(roundJSON, `"pairwiseM":250000`) {
		t.Fatalf("unexpected GetRoundJSON: %s", roundJSON)
	}
}

func TestCEIWithdrawEmptyAndDoubleWithdrawGuards(cur realm, t *testing.T) {
	resetForTest()
	curH := runtime.ChainHeight()

	// Empty withdraw must panic
	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	assertPanics(t, "withdraw with zero pending claim", func() {
		Withdraw(cross(cur))
	})

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 1000000)
	rid := CreateRound(cross(cur), "CEI Withdraw Round", 100000, 10000, 5000000, curH, curH+5)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	p1 := RegisterProject(cross(cur), rid, "Civic Public Tool", proj1Rec.String())

	for _, tag := range []string{"cei_d1", "cei_d2"} {
		d := actorAddr(tag)
		testing.SetRealm(testing.NewUserRealm(d))
		fundSend(d, 100000)
		Contribute(cross(cur), rid, p1)
	}
	testing.SkipHeights(6)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	FinalizeRound(cross(cur), rid)

	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	ClaimProjectGrant(cross(cur), rid, p1)

	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	if w := Withdraw(cross(cur)); w != 1200000 {
		t.Fatalf("expected withdraw 1200000, got %d", w)
	}
	if got := GetWithdrawn(proj1Rec.String()); got != 1200000 {
		t.Fatalf("expected cumulative withdrawn 1200000, got %d", got)
	}

	// Second withdraw must panic
	testing.SetRealm(testing.NewUserRealm(proj1Rec))
	fundSend(proj1Rec, 0)
	assertPanics(t, "double Withdraw", func() {
		Withdraw(cross(cur))
	})
	VerifySolvency()
}

func TestCrossProjectPairwiseBoundTheorem(cur realm, t *testing.T) {
	resetForTest()
	curH := runtime.ChainHeight()

	const pairwiseM int64 = 250000
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 10000000)
	rid := CreateRound(cross(cur), "Cross-Project Collusion Ceiling", pairwiseM, 10000, 100000000, curH, curH+10)

	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	p1 := RegisterProject(cross(cur), rid, "Decoy Project A", proj1Rec.String())
	p2 := RegisterProject(cross(cur), rid, "Decoy Project B", proj2Rec.String())

	// Exactly 1 colluding pair (c1, c2) funds BOTH projects heavily (25 GNOT each on both projects!)
	c1 := actorAddr("cross_c1")
	c2 := actorAddr("cross_c2")
	for _, pid := range []uint64{p1, p2} {
		for _, c := range []address{c1, c2} {
			testing.SetRealm(testing.NewUserRealm(c))
			fundSend(c, 25000000)
			Contribute(cross(cur), rid, pid)
		}
	}

	testing.SkipHeights(11)
	testing.SetRealm(testing.NewUserRealm(creatorAddr))
	fundSend(creatorAddr, 0)
	FinalizeRound(cross(cur), rid)

	proj1 := mustGetProject(rid, p1)
	proj2 := mustGetProject(rid, p2)

	// Unbounded Standard QF gives 25,000,000 + 25,000,000 = 50,000,000 across the two decoy projects!
	if proj1.StandardWeight+proj2.StandardWeight != 50000000 {
		t.Fatalf("expected standard total 50000000, got %d", proj1.StandardWeight+proj2.StandardWeight)
	}
	// Vitalik Pairwise Ceiling Theorem: sum_p damped_p(c1, c2) MUST stay strictly < pairwiseM (250,000)!
	combinedPw := proj1.PairwiseWeight + proj2.PairwiseWeight
	if combinedPw >= pairwiseM || combinedPw <= 0 {
		t.Fatalf("pairwise ceiling violated: combined=%d M=%d", combinedPw, pairwiseM)
	}
	VerifySolvency()
}
