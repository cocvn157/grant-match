export type RoundStatus = 'ACTIVE' | 'FINALIZED' | 'FINALIZED_UNMATCHED';

export type RoundPhase =
  | 'UPCOMING'
  | 'CONTRIBUTING'
  | 'READY_TO_FINALIZE'
  | 'FINALIZED'
  | 'FINALIZED_UNMATCHED';

export interface FundingRound {
  id: number;
  title: string;
  creator: string;
  pairwiseM: bigint;
  minContributionUgnot: bigint;
  maxContributionPerWalletUgnot: bigint;
  createdHeight: bigint;
  startHeight: bigint;
  endHeight: bigint;
  finalizedHeight: bigint;
  status: RoundStatus;
  projectCount: number;
  contributorCount: number;
  matchingPoolUgnot: bigint;
  totalDirectUgnot: bigint;
  remainingDirectPoolUgnot: bigint;
  remainingMatchPoolUgnot: bigint;
  remainingMatchWeight: bigint;
  remainingSponsorRefundUgnot: bigint;
  remainingSponsorShares: bigint;
  totalStandardWeight: bigint;
  totalPairwiseWeight: bigint;
  claimedDirectUgnot: bigint;
  claimedMatchUgnot: bigint;
  claimedSponsorRefundUgnot: bigint;
  latestReceiptDigest: string;
}

export interface Project {
  id: number;
  roundId: number;
  name: string;
  recipient: string;
  registeredHeight: bigint;
  contributorCount: number;
  directUgnot: bigint;
  remainingDirectUgnot: bigint;
  standardWeight: bigint;
  pairwiseWeight: bigint;
  remainingMatchWeight: bigint;
  estimatedStandardMatchUgnot: bigint;
  claimedDirectUgnot: bigint;
  claimedMatchUgnot: bigint;
  claimed: boolean;
}

export interface ProjectEvaluation {
  project: Project;
  standardWeight: bigint;
  pairwiseWeight: bigint;
  standardMatchUgnot: bigint;
  pairwiseMatchUgnot: bigint;
  standardShareBps: bigint;
  pairwiseShareBps: bigint;
  collusionDeltaUgnot: bigint;
  totalPayoutUgnot: bigint;
  avgDampingRatioBps: bigint;
}

export interface PairCoordinationEdge {
  donorA: string;
  donorB: string;
  sharedProjects: number;
  coordinationScore: bigint;
  dampingFactorBps: bigint;
  totalDampedWeight: bigint;
  exceedsPairwiseM: boolean;
}

export interface RoundEvaluation {
  roundId: number;
  pairwiseM: bigint;
  matchingPoolUgnot: bigint;
  totalDirectUgnot: bigint;
  totalStandardWeight: bigint;
  totalPairwiseWeight: bigint;
  collusionSavingsReclaimedUgnot: bigint;
  reclaimedShareBps: bigint;
  projects: ProjectEvaluation[];
  topCoordinatedPairs: PairCoordinationEdge[];
}

export interface AuditEntry {
  seq: number;
  height: bigint;
  action: string;
  roundId: number;
  projectId: number;
  actor: string;
  amountUgnot: bigint;
  note: string;
  prevDigest: string;
  digest: string;
}

export interface ProtocolStats {
  chainId: string;
  blockHeight: bigint;
  roundCount: number;
  activeRoundCount: number;
  finalizedRoundCount: number;
  unmatchedRoundCount: number;
  auditCount: number;
  totalDepositedUgnot: bigint;
  totalRoundReservesUgnot: bigint;
  totalPendingClaimsUgnot: bigint;
  totalWithdrawnUgnot: bigint;
  expectedRealmBalanceUgnot: bigint;
  conservationDiscrepancy: bigint;
  latestAuditDigest: string;
}

export interface PendingBalanceRow {
  address: string;
  label: string;
  pendingUgnot: bigint;
  withdrawnUgnot: bigint;
  sponsorRefundableUgnot: bigint;
}

export type ScenarioPresetId =
  | 'sybil-split-defeated'
  | 'grassroots-vs-whale'
  | 'strict-pairwise-damping'
  | 'zero-quorum-refund';

export interface ScenarioPresetMeta {
  id: ScenarioPresetId;
  title: string;
  subtitle: string;
  summary: string;
  defaultPairwiseM: bigint;
}
