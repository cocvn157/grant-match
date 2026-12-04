import {
  computeShareBps,
  iSqrtInt64,
  MAX_CONTRIBUTORS_PER_ROUND,
  MAX_DURATION_BLOCKS,
  MAX_PAIRWISE_M,
  MAX_PROJECTS_PER_ROUND,
  MAX_WALLET_CONTRIB_UGNOT,
  MIN_CONTRIBUTION_FLOOR_UGNOT,
  MIN_PAIRWISE_M,
  mulDivInt64,
  pairwiseDampedTerm,
  requireCond,
  safeAddInt64,
  safeMulInt64,
  safeSubInt64,
  sha256HexSync,
  shortAddr,
  shortDigest,
} from './math';
import type {
  AuditEntry,
  FundingRound,
  PairCoordinationEdge,
  Project,
  ProjectEvaluation,
  ProtocolStats,
  RoundEvaluation,
  RoundPhase,
  RoundStatus,
} from './types';

export const GENESIS_DIGEST =
  '0000000000000000000000000000000000000000000000000000000000000000';
export const DEFAULT_CHAIN_ID = 'onyx-1';
export const REALM_PKG_PATH =
  'gno.land/r/g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4/grantmatch';

function isValidGnoAddress(addr: string): boolean {
  const s = addr.trim();
  return s.length >= 16 && s.startsWith('g1') && /^[a-z0-9]+$/.test(s);
}

function normalizeText(raw: string, minLen: number, maxLen: number, fieldName: string): string {
  const clean = raw.trim();
  requireCond(clean.length >= minLen && clean.length <= maxLen, `${fieldName} length out of bounds`);
  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i);
    requireCond(code >= 32 && code <= 126 && code !== 124, `${fieldName} contains invalid characters`);
  }
  return clean;
}

function parseValidAddress(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  requireCond(trimmed.length > 0, `${fieldName} address is required`);
  requireCond(isValidGnoAddress(trimmed), `invalid ${fieldName} address`);
  return trimmed;
}

function roundAddrKey(roundId: number, addr: string): string {
  return `${roundId}:${addr}`;
}

function roundProjectKey(roundId: number, projectId: number): string {
  return `${roundId}:${projectId}`;
}

function roundProjectAddrKey(roundId: number, projectId: number, addr: string): string {
  return `${roundId}:${projectId}:${addr}`;
}

export class GrantMatchEngine {
  private chainId: string;
  private blockHeight: bigint;
  private rounds = new Map<number, FundingRound>();
  private projects = new Map<string, Project>();
  private recipientRegistry = new Map<string, number>();
  private roundContributors = new Map<number, Set<string>>();
  private contributions = new Map<string, bigint>();
  private sponsorContribs = new Map<string, bigint>();
  private pendingClaims = new Map<string, bigint>();
  private withdrawnByAddr = new Map<string, bigint>();
  private audits: AuditEntry[] = [];
  private nextRoundId = 0;
  private nextAuditSeq = 0;
  private latestAuditDigest = GENESIS_DIGEST;
  private totalDepositedUgnot = 0n;
  private totalRoundReservesUgnot = 0n;
  private totalPendingClaimsUgnot = 0n;
  private totalWithdrawnUgnot = 0n;

  constructor(initialHeight = 100n, chainId = DEFAULT_CHAIN_ID) {
    this.blockHeight = initialHeight;
    this.chainId = chainId;
  }

  getBlockHeight(): bigint {
    return this.blockHeight;
  }

  advanceBlocks(delta: bigint): bigint {
    requireCond(delta > 0n, 'delta blocks must be positive');
    this.blockHeight = safeAddInt64(this.blockHeight, delta);
    return this.blockHeight;
  }

  setBlockHeight(height: bigint): void {
    requireCond(height >= this.blockHeight, 'block height cannot move backwards');
    this.blockHeight = height;
  }

  createRound(params: {
    caller: string;
    title: string;
    pairwiseM: bigint;
    minContributionUgnot: bigint;
    maxContributionPerWalletUgnot: bigint;
    startHeight: bigint;
    endHeight: bigint;
    attachedUgnot?: bigint;
  }): number {
    const creator = parseValidAddress(params.caller, 'creator');
    const cleanTitle = normalizeText(params.title, 3, 72, 'title');
    requireCond(
      params.pairwiseM >= MIN_PAIRWISE_M && params.pairwiseM <= MAX_PAIRWISE_M,
      'pairwiseM out of valid bounds',
    );
    requireCond(
      params.minContributionUgnot >= MIN_CONTRIBUTION_FLOOR_UGNOT &&
        params.minContributionUgnot <= MAX_WALLET_CONTRIB_UGNOT,
      'minContributionUgnot out of valid bounds',
    );
    requireCond(
      params.maxContributionPerWalletUgnot >= params.minContributionUgnot &&
        params.maxContributionPerWalletUgnot <= MAX_WALLET_CONTRIB_UGNOT,
      'maxContributionPerWalletUgnot must be >= minContributionUgnot and <= cap',
    );
    requireCond(params.startHeight >= this.blockHeight, 'startHeight cannot be in the past');
    requireCond(
      params.startHeight < params.endHeight,
      'endHeight must be strictly greater than startHeight',
    );
    requireCond(
      safeSubInt64(params.endHeight, this.blockHeight) <= MAX_DURATION_BLOCKS,
      'round horizon exceeds maximum duration',
    );

    const sent = params.attachedUgnot ?? 0n;
    requireCond(sent >= 0n, 'invalid sent ugnot amount');

    const roundId = ++this.nextRoundId;
    const r: FundingRound = {
      id: roundId,
      title: cleanTitle,
      creator,
      pairwiseM: params.pairwiseM,
      minContributionUgnot: params.minContributionUgnot,
      maxContributionPerWalletUgnot: params.maxContributionPerWalletUgnot,
      createdHeight: this.blockHeight,
      startHeight: params.startHeight,
      endHeight: params.endHeight,
      finalizedHeight: 0n,
      status: 'ACTIVE',
      projectCount: 0,
      contributorCount: 0,
      matchingPoolUgnot: sent,
      totalDirectUgnot: 0n,
      remainingDirectPoolUgnot: 0n,
      remainingMatchPoolUgnot: 0n,
      remainingMatchWeight: 0n,
      remainingSponsorRefundUgnot: 0n,
      remainingSponsorShares: sent,
      totalStandardWeight: 0n,
      totalPairwiseWeight: 0n,
      claimedDirectUgnot: 0n,
      claimedMatchUgnot: 0n,
      claimedSponsorRefundUgnot: 0n,
      latestReceiptDigest: GENESIS_DIGEST,
    };

    if (sent > 0n) {
      this.sponsorContribs.set(roundAddrKey(roundId, creator), sent);
      this.totalDepositedUgnot = safeAddInt64(this.totalDepositedUgnot, sent);
      this.totalRoundReservesUgnot = safeAddInt64(this.totalRoundReservesUgnot, sent);
    }

    r.latestReceiptDigest = this.computeReceiptDigest(
      r.latestReceiptDigest,
      'ROUND_CREATED',
      roundId,
      0,
      this.blockHeight,
      creator,
      sent,
      `M=${params.pairwiseM} min=${params.minContributionUgnot} max=${params.maxContributionPerWalletUgnot} start=${params.startHeight} end=${params.endHeight}`,
    );

    this.rounds.set(roundId, r);
    this.roundContributors.set(roundId, new Set<string>());
    this.assertConservation();
    this.appendAudit(
      'ROUND_CREATED',
      roundId,
      0,
      creator,
      sent,
      `title=${cleanTitle} M=${params.pairwiseM} window=${params.startHeight}..${params.endHeight} initial_match=${sent}`,
    );
    return roundId;
  }

  fundMatchingPool(params: { caller: string; roundId: number; amountUgnot: bigint }): bigint {
    const sponsor = parseValidAddress(params.caller, 'sponsor');
    requireCond(params.amountUgnot > 0n, 'FundMatchingPool requires positive ugnot');
    const r = this.mustGetRound(params.roundId);
    requireCond(r.status === 'ACTIVE', 'round is no longer active');

    const prev = this.getSponsorContribution(params.roundId, sponsor);
    this.sponsorContribs.set(roundAddrKey(params.roundId, sponsor), safeAddInt64(prev, params.amountUgnot));
    r.matchingPoolUgnot = safeAddInt64(r.matchingPoolUgnot, params.amountUgnot);
    r.remainingSponsorShares = safeAddInt64(r.remainingSponsorShares, params.amountUgnot);
    this.totalDepositedUgnot = safeAddInt64(this.totalDepositedUgnot, params.amountUgnot);
    this.totalRoundReservesUgnot = safeAddInt64(this.totalRoundReservesUgnot, params.amountUgnot);

    r.latestReceiptDigest = this.computeReceiptDigest(
      r.latestReceiptDigest,
      'MATCHING_POOL_FUNDED',
      r.id,
      0,
      this.blockHeight,
      sponsor,
      params.amountUgnot,
      `matching_pool=${r.matchingPoolUgnot}`,
    );

    this.assertConservation();
    this.appendAudit(
      'MATCHING_POOL_FUNDED',
      r.id,
      0,
      sponsor,
      params.amountUgnot,
      `added=${params.amountUgnot} matching_pool=${r.matchingPoolUgnot}`,
    );
    return r.matchingPoolUgnot;
  }

  registerProject(params: {
    caller: string;
    roundId: number;
    name: string;
    recipient: string;
  }): number {
    const caller = parseValidAddress(params.caller, 'caller');
    const r = this.mustGetRound(params.roundId);
    requireCond(r.status === 'ACTIVE', 'round is no longer active');
    requireCond(this.blockHeight <= r.endHeight, 'project registration closed after endHeight');
    requireCond(r.projectCount < MAX_PROJECTS_PER_ROUND, 'round reached maximum project capacity');

    const cleanName = normalizeText(params.name, 2, 64, 'project name');
    const recipient = parseValidAddress(params.recipient, 'recipient');
    const recKey = roundAddrKey(params.roundId, recipient);
    requireCond(!this.recipientRegistry.has(recKey), 'recipient already registered in this round');

    r.projectCount += 1;
    const projectId = r.projectCount;
    const proj: Project = {
      id: projectId,
      roundId: params.roundId,
      name: cleanName,
      recipient,
      registeredHeight: this.blockHeight,
      contributorCount: 0,
      directUgnot: 0n,
      remainingDirectUgnot: 0n,
      standardWeight: 0n,
      pairwiseWeight: 0n,
      remainingMatchWeight: 0n,
      estimatedStandardMatchUgnot: 0n,
      claimedDirectUgnot: 0n,
      claimedMatchUgnot: 0n,
      claimed: false,
    };

    this.projects.set(roundProjectKey(params.roundId, projectId), proj);
    this.recipientRegistry.set(recKey, projectId);

    r.latestReceiptDigest = this.computeReceiptDigest(
      r.latestReceiptDigest,
      'PROJECT_REGISTERED',
      r.id,
      projectId,
      this.blockHeight,
      caller,
      0n,
      `name=${cleanName} recipient=${recipient}`,
    );

    this.assertConservation();
    this.appendAudit(
      'PROJECT_REGISTERED',
      r.id,
      projectId,
      caller,
      0n,
      `name=${cleanName} recipient=${shortAddr(recipient)}`,
    );
    return projectId;
  }

  contribute(params: {
    caller: string;
    roundId: number;
    projectId: number;
    amountUgnot: bigint;
  }): bigint {
    const donor = parseValidAddress(params.caller, 'donor');
    requireCond(params.amountUgnot > 0n, 'Contribute requires positive ugnot');
    const r = this.mustGetRound(params.roundId);
    requireCond(r.status === 'ACTIVE', 'round is no longer active');
    requireCond(this.blockHeight >= r.startHeight, 'round contribution window has not started yet');
    requireCond(this.blockHeight <= r.endHeight, 'round contribution window has closed');

    const proj = this.mustGetProject(params.roundId, params.projectId);
    requireCond(
      donor !== proj.recipient,
      'self-funding rejected: recipient cannot contribute to own project',
    );
    requireCond(params.amountUgnot >= r.minContributionUgnot, 'contribution below round minimum');

    const existing = this.getContribution(params.roundId, params.projectId, donor);
    const newWalletTotal = safeAddInt64(existing, params.amountUgnot);
    requireCond(
      newWalletTotal <= r.maxContributionPerWalletUgnot,
      'contribution exceeds per-wallet project cap',
    );

    const donorSet = this.roundContributors.get(params.roundId)!;
    if (!donorSet.has(donor)) {
      requireCond(
        r.contributorCount < MAX_CONTRIBUTORS_PER_ROUND,
        'round reached maximum distinct contributor capacity',
      );
      donorSet.add(donor);
      r.contributorCount += 1;
    }

    if (existing === 0n) {
      proj.contributorCount += 1;
    }
    this.contributions.set(
      roundProjectAddrKey(params.roundId, params.projectId, donor),
      newWalletTotal,
    );

    proj.directUgnot = safeAddInt64(proj.directUgnot, params.amountUgnot);
    proj.remainingDirectUgnot = safeAddInt64(proj.remainingDirectUgnot, params.amountUgnot);
    r.totalDirectUgnot = safeAddInt64(r.totalDirectUgnot, params.amountUgnot);
    r.remainingDirectPoolUgnot = safeAddInt64(r.remainingDirectPoolUgnot, params.amountUgnot);
    this.totalDepositedUgnot = safeAddInt64(this.totalDepositedUgnot, params.amountUgnot);
    this.totalRoundReservesUgnot = safeAddInt64(this.totalRoundReservesUgnot, params.amountUgnot);

    r.latestReceiptDigest = this.computeReceiptDigest(
      r.latestReceiptDigest,
      'CONTRIBUTION_RECORDED',
      r.id,
      params.projectId,
      this.blockHeight,
      donor,
      params.amountUgnot,
      `wallet_total=${newWalletTotal} proj_direct=${proj.directUgnot}`,
    );

    this.assertConservation();
    this.appendAudit(
      'CONTRIBUTION_RECORDED',
      r.id,
      params.projectId,
      donor,
      params.amountUgnot,
      `project=#${params.projectId} wallet_total=${newWalletTotal} proj_direct=${proj.directUgnot}`,
    );
    return newWalletTotal;
  }

  finalizeRound(params: { caller: string; roundId: number }): RoundStatus {
    const caller = parseValidAddress(params.caller, 'caller');
    const r = this.mustGetRound(params.roundId);
    requireCond(r.status === 'ACTIVE', 'round already finalized');
    requireCond(this.blockHeight > r.endHeight, 'cannot finalize round before endHeight has passed');

    const evalResult = this.computeRoundEvaluation(params.roundId, r.pairwiseM);
    r.totalStandardWeight = evalResult.totalStandardWeight;
    r.totalPairwiseWeight = evalResult.totalPairwiseWeight;
    r.finalizedHeight = this.blockHeight;

    for (const item of evalResult.projects) {
      const proj = this.mustGetProject(params.roundId, item.project.id);
      proj.standardWeight = item.standardWeight;
      proj.pairwiseWeight = item.pairwiseWeight;
      proj.estimatedStandardMatchUgnot = item.standardMatchUgnot;
    }

    if (evalResult.totalPairwiseWeight > 0n) {
      r.status = 'FINALIZED';
      r.remainingMatchPoolUgnot = r.matchingPoolUgnot;
      r.remainingMatchWeight = evalResult.totalPairwiseWeight;
      r.remainingSponsorRefundUgnot = 0n;
      for (const item of evalResult.projects) {
        const proj = this.mustGetProject(params.roundId, item.project.id);
        proj.remainingMatchWeight = item.pairwiseWeight;
      }
    } else {
      r.status = 'FINALIZED_UNMATCHED';
      r.remainingMatchPoolUgnot = 0n;
      r.remainingMatchWeight = 0n;
      r.remainingSponsorRefundUgnot = r.matchingPoolUgnot;
      for (const item of evalResult.projects) {
        const proj = this.mustGetProject(params.roundId, item.project.id);
        proj.remainingMatchWeight = 0n;
      }
    }

    r.latestReceiptDigest = this.computeReceiptDigest(
      r.latestReceiptDigest,
      'ROUND_FINALIZED',
      r.id,
      0,
      this.blockHeight,
      caller,
      r.matchingPoolUgnot,
      `status=${r.status} total_std=${r.totalStandardWeight} total_pw=${r.totalPairwiseWeight}`,
    );

    this.assertConservation();
    this.appendAudit(
      'ROUND_FINALIZED',
      r.id,
      0,
      caller,
      r.matchingPoolUgnot,
      `status=${r.status} total_std=${r.totalStandardWeight} total_pw=${r.totalPairwiseWeight} projects=${r.projectCount} donors=${r.contributorCount}`,
    );
    return r.status;
  }

  claimProjectGrant(params: { caller: string; roundId: number; projectId: number }): bigint {
    const caller = parseValidAddress(params.caller, 'caller');
    const r = this.mustGetRound(params.roundId);
    requireCond(
      r.status === 'FINALIZED' || r.status === 'FINALIZED_UNMATCHED',
      'round has not been finalized yet',
    );
    const proj = this.mustGetProject(params.roundId, params.projectId);
    requireCond(caller === proj.recipient, 'only the registered project recipient can claim');
    requireCond(!proj.claimed, 'project grant already claimed');

    const directPayout = proj.remainingDirectUgnot;
    let matchPayout = 0n;
    if (r.status === 'FINALIZED' && proj.remainingMatchWeight > 0n) {
      requireCond(
        r.remainingMatchWeight >= proj.remainingMatchWeight,
        'matching weight accounting mismatch',
      );
      matchPayout = mulDivInt64(
        r.remainingMatchPoolUgnot,
        proj.remainingMatchWeight,
        r.remainingMatchWeight,
      );
      requireCond(r.remainingMatchPoolUgnot >= matchPayout, 'matching pool reserve deficit');
      r.remainingMatchPoolUgnot = safeSubInt64(r.remainingMatchPoolUgnot, matchPayout);
      r.remainingMatchWeight = safeSubInt64(r.remainingMatchWeight, proj.remainingMatchWeight);
      r.claimedMatchUgnot = safeAddInt64(r.claimedMatchUgnot, matchPayout);
    }

    const totalPayout = safeAddInt64(directPayout, matchPayout);
    requireCond(totalPayout > 0n, 'no direct donations or matching grant to claim');

    proj.remainingDirectUgnot = 0n;
    proj.remainingMatchWeight = 0n;
    proj.claimedDirectUgnot = directPayout;
    proj.claimedMatchUgnot = matchPayout;
    proj.claimed = true;

    r.remainingDirectPoolUgnot = safeSubInt64(r.remainingDirectPoolUgnot, directPayout);
    r.claimedDirectUgnot = safeAddInt64(r.claimedDirectUgnot, directPayout);
    this.totalRoundReservesUgnot = safeSubInt64(this.totalRoundReservesUgnot, totalPayout);
    this.creditPendingClaim(caller, totalPayout);

    r.latestReceiptDigest = this.computeReceiptDigest(
      r.latestReceiptDigest,
      'PROJECT_GRANT_CLAIMED',
      r.id,
      params.projectId,
      this.blockHeight,
      caller,
      totalPayout,
      `direct=${directPayout} match=${matchPayout} rem_match_pool=${r.remainingMatchPoolUgnot}`,
    );

    this.assertConservation();
    this.appendAudit(
      'PROJECT_GRANT_CLAIMED',
      r.id,
      params.projectId,
      caller,
      totalPayout,
      `direct=${directPayout} match=${matchPayout} rem_match=${r.remainingMatchPoolUgnot} rem_weight=${r.remainingMatchWeight}`,
    );
    return totalPayout;
  }

  claimSponsorRefund(params: { caller: string; roundId: number }): bigint {
    const sponsor = parseValidAddress(params.caller, 'sponsor');
    const r = this.mustGetRound(params.roundId);
    requireCond(
      r.status === 'FINALIZED_UNMATCHED',
      'sponsor refunds are only available in FINALIZED_UNMATCHED rounds',
    );
    const share = this.getSponsorContribution(params.roundId, sponsor);
    requireCond(share > 0n, 'no unclaimed sponsor contribution for caller');
    requireCond(r.remainingSponsorShares >= share, 'sponsor share accounting mismatch');

    const refund = mulDivInt64(r.remainingSponsorRefundUgnot, share, r.remainingSponsorShares);
    requireCond(
      refund > 0n && r.remainingSponsorRefundUgnot >= refund,
      'sponsor refund reserve deficit',
    );

    this.sponsorContribs.set(roundAddrKey(params.roundId, sponsor), 0n);
    r.remainingSponsorRefundUgnot = safeSubInt64(r.remainingSponsorRefundUgnot, refund);
    r.remainingSponsorShares = safeSubInt64(r.remainingSponsorShares, share);
    r.claimedSponsorRefundUgnot = safeAddInt64(r.claimedSponsorRefundUgnot, refund);
    this.totalRoundReservesUgnot = safeSubInt64(this.totalRoundReservesUgnot, refund);
    this.creditPendingClaim(sponsor, refund);

    r.latestReceiptDigest = this.computeReceiptDigest(
      r.latestReceiptDigest,
      'SPONSOR_REFUND_CLAIMED',
      r.id,
      0,
      this.blockHeight,
      sponsor,
      refund,
      `rem_refund=${r.remainingSponsorRefundUgnot} rem_shares=${r.remainingSponsorShares}`,
    );

    this.assertConservation();
    this.appendAudit(
      'SPONSOR_REFUND_CLAIMED',
      r.id,
      0,
      sponsor,
      refund,
      `refund=${refund} rem_refund=${r.remainingSponsorRefundUgnot}`,
    );
    return refund;
  }

  withdraw(callerRaw: string): bigint {
    const caller = parseValidAddress(callerRaw, 'caller');
    const amount = this.getPendingClaim(caller);
    requireCond(amount > 0n, 'no pending ugnot claim to withdraw');

    // CEI: mutate state and prove conservation before external transfer.
    this.pendingClaims.set(caller, 0n);
    this.totalPendingClaimsUgnot = safeSubInt64(this.totalPendingClaimsUgnot, amount);
    this.totalWithdrawnUgnot = safeAddInt64(this.totalWithdrawnUgnot, amount);
    const newWithdrawn = safeAddInt64(this.getWithdrawn(caller), amount);
    this.withdrawnByAddr.set(caller, newWithdrawn);

    this.assertConservation();
    this.appendAudit(
      'CLAIM_WITHDRAWN',
      0,
      0,
      caller,
      amount,
      `cumulative_withdrawn=${newWithdrawn}`,
    );
    return amount;
  }

  verifySolvency(): boolean {
    this.assertConservation();
    return true;
  }

  getRound(roundId: number): FundingRound {
    return { ...this.mustGetRound(roundId) };
  }

  listRounds(): FundingRound[] {
    return Array.from(this.rounds.values())
      .sort((a, b) => a.id - b.id)
      .map((r) => ({ ...r }));
  }

  listRoundProjects(roundId: number): Project[] {
    const r = this.mustGetRound(roundId);
    const out: Project[] = [];
    for (let pid = 1; pid <= r.projectCount; pid++) {
      const p = this.projects.get(roundProjectKey(roundId, pid));
      if (p) {
        out.push({ ...p });
      }
    }
    return out;
  }

  listRoundContributors(roundId: number): string[] {
    this.mustGetRound(roundId);
    const set = this.roundContributors.get(roundId);
    if (!set) return [];
    return Array.from(set).sort();
  }

  listRoundSponsors(roundId: number): Array<{ sponsor: string; contributionUgnot: bigint }> {
    this.mustGetRound(roundId);
    const prefix = `${roundId}:`;
    const out: Array<{ sponsor: string; contributionUgnot: bigint }> = [];
    for (const [key, amt] of this.sponsorContribs.entries()) {
      if (key.startsWith(prefix)) {
        out.push({ sponsor: key.slice(prefix.length), contributionUgnot: amt });
      }
    }
    return out.sort((a, b) => a.sponsor.localeCompare(b.sponsor));
  }

  getContribution(roundId: number, projectId: number, donor: string): bigint {
    return this.contributions.get(roundProjectAddrKey(roundId, projectId, donor)) ?? 0n;
  }

  getSponsorContribution(roundId: number, sponsor: string): bigint {
    return this.sponsorContribs.get(roundAddrKey(roundId, sponsor)) ?? 0n;
  }

  getPendingClaim(addr: string): bigint {
    return this.pendingClaims.get(addr) ?? 0n;
  }

  getWithdrawn(addr: string): bigint {
    return this.withdrawnByAddr.get(addr) ?? 0n;
  }

  listPendingAndWithdrawnAddresses(): string[] {
    const addrs = new Set<string>();
    for (const [k, v] of this.pendingClaims.entries()) {
      if (v > 0n) addrs.add(k);
    }
    for (const [k, v] of this.withdrawnByAddr.entries()) {
      if (v > 0n) addrs.add(k);
    }
    return Array.from(addrs).sort();
  }

  getAudits(): AuditEntry[] {
    return this.audits.map((e) => ({ ...e }));
  }

  getRoundPhase(roundId: number): RoundPhase {
    const r = this.mustGetRound(roundId);
    if (r.status !== 'ACTIVE') {
      return r.status;
    }
    if (this.blockHeight < r.startHeight) {
      return 'UPCOMING';
    }
    if (this.blockHeight <= r.endHeight) {
      return 'CONTRIBUTING';
    }
    return 'READY_TO_FINALIZE';
  }

  getStats(): ProtocolStats {
    let activeRoundCount = 0;
    let finalizedRoundCount = 0;
    let unmatchedRoundCount = 0;
    for (const r of this.rounds.values()) {
      if (r.status === 'ACTIVE') activeRoundCount += 1;
      else if (r.status === 'FINALIZED') finalizedRoundCount += 1;
      else if (r.status === 'FINALIZED_UNMATCHED') unmatchedRoundCount += 1;
    }

    const expectedRealmBalanceUgnot = safeAddInt64(
      this.totalRoundReservesUgnot,
      this.totalPendingClaimsUgnot,
    );
    const accounted = safeAddInt64(expectedRealmBalanceUgnot, this.totalWithdrawnUgnot);
    const conservationDiscrepancy = this.totalDepositedUgnot - accounted;

    return {
      chainId: this.chainId,
      blockHeight: this.blockHeight,
      roundCount: this.rounds.size,
      activeRoundCount,
      finalizedRoundCount,
      unmatchedRoundCount,
      auditCount: this.audits.length,
      totalDepositedUgnot: this.totalDepositedUgnot,
      totalRoundReservesUgnot: this.totalRoundReservesUgnot,
      totalPendingClaimsUgnot: this.totalPendingClaimsUgnot,
      totalWithdrawnUgnot: this.totalWithdrawnUgnot,
      expectedRealmBalanceUgnot,
      conservationDiscrepancy,
      latestAuditDigest: this.latestAuditDigest,
    };
  }

  /**
   * Deterministic Pairwise-Bounded QF vs Standard QF evaluation, matching computeRoundWeights
   * in realm/grantmatch.gno bit-for-bit. Accepts an optional overridePairwiseM for counterfactual
   * sensitivity analysis in the Civic Workbench.
   */
  computeRoundEvaluation(roundId: number, overridePairwiseM?: bigint): RoundEvaluation {
    const r = this.mustGetRound(roundId);
    const pairwiseM = overridePairwiseM ?? r.pairwiseM;
    requireCond(
      pairwiseM >= MIN_PAIRWISE_M && pairwiseM <= MAX_PAIRWISE_M,
      'pairwiseM out of valid bounds',
    );

    const projects = this.listRoundProjects(roundId);
    const donors = this.listRoundContributors(roundId);
    const pCount = projects.length;
    const dCount = donors.length;

    const stdWeights = new Array<bigint>(pCount).fill(0n);
    const pwWeights = new Array<bigint>(pCount).fill(0n);
    const pairs: PairCoordinationEdge[] = [];

    if (pCount > 0 && dCount >= 2) {
      const sqrtMatrix: bigint[][] = projects.map((proj) =>
        donors.map((donor) => {
          const amt = this.getContribution(roundId, proj.id, donor);
          return amt > 0n ? iSqrtInt64(amt) : 0n;
        }),
      );

      for (let i = 0; i < dCount; i++) {
        for (let j = i + 1; j < dCount; j++) {
          let pairCoord = 0n;
          let sharedProjects = 0;
          for (let pIdx = 0; pIdx < pCount; pIdx++) {
            const si = sqrtMatrix[pIdx][i];
            const sj = sqrtMatrix[pIdx][j];
            if (si > 0n && sj > 0n) {
              pairCoord = safeAddInt64(pairCoord, safeMulInt64(si, sj));
              sharedProjects += 1;
            }
          }
          if (pairCoord === 0n) continue;

          let pairTotalDamped = 0n;
          for (let pIdx = 0; pIdx < pCount; pIdx++) {
            const si = sqrtMatrix[pIdx][i];
            const sj = sqrtMatrix[pIdx][j];
            if (si > 0n && sj > 0n) {
              const k = safeMulInt64(si, sj);
              stdWeights[pIdx] = safeAddInt64(stdWeights[pIdx], k);
              const damped = pairwiseDampedTerm(k, pairwiseM, pairCoord);
              pwWeights[pIdx] = safeAddInt64(pwWeights[pIdx], damped);
              pairTotalDamped = safeAddInt64(pairTotalDamped, damped);
            }
          }

          pairs.push({
            donorA: donors[i],
            donorB: donors[j],
            sharedProjects,
            coordinationScore: pairCoord,
            dampingFactorBps: computeShareBps(pairwiseM, safeAddInt64(pairwiseM, pairCoord)),
            totalDampedWeight: pairTotalDamped,
            exceedsPairwiseM: pairTotalDamped >= pairwiseM,
          });
        }
      }
    }

    let totalStandardWeight = 0n;
    let totalPairwiseWeight = 0n;
    for (let pIdx = 0; pIdx < pCount; pIdx++) {
      totalStandardWeight = safeAddInt64(totalStandardWeight, stdWeights[pIdx]);
      totalPairwiseWeight = safeAddInt64(totalPairwiseWeight, pwWeights[pIdx]);
    }

    // Progressive zero-dust simulation so displayed pairwiseMatch sums identically to matchingPoolUgnot
    // (or uses actual claimedMatchUgnot when claimed with matching round pairwiseM).
    const isExactRoundM = pairwiseM === r.pairwiseM;
    let remMatchPool = r.matchingPoolUgnot;
    let remMatchWeight = totalPairwiseWeight;

    let collusionSavingsReclaimedUgnot = 0n;
    const projectEvals: ProjectEvaluation[] = projects.map((proj, idx) => {
      const standardMatchUgnot =
        totalStandardWeight > 0n && stdWeights[idx] > 0n
          ? mulDivInt64(r.matchingPoolUgnot, stdWeights[idx], totalStandardWeight)
          : 0n;

      let pairwiseMatchUgnot = 0n;
      if (isExactRoundM && proj.claimed) {
        pairwiseMatchUgnot = proj.claimedMatchUgnot;
      } else if (remMatchWeight > 0n && pwWeights[idx] > 0n) {
        pairwiseMatchUgnot = mulDivInt64(remMatchPool, pwWeights[idx], remMatchWeight);
        remMatchPool = safeSubInt64(remMatchPool, pairwiseMatchUgnot);
        remMatchWeight = safeSubInt64(remMatchWeight, pwWeights[idx]);
      }

      const collusionDeltaUgnot = pairwiseMatchUgnot - standardMatchUgnot;
      if (collusionDeltaUgnot > 0n) {
        collusionSavingsReclaimedUgnot = safeAddInt64(
          collusionSavingsReclaimedUgnot,
          collusionDeltaUgnot,
        );
      }

      return {
        project: proj,
        standardWeight: stdWeights[idx],
        pairwiseWeight: pwWeights[idx],
        standardMatchUgnot,
        pairwiseMatchUgnot,
        standardShareBps: computeShareBps(standardMatchUgnot, r.matchingPoolUgnot),
        pairwiseShareBps: computeShareBps(pairwiseMatchUgnot, r.matchingPoolUgnot),
        collusionDeltaUgnot,
        totalPayoutUgnot: safeAddInt64(proj.directUgnot, pairwiseMatchUgnot),
        avgDampingRatioBps:
          stdWeights[idx] > 0n ? computeShareBps(pwWeights[idx], stdWeights[idx]) : 0n,
      };
    });

    pairs.sort((a, b) => {
      if (b.coordinationScore !== a.coordinationScore) {
        return b.coordinationScore > a.coordinationScore ? 1 : -1;
      }
      return a.donorA.localeCompare(b.donorA) || a.donorB.localeCompare(b.donorB);
    });

    return {
      roundId,
      pairwiseM,
      matchingPoolUgnot: r.matchingPoolUgnot,
      totalDirectUgnot: r.totalDirectUgnot,
      totalStandardWeight,
      totalPairwiseWeight,
      collusionSavingsReclaimedUgnot,
      reclaimedShareBps: computeShareBps(collusionSavingsReclaimedUgnot, r.matchingPoolUgnot),
      projects: projectEvals,
      topCoordinatedPairs: pairs.slice(0, 12),
    };
  }

  render(path: string): string {
    const clean = path.trim().replace(/^\/+|\/+$/g, '');
    if (clean === '') return this.renderOverview();
    if (clean === 'audit') return this.renderAudit();
    if (clean === 'safety') return this.renderSafety();
    if (clean.startsWith('round/')) {
      const idNum = Number(clean.slice('round/'.length));
      if (!Number.isInteger(idNum) || idNum <= 0 || !this.rounds.has(idNum)) {
        return '# GrantMatch\n\nRound not found.\n\n[Back to Overview](:)\n';
      }
      return this.renderRoundDetail(idNum);
    }
    return '# GrantMatch\n\nUnknown route. Try [Overview](:), [Audit Trail](:audit), or [Anti-Collusion & Safety](:safety).\n';
  }

  private renderOverview(): string {
    const st = this.getStats();
    const lines: string[] = [
      '# GrantMatch — Pairwise-Bounded Quadratic Funding Realm',
      '',
      'On-chain anti-collusion public-goods grant matching on Gno.land (`gno v0.9`) with pure 128-bit integer `ISqrtInt64`, Vitalik/CLR pairwise damping, self-funding guards, and progressive zero-dust CEI settlement.',
      '',
      `**Chain:** \`${st.chainId}\` | **Height:** \`${st.blockHeight}\` | **Rounds:** \`${st.roundCount}\` (\`${st.activeRoundCount}\` active, \`${st.finalizedRoundCount}\` finalized, \`${st.unmatchedRoundCount}\` unmatched) | **Conservation:** \`Delta = ${st.conservationDiscrepancy} ugnot\``,
      '',
      `**Deposited:** \`${st.totalDepositedUgnot} ugnot\` | **Round Reserves:** \`${st.totalRoundReservesUgnot} ugnot\` | **Pending Claims:** \`${st.totalPendingClaimsUgnot} ugnot\` | **Withdrawn:** \`${st.totalWithdrawnUgnot} ugnot\``,
      '',
    ];

    const allRounds = this.listRounds();
    if (allRounds.length === 0) {
      lines.push('_No funding rounds registered yet._', '');
    } else {
      lines.push(
        '## Funding Rounds',
        '',
        '| ID | Round Title | Phase | Pairwise M | Projects | Donors | Matching Pool | Direct Donations |',
        '|---:|---|---|---:|---:|---:|---:|---:|',
      );
      for (const r of allRounds) {
        const phase = this.getRoundPhase(r.id);
        lines.push(
          `| [#${r.id}](:round/${r.id}) | ${r.title} | \`${phase}\` | \`${r.pairwiseM}\` | \`${r.projectCount}\` | \`${r.contributorCount}\` | \`${r.matchingPoolUgnot}\` | \`${r.totalDirectUgnot}\` |`,
        );
      }
      lines.push('');
    }
    lines.push('Navigation: [Audit Trail](:audit) | [Anti-Collusion & Safety](:safety)');
    return lines.join('\n');
  }

  private renderRoundDetail(roundId: number): string {
    const r = this.mustGetRound(roundId);
    const phase = this.getRoundPhase(roundId);
    const ev = this.computeRoundEvaluation(roundId);
    const lines: string[] = [
      `# Round #${r.id} — ${r.title}`,
      '',
      `**Status:** \`${r.status}\` (\`${phase}\`) | **Pairwise M:** \`${r.pairwiseM} ugnot\` | **Window:** \`${r.startHeight}..${r.endHeight}\` (now \`${this.blockHeight}\`)`,
      '',
      `**Matching Pool:** \`${r.matchingPoolUgnot} ugnot\` | **Direct Donations:** \`${r.totalDirectUgnot} ugnot\` | **Projects:** \`${r.projectCount}\` | **Distinct Donors:** \`${r.contributorCount}\``,
      '',
      `**Min/Max Per-Wallet:** \`${r.minContributionUgnot}..${r.maxContributionPerWalletUgnot} ugnot\` | **Receipt Digest:** \`${shortDigest(r.latestReceiptDigest)}\``,
      '',
    ];
    if (ev.projects.length === 0) {
      lines.push('_No projects registered in this round yet._', '');
    } else {
      lines.push(
        '## Standard QF vs Pairwise-Bounded QF Allocation Sheet',
        '',
        '| ID | Project | Recipient | Donors | Direct (ugnot) | Std QF Match | Pairwise Match | Delta (Collusion Shift) | Claimed |',
        '|---:|---|---|---:|---:|---:|---:|---:|---|',
      );
      for (const item of ev.projects) {
        const deltaStr =
          item.collusionDeltaUgnot > 0n
            ? `+${item.collusionDeltaUgnot}`
            : item.collusionDeltaUgnot.toString();
        lines.push(
          `| #${item.project.id} | ${item.project.name} | \`${shortAddr(item.project.recipient)}\` | \`${item.project.contributorCount}\` | \`${item.project.directUgnot}\` | \`${item.standardMatchUgnot}\` | \`${item.pairwiseMatchUgnot}\` | \`${deltaStr}\` | ${item.project.claimed ? 'Claimed' : 'Pending'} |`,
        );
      }
      lines.push(
        '',
        `**Collusion Savings Reclaimed for Grassroots Projects:** \`+${ev.collusionSavingsReclaimedUgnot} ugnot\``,
        '',
      );
    }
    lines.push('Navigation: [Overview](:) | [Audit Trail](:audit) | [Anti-Collusion & Safety](:safety)');
    return lines.join('\n');
  }

  private renderAudit(): string {
    const lines: string[] = [
      '# GrantMatch — SHA-256 Hash-Chained Audit Trail',
      '',
      `**Total Entries:** \`${this.audits.length}\` | **Latest Digest:** \`${shortDigest(this.latestAuditDigest)}\``,
      '',
    ];
    if (this.audits.length === 0) {
      lines.push('_No audit entries recorded yet._', '');
    } else {
      lines.push(
        '| Seq | Block | Action | Round | Project | Actor | Amount (ugnot) | Note | Digest |',
        '|---:|---:|---|---:|---:|---|---:|---|---|',
      );
      for (const e of this.audits) {
        lines.push(
          `| \`${e.seq}\` | \`${e.height}\` | \`${e.action}\` | ${e.roundId > 0 ? `#${e.roundId}` : '-'} | ${e.projectId > 0 ? `#${e.projectId}` : '-'} | \`${shortAddr(e.actor)}\` | \`${e.amountUgnot}\` | ${e.note} | \`${shortDigest(e.digest)}\` |`,
        );
      }
      lines.push('');
    }
    lines.push('Navigation: [Overview](:) | [Anti-Collusion & Safety](:safety)');
    return lines.join('\n');
  }

  private renderSafety(): string {
    const st = this.getStats();
    return [
      '# GrantMatch — Anti-Collusion & Solvency Guarantees',
      '',
      '1. **Pure 128-Bit Integer Math (Zero Floats):** Exact binary `ISqrtInt64(n)` and 128-bit `MulDivInt64` match `realm/math.gno` bit-for-bit.',
      '2. **Vitalik/CLR Pairwise-Bounded Anti-Collusion:** Cross-project coordination `C_ij = Sum_q (ISqrt(c_{q,i}) * ISqrt(c_{q,j}))` damps every pair by `M / (M + C_ij)`, strictly bounding every donor pair below `M`.',
      '3. **Anti-Sybil & Wash-Funding Guards:** Self-funding (`caller == project.Recipient`) is rejected on-chain alongside minimum floor, per-wallet cap, and duplicate-recipient guards.',
      '4. **Progressive Zero-Dust Claims:** Claiming distributes `MulDivInt64(RemainingMatchPool, weight, RemainingWeight)`, guaranteeing exact `0 ugnot` dust regardless of claim order.',
      '5. **Zero Trapped Funds & Strict CEI Pull-Claims:** Zero-quorum rounds unlock 100% sponsor refunds (`FINALIZED_UNMATCHED`), and `Withdraw` verifies `Delta = 0 ugnot` prior to `banker.SendCoins`.',
      '',
      `**Live Conservation Proof:** \`Delta = ${st.conservationDiscrepancy} ugnot\` (\`ExpectedRealmBalance = ${st.expectedRealmBalanceUgnot} ugnot\`, \`AuditEntries = ${st.auditCount}\`)`,
      '',
      'Navigation: [Overview](:) | [Audit Trail](:audit)',
    ].join('\n');
  }

  private mustGetRound(roundId: number): FundingRound {
    requireCond(roundId > 0, 'roundID must be positive');
    const r = this.rounds.get(roundId);
    requireCond(r !== undefined, 'funding round not found');
    return r!;
  }

  private mustGetProject(roundId: number, projectId: number): Project {
    requireCond(roundId > 0 && projectId > 0, 'roundID and projectID must be positive');
    const p = this.projects.get(roundProjectKey(roundId, projectId));
    requireCond(p !== undefined, 'project not found in round');
    return p!;
  }

  private creditPendingClaim(addr: string, amount: bigint): void {
    requireCond(amount > 0n, 'creditPendingClaim requires positive amount');
    const prev = this.getPendingClaim(addr);
    this.pendingClaims.set(addr, safeAddInt64(prev, amount));
    this.totalPendingClaimsUgnot = safeAddInt64(this.totalPendingClaimsUgnot, amount);
  }

  private assertConservation(): void {
    let sumRoundReserves = 0n;
    for (const r of this.rounds.values()) {
      requireCond(
        r.matchingPoolUgnot >= 0n && r.totalDirectUgnot >= 0n,
        'negative round inflows',
      );
      requireCond(
        r.remainingDirectPoolUgnot >= 0n &&
          r.remainingMatchPoolUgnot >= 0n &&
          r.remainingSponsorRefundUgnot >= 0n,
        'negative round reserves',
      );

      let sumProjDirect = 0n;
      let sumProjWeight = 0n;
      for (let pid = 1; pid <= r.projectCount; pid++) {
        const proj = this.projects.get(roundProjectKey(r.id, pid))!;
        requireCond(
          proj.remainingDirectUgnot >= 0n && proj.remainingMatchWeight >= 0n,
          'negative project state',
        );
        sumProjDirect = safeAddInt64(sumProjDirect, proj.remainingDirectUgnot);
        sumProjWeight = safeAddInt64(sumProjWeight, proj.remainingMatchWeight);
      }
      requireCond(sumProjDirect === r.remainingDirectPoolUgnot, 'project direct reserve mismatch');
      requireCond(sumProjWeight === r.remainingMatchWeight, 'project remaining weight mismatch');

      let unclaimedSponsors = 0n;
      const prefix = `${r.id}:`;
      for (const [k, v] of this.sponsorContribs.entries()) {
        if (k.startsWith(prefix)) {
          requireCond(v >= 0n, 'negative sponsor share');
          unclaimedSponsors = safeAddInt64(unclaimedSponsors, v);
        }
      }
      requireCond(unclaimedSponsors === r.remainingSponsorShares, 'sponsor shares sum mismatch');

      let roundHeld = 0n;
      if (r.status === 'ACTIVE') {
        requireCond(r.remainingDirectPoolUgnot === r.totalDirectUgnot, 'active round direct pool mismatch');
        requireCond(
          r.remainingMatchPoolUgnot === 0n && r.remainingMatchWeight === 0n,
          'active round cannot hold finalized match pool',
        );
        requireCond(r.remainingSponsorRefundUgnot === 0n, 'active round cannot hold sponsor refund reserve');
        requireCond(r.remainingSponsorShares === r.matchingPoolUgnot, 'active round sponsor shares mismatch');
        roundHeld = safeAddInt64(r.totalDirectUgnot, r.matchingPoolUgnot);
      } else if (r.status === 'FINALIZED') {
        requireCond(
          r.remainingSponsorRefundUgnot === 0n,
          'finalized matched round cannot hold sponsor refund reserve',
        );
        if (r.remainingMatchWeight === 0n) {
          requireCond(
            r.remainingMatchPoolUgnot === 0n,
            'non-zero matching pool dust after full claim',
          );
        }
        roundHeld = safeAddInt64(r.remainingDirectPoolUgnot, r.remainingMatchPoolUgnot);
      } else {
        requireCond(
          r.remainingMatchPoolUgnot === 0n && r.remainingMatchWeight === 0n,
          'unmatched round cannot hold match pool',
        );
        requireCond(
          r.remainingSponsorRefundUgnot === r.remainingSponsorShares,
          'unmatched sponsor refund mismatch',
        );
        if (r.remainingSponsorShares === 0n) {
          requireCond(r.remainingSponsorRefundUgnot === 0n, 'non-zero sponsor refund dust');
        }
        roundHeld = safeAddInt64(r.remainingDirectPoolUgnot, r.remainingSponsorRefundUgnot);
      }

      const roundInflow = safeAddInt64(r.totalDirectUgnot, r.matchingPoolUgnot);
      const roundOutflow = safeAddInt64(
        r.claimedDirectUgnot,
        safeAddInt64(r.claimedMatchUgnot, r.claimedSponsorRefundUgnot),
      );
      requireCond(safeAddInt64(roundHeld, roundOutflow) === roundInflow, 'per-round conservation violated');
      sumRoundReserves = safeAddInt64(sumRoundReserves, roundHeld);
    }

    requireCond(sumRoundReserves === this.totalRoundReservesUgnot, 'aggregate round reserves mismatch');

    let sumPending = 0n;
    for (const v of this.pendingClaims.values()) {
      requireCond(v >= 0n, 'negative pending claim');
      sumPending = safeAddInt64(sumPending, v);
    }
    requireCond(sumPending === this.totalPendingClaimsUgnot, 'aggregate pending claims mismatch');

    let sumWithdrawn = 0n;
    for (const v of this.withdrawnByAddr.values()) {
      requireCond(v >= 0n, 'negative withdrawn balance');
      sumWithdrawn = safeAddInt64(sumWithdrawn, v);
    }
    requireCond(sumWithdrawn === this.totalWithdrawnUgnot, 'aggregate withdrawn balance mismatch');

    const expectedRealm = safeAddInt64(this.totalRoundReservesUgnot, this.totalPendingClaimsUgnot);
    const accounted = safeAddInt64(expectedRealm, this.totalWithdrawnUgnot);
    requireCond(this.totalDepositedUgnot === accounted, 'global ugnot conservation violation');
  }

  private computeReceiptDigest(
    prevDigest: string,
    action: string,
    roundId: number,
    projectId: number,
    height: bigint,
    actor: string,
    amount: bigint,
    detail: string,
  ): string {
    const payload = `${prevDigest}|${action}|${roundId}|${projectId}|${height}|${actor}|${amount}|${detail}`;
    return sha256HexSync(payload);
  }

  private appendAudit(
    action: string,
    roundId: number,
    projectId: number,
    actor: string,
    amountUgnot: bigint,
    note: string,
  ): void {
    const seq = ++this.nextAuditSeq;
    const prevDigest = this.latestAuditDigest;
    const digest = this.computeReceiptDigest(
      prevDigest,
      action,
      roundId,
      projectId,
      this.blockHeight,
      actor,
      amountUgnot,
      note,
    );
    this.latestAuditDigest = digest;
    this.audits.push({
      seq,
      height: this.blockHeight,
      action,
      roundId,
      projectId,
      actor,
      amountUgnot,
      note,
      prevDigest,
      digest,
    });
  }
}
