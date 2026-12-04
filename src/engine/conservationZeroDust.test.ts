import { describe, expect, it } from 'vitest';
import { GENESIS_DIGEST, GrantMatchEngine } from './grantMatchEngine';
import { sha256HexSync } from './math';
import { ACTORS, makeGrassrootsDonor } from './presets';

const PRIME_MATCH_POOL = 1_000_003n;

function buildPrimeThreeProjectRound() {
  const engine = new GrantMatchEngine(100n);
  const rid = engine.createRound({
    caller: ACTORS.sponsorPrimary,
    title: 'Prime Dust Proof Round',
    pairwiseM: 100_003n,
    minContributionUgnot: 1_000n,
    maxContributionPerWalletUgnot: 10_000_000n,
    startHeight: 100n,
    endHeight: 110n,
    attachedUgnot: PRIME_MATCH_POOL,
  });
  const p1 = engine.registerProject({
    caller: ACTORS.sponsorPrimary,
    roundId: rid,
    name: 'Prime Alpha',
    recipient: ACTORS.projDocs,
  });
  const p2 = engine.registerProject({
    caller: ACTORS.sponsorPrimary,
    roundId: rid,
    name: 'Prime Beta',
    recipient: ACTORS.projExplorer,
  });
  const p3 = engine.registerProject({
    caller: ACTORS.sponsorPrimary,
    roundId: rid,
    name: 'Prime Gamma',
    recipient: ACTORS.projHardware,
  });

  const donors = [1, 2, 3, 4, 5, 6].map((i) => makeGrassrootsDonor(i));
  for (const [idx, amt] of [
    [0, 100_003n],
    [1, 100_019n],
    [2, 100_043n],
  ] as const) {
    engine.contribute({ caller: donors[idx], roundId: rid, projectId: p1, amountUgnot: amt });
  }
  for (const [idx, amt] of [
    [2, 100_049n],
    [3, 100_057n],
  ] as const) {
    engine.contribute({ caller: donors[idx], roundId: rid, projectId: p2, amountUgnot: amt });
  }
  for (const [idx, amt] of [
    [3, 100_069n],
    [4, 100_103n],
    [5, 100_109n],
  ] as const) {
    engine.contribute({ caller: donors[idx], roundId: rid, projectId: p3, amountUgnot: amt });
  }

  engine.advanceBlocks(11n);
  engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid });
  return { engine, rid, recs: [ACTORS.projDocs, ACTORS.projExplorer, ACTORS.projHardware] };
}

describe('Zero-dust progressive settlement, conservation, audit chain, and Render()', () => {
  const permutations: Array<[number, number, number]> = [
    [1, 2, 3],
    [1, 3, 2],
    [2, 1, 3],
    [2, 3, 1],
    [3, 1, 2],
    [3, 2, 1],
  ];

  for (const perm of permutations) {
    it(`leaves exact 0 ugnot matching dust for claim order [${perm.join(',')}]`, () => {
      const { engine, rid, recs } = buildPrimeThreeProjectRound();
      const projects = engine.listRoundProjects(rid);
      let sumMatch = 0n;
      let sumDirect = 0n;

      for (const pid of perm) {
        const direct = projects[pid - 1].directUgnot;
        const tot = engine.claimProjectGrant({
          caller: recs[pid - 1],
          roundId: rid,
          projectId: pid,
        });
        sumDirect += direct;
        sumMatch += tot - direct;
      }

      expect(sumMatch).toBe(PRIME_MATCH_POOL);
      const r = engine.getRound(rid);
      expect(r.remainingMatchPoolUgnot).toBe(0n);
      expect(r.remainingMatchWeight).toBe(0n);
      expect(r.remainingDirectPoolUgnot).toBe(0n);

      let sumWithdrawn = 0n;
      for (const rec of recs) {
        sumWithdrawn += engine.withdraw(rec);
      }
      expect(sumWithdrawn).toBe(sumDirect + PRIME_MATCH_POOL);
      expect(engine.verifySolvency()).toBe(true);
      const st = engine.getStats();
      expect(st.expectedRealmBalanceUgnot).toBe(0n);
      expect(st.conservationDiscrepancy).toBe(0n);
    });
  }

  it('returns 100% zero-dust refunds to 3 prime sponsors in FINALIZED_UNMATCHED', () => {
    const engine = new GrantMatchEngine(100n);
    const s3 = 'g1sp0ns0r3000000000000000000000000000003';
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Prime Unmatched Sponsor Refund',
      pairwiseM: 100_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 5_000_000n,
      startHeight: 100n,
      endHeight: 110n,
      attachedUgnot: 100_003n,
    });
    engine.fundMatchingPool({
      caller: ACTORS.sponsorSecondary,
      roundId: rid,
      amountUgnot: 200_009n,
    });
    engine.fundMatchingPool({
      caller: s3,
      roundId: rid,
      amountUgnot: 300_007n,
    });
    const p1 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Solo Backed Grant',
      recipient: ACTORS.projDocs,
    });
    engine.contribute({
      caller: makeGrassrootsDonor(1),
      roundId: rid,
      projectId: p1,
      amountUgnot: 500_000n,
    });

    engine.advanceBlocks(11n);
    expect(engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid })).toBe(
      'FINALIZED_UNMATCHED',
    );

    expect(
      engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: rid, projectId: p1 }),
    ).toBe(500_000n);
    expect(engine.claimSponsorRefund({ caller: ACTORS.sponsorPrimary, roundId: rid })).toBe(
      100_003n,
    );
    expect(engine.claimSponsorRefund({ caller: ACTORS.sponsorSecondary, roundId: rid })).toBe(
      200_009n,
    );
    expect(engine.claimSponsorRefund({ caller: s3, roundId: rid })).toBe(300_007n);

    for (const addr of [ACTORS.projDocs, ACTORS.sponsorPrimary, ACTORS.sponsorSecondary, s3]) {
      engine.withdraw(addr);
    }
    const st = engine.getStats();
    expect(st.expectedRealmBalanceUgnot).toBe(0n);
    expect(st.conservationDiscrepancy).toBe(0n);
    expect(st.totalWithdrawnUgnot).toBe(1_100_019n);
  });

  it('settles direct-only round cleanly when matchingPoolUgnot is 0', () => {
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Direct Only Round',
      pairwiseM: 100_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 5_000_000n,
      startHeight: 100n,
      endHeight: 105n,
      attachedUgnot: 0n,
    });
    const p1 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Community Tool',
      recipient: ACTORS.projDocs,
    });
    engine.contribute({
      caller: makeGrassrootsDonor(1),
      roundId: rid,
      projectId: p1,
      amountUgnot: 100_000n,
    });
    engine.contribute({
      caller: makeGrassrootsDonor(2),
      roundId: rid,
      projectId: p1,
      amountUgnot: 150_000n,
    });
    engine.advanceBlocks(6n);
    expect(engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid })).toBe('FINALIZED');
    expect(
      engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: rid, projectId: p1 }),
    ).toBe(250_000n);
    expect(engine.withdraw(ACTORS.projDocs)).toBe(250_000n);
    expect(engine.getStats().expectedRealmBalanceUgnot).toBe(0n);
  });

  it('isolates multiple concurrent rounds and maintains global Delta = 0 ugnot', () => {
    const engine = new GrantMatchEngine(100n);
    const r1 = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Round One',
      pairwiseM: 100_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 10_000_000n,
      startHeight: 100n,
      endHeight: 110n,
      attachedUgnot: 1_000_000n,
    });
    const r2 = engine.createRound({
      caller: ACTORS.sponsorSecondary,
      title: 'Round Two',
      pairwiseM: 500_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 10_000_000n,
      startHeight: 100n,
      endHeight: 120n,
      attachedUgnot: 4_000_000n,
    });
    const p1 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: r1,
      name: 'Alpha',
      recipient: ACTORS.projDocs,
    });
    const p2 = engine.registerProject({
      caller: ACTORS.sponsorSecondary,
      roundId: r2,
      name: 'Beta',
      recipient: ACTORS.projDocs,
    });
    for (const d of [makeGrassrootsDonor(1), makeGrassrootsDonor(2)]) {
      engine.contribute({ caller: d, roundId: r1, projectId: p1, amountUgnot: 100_000n });
      engine.contribute({ caller: d, roundId: r2, projectId: p2, amountUgnot: 250_000n });
    }
    engine.advanceBlocks(11n);
    engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: r1 });
    expect(
      engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: r1, projectId: p1 }),
    ).toBe(1_200_000n);
    const st = engine.getStats();
    expect(st.activeRoundCount).toBe(1);
    expect(st.finalizedRoundCount).toBe(1);
    expect(st.totalPendingClaimsUgnot).toBe(1_200_000n);
    expect(st.totalRoundReservesUgnot).toBe(4_500_000n);
    expect(st.conservationDiscrepancy).toBe(0n);
  });

  it('maintains unbroken SHA-256 hash-chained audit trail across full lifecycle', () => {
    const { engine, rid, recs } = buildPrimeThreeProjectRound();
    engine.claimProjectGrant({ caller: recs[0], roundId: rid, projectId: 1 });
    engine.withdraw(recs[0]);

    const audits = engine.getAudits();
    expect(audits.length).toBeGreaterThanOrEqual(14);
    let prev = GENESIS_DIGEST;
    for (const e of audits) {
      expect(e.prevDigest).toBe(prev);
      const recomputed = sha256HexSync(
        `${e.prevDigest}|${e.action}|${e.roundId}|${e.projectId}|${e.height}|${e.actor}|${e.amountUgnot}|${e.note}`,
      );
      expect(e.digest).toBe(recomputed);
      prev = e.digest;
    }
    expect(engine.getStats().latestAuditDigest).toBe(prev);
  });

  it('renders gnoweb Markdown for overview, round/<id>, audit, safety, and unknown routes', () => {
    const { engine, rid } = buildPrimeThreeProjectRound();
    expect(engine.render('')).toContain('GrantMatch — Pairwise-Bounded Quadratic Funding Realm');
    expect(engine.render(`round/${rid}`)).toContain('Standard QF vs Pairwise-Bounded QF');
    expect(engine.render('audit')).toContain('ROUND_FINALIZED');
    expect(engine.render('safety')).toContain('Delta = 0 ugnot');
    expect(engine.render('round/999')).toContain('Round not found');
    expect(engine.render('unknown/path')).toContain('Unknown route');
  });

  it('accumulates withdrawn totals across multiple claims for the same recipient', () => {
    const engine = new GrantMatchEngine(100n);
    for (let k = 0; k < 2; k++) {
      const h = engine.getBlockHeight();
      const rid = engine.createRound({
        caller: ACTORS.sponsorPrimary,
        title: `Sequential Round ${k + 1}`,
        pairwiseM: 100_000n,
        minContributionUgnot: 10_000n,
        maxContributionPerWalletUgnot: 5_000_000n,
        startHeight: h,
        endHeight: h + 5n,
        attachedUgnot: 1_000_000n,
      });
      const p1 = engine.registerProject({
        caller: ACTORS.sponsorPrimary,
        roundId: rid,
        name: 'Ongoing Good',
        recipient: ACTORS.projDocs,
      });
      engine.contribute({
        caller: makeGrassrootsDonor(1),
        roundId: rid,
        projectId: p1,
        amountUgnot: 100_000n,
      });
      engine.contribute({
        caller: makeGrassrootsDonor(2),
        roundId: rid,
        projectId: p1,
        amountUgnot: 100_000n,
      });
      engine.advanceBlocks(6n);
      engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid });
      engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: rid, projectId: p1 });
      engine.withdraw(ACTORS.projDocs);
    }
    expect(engine.getWithdrawn(ACTORS.projDocs)).toBe(2_400_000n);
    expect(engine.getStats().conservationDiscrepancy).toBe(0n);
  });
});
