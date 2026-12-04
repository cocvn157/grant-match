package grantmatch

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"chain/runtime/unsafe"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/seqid/v0"
	"gno.land/p/nt/ufmt/v0"
)

const (
	DenomUgnot                      = "ugnot"
	MinContributionFloorUgnot int64 = 1000           // 0.001 GNOT anti-spam floor (ISqrt >= 31)
	MaxWalletContribUgnot     int64 = 1000000000000  // 1,000,000 GNOT overflow-safe wallet cap
	MinPairwiseM              int64 = 1000           // 0.001 GNOT minimum pairwise ceiling M
	MaxPairwiseM              int64 = 1000000000000  // 1,000,000 GNOT maximum pairwise ceiling M
	MaxDurationBlocks         int64 = 20000000
	MaxProjectsPerRound             = 32
	MaxContributorsPerRound         = 128
	MaxTitleLen                     = 72
	MaxProjectNameLen               = 64
	genesisDigest                   = "0000000000000000000000000000000000000000000000000000000000000000"

	RoundStatusActive             = "ACTIVE"
	RoundStatusFinalized          = "FINALIZED"
	RoundStatusFinalizedUnmatched = "FINALIZED_UNMATCHED"

	PhaseUpcoming        = "UPCOMING"
	PhaseContributing    = "CONTRIBUTING"
	PhaseReadyToFinalize = "READY_TO_FINALIZE"
)

// FundingRound represents a Pairwise-Bounded Quadratic Funding public-goods grant round
// with deterministic integer math, self-funding guards, and progressive zero-dust claims.
type FundingRound struct {
	ID                            uint64
	Title                         string
	Creator                       address
	PairwiseM                     int64
	MinContributionUgnot          int64
	MaxContributionPerWalletUgnot int64
	CreatedHeight                 int64
	StartHeight                   int64
	EndHeight                     int64
	FinalizedHeight               int64
	Status                        string
	ProjectCount                  uint64
	ContributorCount              int
	MatchingPoolUgnot             int64
	TotalDirectUgnot              int64
	RemainingDirectPoolUgnot      int64
	RemainingMatchPoolUgnot       int64
	RemainingMatchWeight          int64
	RemainingSponsorRefundUgnot   int64
	RemainingSponsorShares        int64
	TotalStandardWeight           int64
	TotalPairwiseWeight           int64
	ClaimedDirectUgnot            int64
	ClaimedMatchUgnot             int64
	ClaimedSponsorRefundUgnot     int64
	LatestReceiptDigest           string
}

// Project represents a verified public-goods recipient inside a FundingRound.
type Project struct {
	ID                          uint64
	RoundID                     uint64
	Name                        string
	Recipient                   address
	RegisteredHeight            int64
	ContributorCount            int
	DirectUgnot                 int64
	RemainingDirectUgnot        int64
	StandardWeight              int64
	PairwiseWeight              int64
	RemainingMatchWeight        int64
	EstimatedStandardMatchUgnot int64
	ClaimedDirectUgnot          int64
	ClaimedMatchUgnot           int64
	Claimed                     bool
}

// AuditEntry records a SHA-256 hash-chained state transition for deterministic auditing.
type AuditEntry struct {
	Seq         uint64
	Height      int64
	Action      string
	RoundID     uint64
	ProjectID   uint64
	Actor       address
	AmountUgnot int64
	Note        string
	PrevDigest  string
	Digest      string
}

// ProtocolStats summarizes global GrantMatch accounting and exact ugnot conservation.
type ProtocolStats struct {
	ChainID                   string
	BlockHeight               int64
	RoundCount                int
	ActiveRoundCount          int
	FinalizedRoundCount       int
	UnmatchedRoundCount       int
	AuditCount                int
	TotalDepositedUgnot       int64
	TotalRoundReservesUgnot   int64
	TotalPendingClaimsUgnot   int64
	TotalWithdrawnUgnot       int64
	ExpectedRealmBalanceUgnot int64
	ConservationDiscrepancy   int64
	LatestAuditDigest         string
}

var (
	roundsByID              *avl.Tree // padUint64Key(roundID) -> *FundingRound
	projectsByKey           *avl.Tree // roundProjectKey(roundID, projectID) -> *Project
	recipientRegistry       *avl.Tree // roundAddrKey(roundID, recipient) -> uint64 (projectID)
	roundContributors       *avl.Tree // roundAddrKey(roundID, donor) -> bool
	contributions           *avl.Tree // roundProjectAddrKey(roundID, projectID, donor) -> int64
	sponsorContribs         *avl.Tree // roundAddrKey(roundID, sponsor) -> int64
	pendingClaims           *avl.Tree // addr.String() -> int64
	withdrawnByAddr         *avl.Tree // addr.String() -> int64
	auditsBySeq             *avl.Tree // padUint64Key(seq) -> *AuditEntry
	nextRoundSeq            seqid.ID
	nextAuditSeq            seqid.ID
	latestAuditDigest       string
	totalDepositedUgnot     int64
	totalRoundReservesUgnot int64
	totalPendingClaimsUgnot int64
	totalWithdrawnUgnot     int64
)

func init() {
	roundsByID = avl.NewTree()
	projectsByKey = avl.NewTree()
	recipientRegistry = avl.NewTree()
	roundContributors = avl.NewTree()
	contributions = avl.NewTree()
	sponsorContribs = avl.NewTree()
	pendingClaims = avl.NewTree()
	withdrawnByAddr = avl.NewTree()
	auditsBySeq = avl.NewTree()
	latestAuditDigest = genesisDigest
}

// CreateRound opens a new Pairwise-Bounded Quadratic Funding round.
// The creator may optionally attach initial ugnot matching pool funds via OriginSend().
func CreateRound(
	cur realm,
	title string,
	pairwiseM int64,
	minContributionUgnot int64,
	maxContributionPerWalletUgnot int64,
	startHeight int64,
	endHeight int64,
) uint64 {
	require(cur.Previous().IsUserCall(), "CreateRound must be called directly by an EOA")
	creator := cur.Previous().Address()
	require(creator.IsValid(), "invalid creator address")

	cleanTitle := normalizeText(title, 3, MaxTitleLen, "title")
	require(pairwiseM >= MinPairwiseM && pairwiseM <= MaxPairwiseM, "pairwiseM out of valid bounds")
	require(
		minContributionUgnot >= MinContributionFloorUgnot && minContributionUgnot <= MaxWalletContribUgnot,
		"minContributionUgnot out of valid bounds",
	)
	require(
		maxContributionPerWalletUgnot >= minContributionUgnot && maxContributionPerWalletUgnot <= MaxWalletContribUgnot,
		"maxContributionPerWalletUgnot must be >= minContributionUgnot and <= cap",
	)

	curHeight := runtime.ChainHeight()
	require(startHeight >= curHeight, "startHeight cannot be in the past")
	require(startHeight < endHeight, "endHeight must be strictly greater than startHeight")
	require(safeSubInt64(endHeight, curHeight) <= MaxDurationBlocks, "round horizon exceeds maximum duration")

	sent := unsafe.OriginSend().AmountOf(DenomUgnot)
	require(sent >= 0, "invalid sent ugnot amount")

	roundID := uint64(nextRoundSeq.Next())
	r := &FundingRound{
		ID:                            roundID,
		Title:                         cleanTitle,
		Creator:                       creator,
		PairwiseM:                     pairwiseM,
		MinContributionUgnot:          minContributionUgnot,
		MaxContributionPerWalletUgnot: maxContributionPerWalletUgnot,
		CreatedHeight:                 curHeight,
		StartHeight:                   startHeight,
		EndHeight:                     endHeight,
		Status:                        RoundStatusActive,
		MatchingPoolUgnot:             sent,
		RemainingSponsorShares:        sent,
		LatestReceiptDigest:           genesisDigest,
	}

	if sent > 0 {
		sponsorContribs.Set(roundAddrKey(roundID, creator), sent)
		totalDepositedUgnot = safeAddInt64(totalDepositedUgnot, sent)
		totalRoundReservesUgnot = safeAddInt64(totalRoundReservesUgnot, sent)
	}

	r.LatestReceiptDigest = computeReceiptDigest(
		r.LatestReceiptDigest,
		"ROUND_CREATED",
		r.ID,
		0,
		curHeight,
		creator,
		sent,
		ufmt.Sprintf("M=%d min=%d max=%d start=%d end=%d", pairwiseM, minContributionUgnot, maxContributionPerWalletUgnot, startHeight, endHeight),
	)
	roundsByID.Set(padUint64Key(roundID), r)

	assertConservation()

	appendAudit(
		"ROUND_CREATED",
		r.ID,
		0,
		creator,
		sent,
		ufmt.Sprintf("title=%s M=%d window=%d..%d initial_match=%d", cleanTitle, pairwiseM, startHeight, endHeight, sent),
	)

	chain.Emit(
		"RoundCreated",
		"round_id", strconv.FormatUint(r.ID, 10),
		"creator", creator.String(),
		"pairwise_m", strconv.FormatInt(pairwiseM, 10),
		"initial_matching_ugnot", strconv.FormatInt(sent, 10),
		"start_height", strconv.FormatInt(startHeight, 10),
		"end_height", strconv.FormatInt(endHeight, 10),
	)
	return roundID
}

// FundMatchingPool allows any sponsor to add ugnot to an ACTIVE round's matching pool.
func FundMatchingPool(cur realm, roundID uint64) int64 {
	require(cur.Previous().IsUserCall(), "FundMatchingPool must be called directly by an EOA")
	sponsor := cur.Previous().Address()
	require(sponsor.IsValid(), "invalid sponsor address")

	sent := unsafe.OriginSend().AmountOf(DenomUgnot)
	require(sent > 0, "FundMatchingPool requires positive ugnot")

	r := mustGetRound(roundID)
	require(r.Status == RoundStatusActive, "round is no longer active")

	curHeight := runtime.ChainHeight()
	prevShare := GetSponsorContribution(roundID, sponsor.String())
	sponsorContribs.Set(roundAddrKey(roundID, sponsor), safeAddInt64(prevShare, sent))

	r.MatchingPoolUgnot = safeAddInt64(r.MatchingPoolUgnot, sent)
	r.RemainingSponsorShares = safeAddInt64(r.RemainingSponsorShares, sent)
	totalDepositedUgnot = safeAddInt64(totalDepositedUgnot, sent)
	totalRoundReservesUgnot = safeAddInt64(totalRoundReservesUgnot, sent)

	r.LatestReceiptDigest = computeReceiptDigest(
		r.LatestReceiptDigest,
		"MATCHING_POOL_FUNDED",
		r.ID,
		0,
		curHeight,
		sponsor,
		sent,
		ufmt.Sprintf("matching_pool=%d", r.MatchingPoolUgnot),
	)

	assertConservation()

	appendAudit(
		"MATCHING_POOL_FUNDED",
		r.ID,
		0,
		sponsor,
		sent,
		ufmt.Sprintf("added=%d matching_pool=%d", sent, r.MatchingPoolUgnot),
	)

	chain.Emit(
		"MatchingPoolFunded",
		"round_id", strconv.FormatUint(r.ID, 10),
		"sponsor", sponsor.String(),
		"amount_ugnot", strconv.FormatInt(sent, 10),
		"matching_pool_ugnot", strconv.FormatInt(r.MatchingPoolUgnot, 10),
	)
	return r.MatchingPoolUgnot
}

// RegisterProject registers a public-goods project with a unique recipient address inside roundID.
func RegisterProject(cur realm, roundID uint64, name string, recipientStr string) uint64 {
	require(cur.Previous().IsUserCall(), "RegisterProject must be called directly by an EOA")
	caller := cur.Previous().Address()
	require(caller.IsValid(), "invalid caller address")
	require(unsafe.OriginSend().AmountOf(DenomUgnot) == 0, "RegisterProject does not accept attached ugnot")

	r := mustGetRound(roundID)
	require(r.Status == RoundStatusActive, "round is no longer active")
	curHeight := runtime.ChainHeight()
	require(curHeight <= r.EndHeight, "project registration closed after endHeight")
	require(int(r.ProjectCount) < MaxProjectsPerRound, "round reached maximum project capacity")

	cleanName := normalizeText(name, 2, MaxProjectNameLen, "project name")
	recipient := parseValidAddress(recipientStr, "recipient")

	recKey := roundAddrKey(roundID, recipient)
	require(recipientRegistry.Get(recKey) == nil, "recipient already registered in this round")

	r.ProjectCount++
	projectID := r.ProjectCount
	proj := &Project{
		ID:               projectID,
		RoundID:          roundID,
		Name:             cleanName,
		Recipient:        recipient,
		RegisteredHeight: curHeight,
	}

	projectsByKey.Set(roundProjectKey(roundID, projectID), proj)
	recipientRegistry.Set(recKey, projectID)

	r.LatestReceiptDigest = computeReceiptDigest(
		r.LatestReceiptDigest,
		"PROJECT_REGISTERED",
		r.ID,
		projectID,
		curHeight,
		caller,
		0,
		ufmt.Sprintf("name=%s recipient=%s", cleanName, recipient.String()),
	)

	assertConservation()

	appendAudit(
		"PROJECT_REGISTERED",
		r.ID,
		projectID,
		caller,
		0,
		ufmt.Sprintf("name=%s recipient=%s", cleanName, shortAddr(recipient)),
	)

	chain.Emit(
		"ProjectRegistered",
		"round_id", strconv.FormatUint(r.ID, 10),
		"project_id", strconv.FormatUint(projectID, 10),
		"recipient", recipient.String(),
		"name", cleanName,
	)
	return projectID
}

// Contribute records a grassroots ugnot donation to projectID during [StartHeight, EndHeight].
// Enforces self-funding rejection, minimum contribution floor, per-wallet cap, and donor limit.
func Contribute(cur realm, roundID uint64, projectID uint64) int64 {
	require(cur.Previous().IsUserCall(), "Contribute must be called directly by an EOA")
	donor := cur.Previous().Address()
	require(donor.IsValid(), "invalid donor address")

	sent := unsafe.OriginSend().AmountOf(DenomUgnot)
	require(sent > 0, "Contribute requires positive ugnot")

	r := mustGetRound(roundID)
	require(r.Status == RoundStatusActive, "round is no longer active")

	curHeight := runtime.ChainHeight()
	require(curHeight >= r.StartHeight, "round contribution window has not started yet")
	require(curHeight <= r.EndHeight, "round contribution window has closed")

	proj := mustGetProject(roundID, projectID)

	// Anti-Sybil wash-funding guard: recipients cannot donate to their own project.
	require(donor != proj.Recipient, "self-funding rejected: recipient cannot contribute to own project")
	require(sent >= r.MinContributionUgnot, "contribution below round minimum")

	existing := GetContribution(roundID, projectID, donor.String())
	newWalletTotal := safeAddInt64(existing, sent)
	require(newWalletTotal <= r.MaxContributionPerWalletUgnot, "contribution exceeds per-wallet project cap")

	donorRoundKey := roundAddrKey(roundID, donor)
	if roundContributors.Get(donorRoundKey) == nil {
		require(r.ContributorCount < MaxContributorsPerRound, "round reached maximum distinct contributor capacity")
		roundContributors.Set(donorRoundKey, true)
		r.ContributorCount++
	}

	if existing == 0 {
		proj.ContributorCount++
	}
	contributions.Set(roundProjectAddrKey(roundID, projectID, donor), newWalletTotal)

	proj.DirectUgnot = safeAddInt64(proj.DirectUgnot, sent)
	proj.RemainingDirectUgnot = safeAddInt64(proj.RemainingDirectUgnot, sent)
	r.TotalDirectUgnot = safeAddInt64(r.TotalDirectUgnot, sent)
	r.RemainingDirectPoolUgnot = safeAddInt64(r.RemainingDirectPoolUgnot, sent)
	totalDepositedUgnot = safeAddInt64(totalDepositedUgnot, sent)
	totalRoundReservesUgnot = safeAddInt64(totalRoundReservesUgnot, sent)

	r.LatestReceiptDigest = computeReceiptDigest(
		r.LatestReceiptDigest,
		"CONTRIBUTION_RECORDED",
		r.ID,
		projectID,
		curHeight,
		donor,
		sent,
		ufmt.Sprintf("wallet_total=%d proj_direct=%d", newWalletTotal, proj.DirectUgnot),
	)

	assertConservation()

	appendAudit(
		"CONTRIBUTION_RECORDED",
		r.ID,
		projectID,
		donor,
		sent,
		ufmt.Sprintf("project=#%d wallet_total=%d proj_direct=%d", projectID, newWalletTotal, proj.DirectUgnot),
	)

	chain.Emit(
		"ContributionRecorded",
		"round_id", strconv.FormatUint(r.ID, 10),
		"project_id", strconv.FormatUint(projectID, 10),
		"donor", donor.String(),
		"amount_ugnot", strconv.FormatInt(sent, 10),
		"wallet_total_ugnot", strconv.FormatInt(newWalletTotal, 10),
	)
	return newWalletTotal
}

// FinalizeRound deterministically computes Standard QF telemetry and authoritative
// Pairwise-Bounded QF weights once BlockHeight > EndHeight.
// If no project achieved positive pairwise matching weight (e.g., <2 distinct contributors),
// transitions to FINALIZED_UNMATCHED and unlocks 100% matching pool refunds to sponsors.
func FinalizeRound(cur realm, roundID uint64) string {
	require(cur.Previous().IsUserCall(), "FinalizeRound must be called directly by an EOA")
	caller := cur.Previous().Address()
	require(caller.IsValid(), "invalid caller address")
	require(unsafe.OriginSend().AmountOf(DenomUgnot) == 0, "FinalizeRound does not accept attached ugnot")

	r := mustGetRound(roundID)
	require(r.Status == RoundStatusActive, "round already finalized")

	curHeight := runtime.ChainHeight()
	require(curHeight > r.EndHeight, "cannot finalize round before endHeight has passed")

	projects, stdWeights, pwWeights, totalStd, totalPw := computeRoundWeights(r)

	r.TotalStandardWeight = totalStd
	r.TotalPairwiseWeight = totalPw
	r.FinalizedHeight = curHeight

	for idx, proj := range projects {
		proj.StandardWeight = stdWeights[idx]
		proj.PairwiseWeight = pwWeights[idx]
		if totalStd > 0 && stdWeights[idx] > 0 {
			proj.EstimatedStandardMatchUgnot = MulDivInt64(r.MatchingPoolUgnot, stdWeights[idx], totalStd)
		} else {
			proj.EstimatedStandardMatchUgnot = 0
		}
	}

	if totalPw > 0 {
		r.Status = RoundStatusFinalized
		r.RemainingMatchPoolUgnot = r.MatchingPoolUgnot
		r.RemainingMatchWeight = totalPw
		r.RemainingSponsorRefundUgnot = 0
		for idx, proj := range projects {
			proj.RemainingMatchWeight = pwWeights[idx]
		}
	} else {
		r.Status = RoundStatusFinalizedUnmatched
		r.RemainingMatchPoolUgnot = 0
		r.RemainingMatchWeight = 0
		r.RemainingSponsorRefundUgnot = r.MatchingPoolUgnot
		for _, proj := range projects {
			proj.RemainingMatchWeight = 0
		}
	}

	r.LatestReceiptDigest = computeReceiptDigest(
		r.LatestReceiptDigest,
		"ROUND_FINALIZED",
		r.ID,
		0,
		curHeight,
		caller,
		r.MatchingPoolUgnot,
		ufmt.Sprintf("status=%s total_std=%d total_pw=%d", r.Status, totalStd, totalPw),
	)

	assertConservation()

	appendAudit(
		"ROUND_FINALIZED",
		r.ID,
		0,
		caller,
		r.MatchingPoolUgnot,
		ufmt.Sprintf("status=%s total_std=%d total_pw=%d projects=%d donors=%d", r.Status, totalStd, totalPw, len(projects), r.ContributorCount),
	)

	chain.Emit(
		"RoundFinalized",
		"round_id", strconv.FormatUint(r.ID, 10),
		"status", r.Status,
		"total_standard_weight", strconv.FormatInt(totalStd, 10),
		"total_pairwise_weight", strconv.FormatInt(totalPw, 10),
		"matching_pool_ugnot", strconv.FormatInt(r.MatchingPoolUgnot, 10),
	)
	return r.Status
}

// ClaimProjectGrant credits a project recipient's direct donations plus progressive zero-dust
// Pairwise-Bounded QF matching share into pendingClaims for CEI pull-withdrawal.
func ClaimProjectGrant(cur realm, roundID uint64, projectID uint64) int64 {
	require(cur.Previous().IsUserCall(), "ClaimProjectGrant must be called directly by an EOA")
	caller := cur.Previous().Address()
	require(caller.IsValid(), "invalid caller address")
	require(unsafe.OriginSend().AmountOf(DenomUgnot) == 0, "ClaimProjectGrant does not accept attached ugnot")

	r := mustGetRound(roundID)
	require(
		r.Status == RoundStatusFinalized || r.Status == RoundStatusFinalizedUnmatched,
		"round has not been finalized yet",
	)

	proj := mustGetProject(roundID, projectID)
	require(caller == proj.Recipient, "only the registered project recipient can claim")
	require(!proj.Claimed, "project grant already claimed")

	directPayout := proj.RemainingDirectUgnot
	var matchPayout int64
	if r.Status == RoundStatusFinalized && proj.RemainingMatchWeight > 0 {
		require(r.RemainingMatchWeight >= proj.RemainingMatchWeight, "matching weight accounting mismatch")
		matchPayout = MulDivInt64(r.RemainingMatchPoolUgnot, proj.RemainingMatchWeight, r.RemainingMatchWeight)
		require(r.RemainingMatchPoolUgnot >= matchPayout, "matching pool reserve deficit")
		r.RemainingMatchPoolUgnot = safeSubInt64(r.RemainingMatchPoolUgnot, matchPayout)
		r.RemainingMatchWeight = safeSubInt64(r.RemainingMatchWeight, proj.RemainingMatchWeight)
		r.ClaimedMatchUgnot = safeAddInt64(r.ClaimedMatchUgnot, matchPayout)
	}

	totalPayout := safeAddInt64(directPayout, matchPayout)
	require(totalPayout > 0, "no direct donations or matching grant to claim")

	curHeight := runtime.ChainHeight()
	proj.RemainingDirectUgnot = 0
	proj.RemainingMatchWeight = 0
	proj.ClaimedDirectUgnot = directPayout
	proj.ClaimedMatchUgnot = matchPayout
	proj.Claimed = true

	r.RemainingDirectPoolUgnot = safeSubInt64(r.RemainingDirectPoolUgnot, directPayout)
	r.ClaimedDirectUgnot = safeAddInt64(r.ClaimedDirectUgnot, directPayout)
	totalRoundReservesUgnot = safeSubInt64(totalRoundReservesUgnot, totalPayout)
	creditPendingClaim(caller, totalPayout)

	r.LatestReceiptDigest = computeReceiptDigest(
		r.LatestReceiptDigest,
		"PROJECT_GRANT_CLAIMED",
		r.ID,
		projectID,
		curHeight,
		caller,
		totalPayout,
		ufmt.Sprintf("direct=%d match=%d rem_match_pool=%d", directPayout, matchPayout, r.RemainingMatchPoolUgnot),
	)

	assertConservation()

	appendAudit(
		"PROJECT_GRANT_CLAIMED",
		r.ID,
		projectID,
		caller,
		totalPayout,
		ufmt.Sprintf("direct=%d match=%d rem_match=%d rem_weight=%d", directPayout, matchPayout, r.RemainingMatchPoolUgnot, r.RemainingMatchWeight),
	)

	chain.Emit(
		"ProjectGrantClaimed",
		"round_id", strconv.FormatUint(r.ID, 10),
		"project_id", strconv.FormatUint(projectID, 10),
		"recipient", caller.String(),
		"direct_ugnot", strconv.FormatInt(directPayout, 10),
		"match_ugnot", strconv.FormatInt(matchPayout, 10),
		"total_ugnot", strconv.FormatInt(totalPayout, 10),
	)
	return totalPayout
}

// ClaimSponsorRefund returns a sponsor's progressive zero-dust refund when a round finalizes
// as FINALIZED_UNMATCHED (zero qualifying pairwise matching weight), ensuring zero trapped funds.
func ClaimSponsorRefund(cur realm, roundID uint64) int64 {
	require(cur.Previous().IsUserCall(), "ClaimSponsorRefund must be called directly by an EOA")
	sponsor := cur.Previous().Address()
	require(sponsor.IsValid(), "invalid sponsor address")
	require(unsafe.OriginSend().AmountOf(DenomUgnot) == 0, "ClaimSponsorRefund does not accept attached ugnot")

	r := mustGetRound(roundID)
	require(r.Status == RoundStatusFinalizedUnmatched, "sponsor refunds are only available in FINALIZED_UNMATCHED rounds")

	share := GetSponsorContribution(roundID, sponsor.String())
	require(share > 0, "no unclaimed sponsor contribution for caller")
	require(r.RemainingSponsorShares >= share, "sponsor share accounting mismatch")

	refund := MulDivInt64(r.RemainingSponsorRefundUgnot, share, r.RemainingSponsorShares)
	require(refund > 0 && r.RemainingSponsorRefundUgnot >= refund, "sponsor refund reserve deficit")

	curHeight := runtime.ChainHeight()
	sponsorContribs.Set(roundAddrKey(roundID, sponsor), int64(0))
	r.RemainingSponsorRefundUgnot = safeSubInt64(r.RemainingSponsorRefundUgnot, refund)
	r.RemainingSponsorShares = safeSubInt64(r.RemainingSponsorShares, share)
	r.ClaimedSponsorRefundUgnot = safeAddInt64(r.ClaimedSponsorRefundUgnot, refund)
	totalRoundReservesUgnot = safeSubInt64(totalRoundReservesUgnot, refund)
	creditPendingClaim(sponsor, refund)

	r.LatestReceiptDigest = computeReceiptDigest(
		r.LatestReceiptDigest,
		"SPONSOR_REFUND_CLAIMED",
		r.ID,
		0,
		curHeight,
		sponsor,
		refund,
		ufmt.Sprintf("rem_refund=%d rem_shares=%d", r.RemainingSponsorRefundUgnot, r.RemainingSponsorShares),
	)

	assertConservation()

	appendAudit(
		"SPONSOR_REFUND_CLAIMED",
		r.ID,
		0,
		sponsor,
		refund,
		ufmt.Sprintf("refund=%d rem_refund=%d", refund, r.RemainingSponsorRefundUgnot),
	)

	chain.Emit(
		"SponsorRefundClaimed",
		"round_id", strconv.FormatUint(r.ID, 10),
		"sponsor", sponsor.String(),
		"refund_ugnot", strconv.FormatInt(refund, 10),
	)
	return refund
}

// Withdraw transfers the caller's entire accumulated pendingClaims balance using strict
// Checks-Effects-Interactions (CEI) ordering and conservation verification prior to SendCoins.
func Withdraw(cur realm) int64 {
	require(cur.Previous().IsUserCall(), "Withdraw must be called directly by an EOA")
	caller := cur.Previous().Address()
	require(caller.IsValid(), "invalid caller address")
	require(unsafe.OriginSend().AmountOf(DenomUgnot) == 0, "Withdraw does not accept attached ugnot")

	amount := GetPendingClaim(caller.String())
	require(amount > 0, "no pending ugnot claim to withdraw")

	// CEI: commit state mutations and prove exact conservation BEFORE external SendCoins.
	pendingClaims.Set(caller.String(), int64(0))
	totalPendingClaimsUgnot = safeSubInt64(totalPendingClaimsUgnot, amount)
	totalWithdrawnUgnot = safeAddInt64(totalWithdrawnUgnot, amount)

	newWithdrawn := safeAddInt64(GetWithdrawn(caller.String()), amount)
	withdrawnByAddr.Set(caller.String(), newWithdrawn)

	assertConservation()

	appendAudit(
		"CLAIM_WITHDRAWN",
		0,
		0,
		caller,
		amount,
		ufmt.Sprintf("cumulative_withdrawn=%d", newWithdrawn),
	)

	realmAddr := cur.Address()
	banker_ := banker.NewBanker(banker.BankerTypeRealmSend, cur)
	require(banker_.GetCoin(realmAddr, DenomUgnot) >= amount, "realm grantmatch vault coin deficit")
	banker_.SendCoins(realmAddr, caller, chain.NewCoins(chain.NewCoin(DenomUgnot, amount)))

	chain.Emit(
		"ClaimWithdrawn",
		"recipient", caller.String(),
		"amount_ugnot", strconv.FormatInt(amount, 10),
	)
	return amount
}

// --- Read-Only Queries, Conservation Proof & gnoweb Render() ---

// VerifySolvency proves per-round reserve matching, zero-dust matching/refund depletion,
// and global exact ugnot conservation (Delta = 0 ugnot).
func VerifySolvency() bool {
	assertConservation()
	return true
}

// GetRoundPhase returns the operational phase of round r at block height.
func GetRoundPhase(r *FundingRound, height int64) string {
	if r.Status != RoundStatusActive {
		return r.Status
	}
	if height < r.StartHeight {
		return PhaseUpcoming
	}
	if height <= r.EndHeight {
		return PhaseContributing
	}
	return PhaseReadyToFinalize
}

// GetContribution returns donor's cumulative ugnot contribution to (roundID, projectID).
func GetContribution(roundID uint64, projectID uint64, donorStr string) int64 {
	addr := address(strings.TrimSpace(donorStr))
	if roundID == 0 || projectID == 0 || !addr.IsValid() {
		return 0
	}
	return readInt64(contributions, roundProjectAddrKey(roundID, projectID, addr))
}

// GetSponsorContribution returns sponsor's unclaimed matching pool contribution in roundID.
func GetSponsorContribution(roundID uint64, sponsorStr string) int64 {
	addr := address(strings.TrimSpace(sponsorStr))
	if roundID == 0 || !addr.IsValid() {
		return 0
	}
	return readInt64(sponsorContribs, roundAddrKey(roundID, addr))
}

// GetPendingClaim returns addr's pull-claimable ugnot balance.
func GetPendingClaim(addrStr string) int64 {
	addr := address(strings.TrimSpace(addrStr))
	if !addr.IsValid() {
		return 0
	}
	return readInt64(pendingClaims, addr.String())
}

// GetWithdrawn returns addr's cumulative withdrawn ugnot balance.
func GetWithdrawn(addrStr string) int64 {
	addr := address(strings.TrimSpace(addrStr))
	if !addr.IsValid() {
		return 0
	}
	return readInt64(withdrawnByAddr, addr.String())
}

// GetStats returns aggregate protocol accounting and exact conservation telemetry.
func GetStats() ProtocolStats {
	activeCount := 0
	finalizedCount := 0
	unmatchedCount := 0

	roundsByID.Iterate("", "", func(_ string, val any) bool {
		r := val.(*FundingRound)
		switch r.Status {
		case RoundStatusActive:
			activeCount++
		case RoundStatusFinalized:
			finalizedCount++
		case RoundStatusFinalizedUnmatched:
			unmatchedCount++
		}
		return false
	})

	expectedRealm := safeAddInt64(totalRoundReservesUgnot, totalPendingClaimsUgnot)
	accounted := safeAddInt64(expectedRealm, totalWithdrawnUgnot)
	discrepancy := totalDepositedUgnot - accounted

	return ProtocolStats{
		ChainID:                   runtime.ChainID(),
		BlockHeight:               runtime.ChainHeight(),
		RoundCount:                roundsByID.Size(),
		ActiveRoundCount:          activeCount,
		FinalizedRoundCount:       finalizedCount,
		UnmatchedRoundCount:       unmatchedCount,
		AuditCount:                auditsBySeq.Size(),
		TotalDepositedUgnot:       totalDepositedUgnot,
		TotalRoundReservesUgnot:   totalRoundReservesUgnot,
		TotalPendingClaimsUgnot:   totalPendingClaimsUgnot,
		TotalWithdrawnUgnot:       totalWithdrawnUgnot,
		ExpectedRealmBalanceUgnot: expectedRealm,
		ConservationDiscrepancy:   discrepancy,
		LatestAuditDigest:         latestAuditDigest,
	}
}

// GetStatsJSON returns structured JSON metrics for indexers and the civic workbench.
func GetStatsJSON() string {
	st := GetStats()
	return ufmt.Sprintf(
		`{"chainId":"%s","blockHeight":%d,"roundCount":%d,"activeRoundCount":%d,"finalizedRoundCount":%d,"unmatchedRoundCount":%d,"auditCount":%d,"totalDepositedUgnot":%d,"totalRoundReservesUgnot":%d,"totalPendingClaimsUgnot":%d,"totalWithdrawnUgnot":%d,"expectedRealmBalanceUgnot":%d,"conservationDiscrepancy":%d,"latestAuditDigest":"%s"}`,
		jsonEscape(st.ChainID),
		st.BlockHeight,
		st.RoundCount,
		st.ActiveRoundCount,
		st.FinalizedRoundCount,
		st.UnmatchedRoundCount,
		st.AuditCount,
		st.TotalDepositedUgnot,
		st.TotalRoundReservesUgnot,
		st.TotalPendingClaimsUgnot,
		st.TotalWithdrawnUgnot,
		st.ExpectedRealmBalanceUgnot,
		st.ConservationDiscrepancy,
		st.LatestAuditDigest,
	)
}

// GetRoundJSON returns structured JSON details for a single funding round.
func GetRoundJSON(roundID uint64) string {
	r := mustGetRound(roundID)
	phase := GetRoundPhase(r, runtime.ChainHeight())
	return ufmt.Sprintf(
		`{"id":%d,"title":"%s","creator":"%s","status":"%s","phase":"%s","pairwiseM":%d,"minContributionUgnot":%d,"maxContributionPerWalletUgnot":%d,"startHeight":%d,"endHeight":%d,"projectCount":%d,"contributorCount":%d,"matchingPoolUgnot":%d,"totalDirectUgnot":%d,"totalStandardWeight":%d,"totalPairwiseWeight":%d,"remainingMatchPoolUgnot":%d,"remainingSponsorRefundUgnot":%d}`,
		r.ID,
		jsonEscape(r.Title),
		r.Creator.String(),
		r.Status,
		phase,
		r.PairwiseM,
		r.MinContributionUgnot,
		r.MaxContributionPerWalletUgnot,
		r.StartHeight,
		r.EndHeight,
		r.ProjectCount,
		r.ContributorCount,
		r.MatchingPoolUgnot,
		r.TotalDirectUgnot,
		r.TotalStandardWeight,
		r.TotalPairwiseWeight,
		r.RemainingMatchPoolUgnot,
		r.RemainingSponsorRefundUgnot,
	)
}

// Render serves human-readable civic public-goods audit ledgers for gnoweb.
func Render(path string) string {
	clean := strings.Trim(strings.TrimSpace(path), "/")
	if clean == "" {
		return renderOverview()
	}
	if clean == "audit" {
		return renderAudit()
	}
	if clean == "safety" {
		return renderSafety()
	}
	if strings.HasPrefix(clean, "round/") {
		idStr := strings.TrimPrefix(clean, "round/")
		id, err := strconv.ParseUint(idStr, 10, 64)
		if err != nil || id == 0 || roundsByID.Get(padUint64Key(id)) == nil {
			return "# GrantMatch\n\nRound not found.\n\n[Back to Overview](:)\n"
		}
		return renderRoundDetail(id)
	}
	return "# GrantMatch\n\nUnknown route. Try [Overview](:), [Audit Trail](:audit), or [Anti-Collusion & Safety](:safety).\n"
}

func renderOverview() string {
	st := GetStats()
	var sb strings.Builder
	sb.WriteString("# GrantMatch — Pairwise-Bounded Quadratic Funding Realm\n\n")
	sb.WriteString("On-chain anti-collusion public-goods grant matching on Gno.land (`gno v0.9`) with pure 128-bit integer `ISqrtInt64`, Vitalik/CLR pairwise damping, self-funding guards, and progressive zero-dust CEI settlement.\n\n")
	sb.WriteString(ufmt.Sprintf(
		"**Chain:** `%s` | **Height:** `%d` | **Rounds:** `%d` (`%d` active, `%d` finalized, `%d` unmatched) | **Conservation:** `Delta = %d ugnot`\n\n",
		st.ChainID, st.BlockHeight, st.RoundCount, st.ActiveRoundCount, st.FinalizedRoundCount, st.UnmatchedRoundCount, st.ConservationDiscrepancy,
	))
	sb.WriteString(ufmt.Sprintf(
		"**Deposited:** `%d ugnot` | **Round Reserves:** `%d ugnot` | **Pending Claims:** `%d ugnot` | **Withdrawn:** `%d ugnot`\n\n",
		st.TotalDepositedUgnot, st.TotalRoundReservesUgnot, st.TotalPendingClaimsUgnot, st.TotalWithdrawnUgnot,
	))

	if roundsByID.Size() == 0 {
		sb.WriteString("_No funding rounds registered yet._\n\n")
	} else {
		sb.WriteString("## Funding Rounds\n\n")
		sb.WriteString("| ID | Round Title | Phase | Pairwise M | Projects | Donors | Matching Pool | Direct Donations |\n")
		sb.WriteString("|---:|---|---|---:|---:|---:|---:|---:|\n")
		roundsByID.Iterate("", "", func(_ string, val any) bool {
			r := val.(*FundingRound)
			phase := GetRoundPhase(r, st.BlockHeight)
			sb.WriteString(ufmt.Sprintf(
				"| [#%d](:round/%d) | %s | `%s` | `%d` | `%d` | `%d` | `%d` | `%d` |\n",
				r.ID, r.ID, r.Title, phase, r.PairwiseM, r.ProjectCount, r.ContributorCount, r.MatchingPoolUgnot, r.TotalDirectUgnot,
			))
			return false
		})
		sb.WriteString("\n")
	}

	sb.WriteString("Navigation: [Audit Trail](:audit) | [Anti-Collusion & Safety](:safety)\n")
	return sb.String()
}

func renderRoundDetail(roundID uint64) string {
	r := mustGetRound(roundID)
	curHeight := runtime.ChainHeight()
	phase := GetRoundPhase(r, curHeight)

	projects, stdWeights, pwWeights, totalStd, totalPw := computeRoundWeights(r)

	var sb strings.Builder
	sb.WriteString(ufmt.Sprintf("# Round #%d — %s\n\n", r.ID, r.Title))
	sb.WriteString(ufmt.Sprintf(
		"**Status:** `%s` (`%s`) | **Pairwise M:** `%d ugnot` | **Window:** `%d..%d` (now `%d`)\n\n",
		r.Status, phase, r.PairwiseM, r.StartHeight, r.EndHeight, curHeight,
	))
	sb.WriteString(ufmt.Sprintf(
		"**Matching Pool:** `%d ugnot` | **Direct Donations:** `%d ugnot` | **Projects:** `%d` | **Distinct Donors:** `%d`\n\n",
		r.MatchingPoolUgnot, r.TotalDirectUgnot, r.ProjectCount, r.ContributorCount,
	))
	sb.WriteString(ufmt.Sprintf(
		"**Min/Max Per-Wallet:** `%d..%d ugnot` | **Receipt Digest:** `%s`\n\n",
		r.MinContributionUgnot, r.MaxContributionPerWalletUgnot, shortDigest(r.LatestReceiptDigest),
	))

	if len(projects) == 0 {
		sb.WriteString("_No projects registered in this round yet._\n\n")
	} else {
		sb.WriteString("## Standard QF vs Pairwise-Bounded QF Allocation Sheet\n\n")
		sb.WriteString("| ID | Project | Recipient | Donors | Direct (ugnot) | Std QF Match | Pairwise Match | Delta (Collusion Shift) | Claimed |\n")
		sb.WriteString("|---:|---|---|---:|---:|---:|---:|---:|---|\n")
		var reclaimedPositive int64
		for idx, proj := range projects {
			var stdMatch int64
			if totalStd > 0 && stdWeights[idx] > 0 {
				stdMatch = MulDivInt64(r.MatchingPoolUgnot, stdWeights[idx], totalStd)
			}
			var pwMatch int64
			if proj.Claimed {
				pwMatch = proj.ClaimedMatchUgnot
			} else if totalPw > 0 && pwWeights[idx] > 0 {
				pwMatch = MulDivInt64(r.MatchingPoolUgnot, pwWeights[idx], totalPw)
			}
			delta := pwMatch - stdMatch
			if delta > 0 {
				reclaimedPositive = safeAddInt64(reclaimedPositive, delta)
			}
			deltaStr := strconv.FormatInt(delta, 10)
			if delta > 0 {
				deltaStr = "+" + deltaStr
			}
			claimedStr := "Pending"
			if proj.Claimed {
				claimedStr = "Claimed"
			}
			sb.WriteString(ufmt.Sprintf(
				"| #%d | %s | `%s` | `%d` | `%d` | `%d` | `%d` | `%s` | %s |\n",
				proj.ID, proj.Name, shortAddr(proj.Recipient), proj.ContributorCount, proj.DirectUgnot, stdMatch, pwMatch, deltaStr, claimedStr,
			))
		}
		sb.WriteString(ufmt.Sprintf("\n**Collusion Savings Reclaimed for Grassroots Projects:** `+%d ugnot`\n\n", reclaimedPositive))
	}

	sb.WriteString("Navigation: [Overview](:) | [Audit Trail](:audit) | [Anti-Collusion & Safety](:safety)\n")
	return sb.String()
}

func renderAudit() string {
	var sb strings.Builder
	sb.WriteString("# GrantMatch — SHA-256 Hash-Chained Audit Trail\n\n")
	sb.WriteString(ufmt.Sprintf("**Total Entries:** `%d` | **Latest Digest:** `%s`\n\n", auditsBySeq.Size(), shortDigest(latestAuditDigest)))

	if auditsBySeq.Size() == 0 {
		sb.WriteString("_No audit entries recorded yet._\n\n")
	} else {
		sb.WriteString("| Seq | Block | Action | Round | Project | Actor | Amount (ugnot) | Note | Digest |\n")
		sb.WriteString("|---:|---:|---|---:|---:|---|---:|---|---|\n")
		auditsBySeq.Iterate("", "", func(_ string, val any) bool {
			e := val.(*AuditEntry)
			roundStr := "-"
			if e.RoundID > 0 {
				roundStr = ufmt.Sprintf("#%d", e.RoundID)
			}
			projStr := "-"
			if e.ProjectID > 0 {
				projStr = ufmt.Sprintf("#%d", e.ProjectID)
			}
			sb.WriteString(ufmt.Sprintf(
				"| `%d` | `%d` | `%s` | %s | %s | `%s` | `%d` | %s | `%s` |\n",
				e.Seq, e.Height, e.Action, roundStr, projStr, shortAddr(e.Actor), e.AmountUgnot, e.Note, shortDigest(e.Digest),
			))
			return false
		})
		sb.WriteString("\n")
	}

	sb.WriteString("Navigation: [Overview](:) | [Anti-Collusion & Safety](:safety)\n")
	return sb.String()
}

func renderSafety() string {
	st := GetStats()
	var sb strings.Builder
	sb.WriteString("# GrantMatch — Anti-Collusion & Solvency Guarantees\n\n")
	sb.WriteString("1. **Pure 128-Bit Integer Math (Zero Floats):** Square-root vote weights use exact binary `ISqrtInt64(n)` over `[0, MaxInt64]` and pair damping uses 128-bit `MulDivInt64`, guaranteeing bit-identical consensus across all validators.\n")
	sb.WriteString("2. **Vitalik/CLR Pairwise-Bounded Anti-Collusion:** For any distinct donor pair `(i, j)`, cross-project coordination `C_ij = Sum_q (ISqrt(c_{q,i}) * ISqrt(c_{q,j}))` damps pair weight by `M / (M + C_ij)`. Thus no pair can extract more than `M` matching weight across all projects combined — defeating multi-wallet whale split attacks while rewarding broad grassroots support.\n")
	sb.WriteString("3. **Anti-Sybil & Wash-Funding Guards:** `Contribute` rejects self-funding (`caller == project.Recipient`), enforces a round minimum floor (`>= 1000 ugnot`) and per-wallet project cap, and `RegisterProject` rejects duplicate recipient addresses per round.\n")
	sb.WriteString("4. **Bounded Gas & Progressive Zero-Dust Claims:** Rounds cap `MaxProjectsPerRound = 32` and `MaxContributorsPerRound = 128`. Claiming computes `MulDivInt64(RemainingMatchPoolUgnot, weight, RemainingMatchWeight)`, proving exact `0 ugnot` dust regardless of claim order.\n")
	sb.WriteString("5. **Zero Trapped Funds & Strict CEI Pull-Claims:** If zero pairwise quorum is reached (`TotalPairwiseWeight == 0`), `FinalizeRound` enters `FINALIZED_UNMATCHED` and unlocks 100% matching pool refunds to sponsors via `ClaimSponsorRefund`. `Withdraw` commits state and proves `Delta = 0 ugnot` conservation before `banker.SendCoins`.\n\n")
	sb.WriteString(ufmt.Sprintf("**Live Conservation Proof:** `Delta = %d ugnot` (`ExpectedRealmBalance = %d ugnot`, `AuditEntries = %d`)\n\n", st.ConservationDiscrepancy, st.ExpectedRealmBalanceUgnot, st.AuditCount))
	sb.WriteString("Navigation: [Overview](:) | [Audit Trail](:audit)\n")
	return sb.String()
}

// --- Internal Pairwise QF Computation & Conservation Proof ---

func computeRoundWeights(r *FundingRound) ([]*Project, []int64, []int64, int64, int64) {
	projects := listRoundProjects(r.ID)
	donors := listRoundContributors(r.ID)
	pCount := len(projects)
	dCount := len(donors)

	stdWeights := make([]int64, pCount)
	pwWeights := make([]int64, pCount)
	if pCount == 0 || dCount < 2 {
		return projects, stdWeights, pwWeights, 0, 0
	}

	sqrtMatrix := make([][]int64, pCount)
	for pIdx, proj := range projects {
		row := make([]int64, dCount)
		for dIdx, donor := range donors {
			amt := readInt64(contributions, roundProjectAddrKey(r.ID, proj.ID, donor))
			if amt > 0 {
				row[dIdx] = ISqrtInt64(amt)
			}
		}
		sqrtMatrix[pIdx] = row
	}

	for i := 0; i < dCount; i++ {
		for j := i + 1; j < dCount; j++ {
			var pairCoord int64
			for pIdx := 0; pIdx < pCount; pIdx++ {
				si := sqrtMatrix[pIdx][i]
				sj := sqrtMatrix[pIdx][j]
				if si > 0 && sj > 0 {
					pairCoord = safeAddInt64(pairCoord, safeMulInt64(si, sj))
				}
			}
			if pairCoord == 0 {
				continue
			}
			for pIdx := 0; pIdx < pCount; pIdx++ {
				si := sqrtMatrix[pIdx][i]
				sj := sqrtMatrix[pIdx][j]
				if si > 0 && sj > 0 {
					k := safeMulInt64(si, sj)
					stdWeights[pIdx] = safeAddInt64(stdWeights[pIdx], k)
					damped := PairwiseDampedTerm(k, r.PairwiseM, pairCoord)
					pwWeights[pIdx] = safeAddInt64(pwWeights[pIdx], damped)
				}
			}
		}
	}

	var totalStd int64
	var totalPw int64
	for pIdx := 0; pIdx < pCount; pIdx++ {
		totalStd = safeAddInt64(totalStd, stdWeights[pIdx])
		totalPw = safeAddInt64(totalPw, pwWeights[pIdx])
	}
	return projects, stdWeights, pwWeights, totalStd, totalPw
}

func listRoundProjects(roundID uint64) []*Project {
	prefix := padUint64Key(roundID) + ":"
	prefixEnd := padUint64Key(roundID) + ";"
	var out []*Project
	projectsByKey.Iterate(prefix, prefixEnd, func(_ string, val any) bool {
		out = append(out, val.(*Project))
		return false
	})
	return out
}

func listRoundContributors(roundID uint64) []address {
	prefix := padUint64Key(roundID) + ":"
	prefixEnd := padUint64Key(roundID) + ";"
	var out []address
	roundContributors.Iterate(prefix, prefixEnd, func(key string, _ any) bool {
		addrPart := key[len(prefix):]
		out = append(out, address(addrPart))
		return false
	})
	return out
}

func mustGetRound(roundID uint64) *FundingRound {
	require(roundID > 0, "roundID must be positive")
	val := roundsByID.Get(padUint64Key(roundID))
	require(val != nil, "funding round not found")
	return val.(*FundingRound)
}

func mustGetProject(roundID uint64, projectID uint64) *Project {
	require(roundID > 0 && projectID > 0, "roundID and projectID must be positive")
	val := projectsByKey.Get(roundProjectKey(roundID, projectID))
	require(val != nil, "project not found in round")
	return val.(*Project)
}

func assertConservation() {
	var sumRoundReserves int64
	roundsByID.Iterate("", "", func(_ string, val any) bool {
		r := val.(*FundingRound)
		require(r.MatchingPoolUgnot >= 0 && r.TotalDirectUgnot >= 0, "negative round inflows")
		require(
			r.RemainingDirectPoolUgnot >= 0 && r.RemainingMatchPoolUgnot >= 0 && r.RemainingSponsorRefundUgnot >= 0,
			"negative round reserves",
		)

		var sumProjDirect int64
		var sumProjWeight int64
		projects := listRoundProjects(r.ID)
		for _, proj := range projects {
			require(proj.RemainingDirectUgnot >= 0 && proj.RemainingMatchWeight >= 0, "negative project state")
			sumProjDirect = safeAddInt64(sumProjDirect, proj.RemainingDirectUgnot)
			sumProjWeight = safeAddInt64(sumProjWeight, proj.RemainingMatchWeight)
		}
		require(sumProjDirect == r.RemainingDirectPoolUgnot, "project direct reserve mismatch")
		require(sumProjWeight == r.RemainingMatchWeight, "project remaining weight mismatch")

		unclaimedSponsorShares := sumRoundTree(sponsorContribs, r.ID)
		require(unclaimedSponsorShares == r.RemainingSponsorShares, "sponsor shares sum mismatch")

		var roundHeld int64
		if r.Status == RoundStatusActive {
			require(r.RemainingDirectPoolUgnot == r.TotalDirectUgnot, "active round direct pool mismatch")
			require(r.RemainingMatchPoolUgnot == 0 && r.RemainingMatchWeight == 0, "active round cannot hold finalized match pool")
			require(r.RemainingSponsorRefundUgnot == 0, "active round cannot hold sponsor refund reserve")
			require(r.RemainingSponsorShares == r.MatchingPoolUgnot, "active round sponsor shares mismatch")
			roundHeld = safeAddInt64(r.TotalDirectUgnot, r.MatchingPoolUgnot)
		} else if r.Status == RoundStatusFinalized {
			require(r.RemainingSponsorRefundUgnot == 0, "finalized matched round cannot hold sponsor refund reserve")
			if r.RemainingMatchWeight == 0 {
				require(r.RemainingMatchPoolUgnot == 0, "non-zero matching pool dust after full claim")
			}
			roundHeld = safeAddInt64(r.RemainingDirectPoolUgnot, r.RemainingMatchPoolUgnot)
		} else if r.Status == RoundStatusFinalizedUnmatched {
			require(r.RemainingMatchPoolUgnot == 0 && r.RemainingMatchWeight == 0, "unmatched round cannot hold match pool")
			require(r.RemainingSponsorRefundUgnot == r.RemainingSponsorShares, "unmatched sponsor refund mismatch")
			if r.RemainingSponsorShares == 0 {
				require(r.RemainingSponsorRefundUgnot == 0, "non-zero sponsor refund dust")
			}
			roundHeld = safeAddInt64(r.RemainingDirectPoolUgnot, r.RemainingSponsorRefundUgnot)
		} else {
			panic("unknown round status")
		}

		roundInflow := safeAddInt64(r.TotalDirectUgnot, r.MatchingPoolUgnot)
		roundOutflow := safeAddInt64(r.ClaimedDirectUgnot, safeAddInt64(r.ClaimedMatchUgnot, r.ClaimedSponsorRefundUgnot))
		require(safeAddInt64(roundHeld, roundOutflow) == roundInflow, "per-round conservation violated")
		sumRoundReserves = safeAddInt64(sumRoundReserves, roundHeld)
		return false
	})

	require(sumRoundReserves == totalRoundReservesUgnot, "aggregate round reserves mismatch")

	var sumPending int64
	pendingClaims.Iterate("", "", func(_ string, val any) bool {
		amt := val.(int64)
		require(amt >= 0, "negative pending claim")
		sumPending = safeAddInt64(sumPending, amt)
		return false
	})
	require(sumPending == totalPendingClaimsUgnot, "aggregate pending claims mismatch")

	var sumWithdrawn int64
	withdrawnByAddr.Iterate("", "", func(_ string, val any) bool {
		amt := val.(int64)
		require(amt >= 0, "negative withdrawn balance")
		sumWithdrawn = safeAddInt64(sumWithdrawn, amt)
		return false
	})
	require(sumWithdrawn == totalWithdrawnUgnot, "aggregate withdrawn balance mismatch")

	expectedRealm := safeAddInt64(totalRoundReservesUgnot, totalPendingClaimsUgnot)
	accounted := safeAddInt64(expectedRealm, totalWithdrawnUgnot)
	require(totalDepositedUgnot == accounted, "global ugnot conservation violation")
}

func sumRoundTree(tree *avl.Tree, roundID uint64) int64 {
	prefix := padUint64Key(roundID) + ":"
	prefixEnd := padUint64Key(roundID) + ";"
	var sum int64
	tree.Iterate(prefix, prefixEnd, func(_ string, val any) bool {
		amt := val.(int64)
		require(amt >= 0, "negative ledger balance")
		sum = safeAddInt64(sum, amt)
		return false
	})
	return sum
}

func creditPendingClaim(addr address, amount int64) {
	require(amount > 0, "creditPendingClaim requires positive amount")
	prev := GetPendingClaim(addr.String())
	pendingClaims.Set(addr.String(), safeAddInt64(prev, amount))
	totalPendingClaimsUgnot = safeAddInt64(totalPendingClaimsUgnot, amount)
}

func readInt64(tree *avl.Tree, key string) int64 {
	val := tree.Get(key)
	amt, ok := val.(int64)
	if !ok {
		return 0
	}
	return amt
}

func padUint64Key(id uint64) string {
	s := strconv.FormatUint(id, 10)
	if len(s) >= 20 {
		return s
	}
	return strings.Repeat("0", 20-len(s)) + s
}

func roundAddrKey(roundID uint64, addr address) string {
	return padUint64Key(roundID) + ":" + addr.String()
}

func roundProjectKey(roundID uint64, projectID uint64) string {
	return padUint64Key(roundID) + ":" + padUint64Key(projectID)
}

func roundProjectAddrKey(roundID uint64, projectID uint64, addr address) string {
	return padUint64Key(roundID) + ":" + padUint64Key(projectID) + ":" + addr.String()
}

func parseValidAddress(raw, fieldName string) address {
	trimmed := strings.TrimSpace(raw)
	require(len(trimmed) > 0, fieldName+" address is required")
	addr := address(trimmed)
	require(addr.IsValid(), "invalid "+fieldName+" address")
	return addr
}

func normalizeText(raw string, minLen, maxLen int, fieldName string) string {
	clean := strings.TrimSpace(raw)
	require(len(clean) >= minLen && len(clean) <= maxLen, fieldName+" length out of bounds")
	for i := 0; i < len(clean); i++ {
		ch := clean[i]
		require(ch >= 32 && ch <= 126 && ch != '|', fieldName+" contains invalid characters")
	}
	return clean
}

func computeReceiptDigest(prevDigest, action string, roundID, projectID uint64, height int64, actor address, amount int64, detail string) string {
	payload := ufmt.Sprintf("%s|%s|%d|%d|%d|%s|%d|%s", prevDigest, action, roundID, projectID, height, actor.String(), amount, detail)
	sum := sha256.Sum256([]byte(payload))
	return hex.EncodeToString(sum[:])
}

func appendAudit(action string, roundID, projectID uint64, actor address, amount int64, note string) {
	seq := uint64(nextAuditSeq.Next())
	height := runtime.ChainHeight()
	prev := latestAuditDigest
	digest := computeReceiptDigest(prev, action, roundID, projectID, height, actor, amount, note)
	latestAuditDigest = digest
	auditsBySeq.Set(padUint64Key(seq), &AuditEntry{
		Seq:         seq,
		Height:      height,
		Action:      action,
		RoundID:     roundID,
		ProjectID:   projectID,
		Actor:       actor,
		AmountUgnot: amount,
		Note:        note,
		PrevDigest:  prev,
		Digest:      digest,
	})
}

func shortAddr(a address) string {
	s := a.String()
	if len(s) <= 14 {
		return s
	}
	return s[:8] + "..." + s[len(s)-4:]
}

func shortDigest(d string) string {
	if len(d) <= 16 {
		return d
	}
	return d[:12] + "..." + d[len(d)-4:]
}

func jsonEscape(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	return s
}
