import { describe, expect, it } from 'vitest';
import { GrantMatchEngine } from './grantMatchEngine';
import {
  ACTORS,
  createScenario,
  makeGrassrootsDonor,
  makeSybilWallet,
} from './presets';

describe('Pairwise-Bounded QF anti-collusion guarantees', () => {
  it('awards 0 matching pool to a solo 100 GNOT whale and 100% to grassroots donors', () => {
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Grassroots vs Solo Whale',
      pairwiseM: 250_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 200_000_000n,
      startHeight: 100n,
      endHeight: 120n,
      attachedUgnot: 10_000_000n,
    });
    const p1 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Gno Stdlib Docs',
      recipient: ACTORS.projDocs,
    });
    const p2 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Solo Whale Repo',
      recipient: ACTORS.projSybil,
    });

    for (let i = 1; i <= 8; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId: rid,
        projectId: p1,
        amountUgnot: 250_000n,
      });
    }
    engine.contribute({
      caller: ACTORS.soloWhale,
      roundId: rid,
      projectId: p2,
      amountUgnot: 100_000_000n,
    });

    engine.advanceBlocks(21n);
    expect(engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid })).toBe('FINALIZED');

    const ev = engine.computeRoundEvaluation(rid);
    expect(ev.projects[0].pairwiseWeight).toBe(3_500_000n);
    expect(ev.projects[0].pairwiseMatchUgnot).toBe(10_000_000n);
    expect(ev.projects[1].pairwiseWeight).toBe(0n);
    expect(ev.projects[1].standardWeight).toBe(0n);
    expect(ev.projects[1].pairwiseMatchUgnot).toBe(0n);
  });

  it('defeats 4-wallet whale split attack with exact integer parity to realm/grantmatch_test.gno', () => {
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Anti-Collusion Stress Round',
      pairwiseM: 250_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 50_000_000n,
      startHeight: 100n,
      endHeight: 115n,
      attachedUgnot: 100_000_000n,
    });
    const pGrass = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Grassroots Indexer',
      recipient: ACTORS.projDocs,
    });
    const pSybil = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Colluding Whale Cluster',
      recipient: ACTORS.projSybil,
    });

    for (let i = 1; i <= 10; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId: rid,
        projectId: pGrass,
        amountUgnot: 250_000n,
      });
    }
    for (let s = 1; s <= 4; s++) {
      engine.contribute({
        caller: makeSybilWallet(s),
        roundId: rid,
        projectId: pSybil,
        amountUgnot: 25_000_000n,
      });
    }

    const ev = engine.computeRoundEvaluation(rid);
    // Exact parity with TestFourWalletCollusionSplitAttackDefeated in realm/grantmatch_test.gno
    expect(ev.projects[0].standardWeight).toBe(11_250_000n);
    expect(ev.projects[1].standardWeight).toBe(150_000_000n);
    expect(ev.projects[0].pairwiseWeight).toBe(5_625_000n);
    expect(ev.projects[1].pairwiseWeight).toBe(1_485_144n);

    // Standard QF gave Sybil >93%; Pairwise QF reclaims >72% of matching pool for grassroots
    expect(ev.projects[1].standardShareBps).toBeGreaterThan(9_300n);
    expect(ev.projects[0].pairwiseShareBps).toBeGreaterThan(7_900n);
    expect(ev.projects[1].pairwiseShareBps).toBeLessThan(2_100n);
    expect(ev.collusionSavingsReclaimedUgnot).toBeGreaterThan(72_000_000n);
  });

  it('enforces Vitalik pairwise ceiling Sum_p damped(i,j) < M across 2 decoy projects', () => {
    const pairwiseM = 250_000n;
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Cross-Project Collusion Ceiling',
      pairwiseM,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 100_000_000n,
      startHeight: 100n,
      endHeight: 110n,
      attachedUgnot: 10_000_000n,
    });
    const p1 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Decoy A',
      recipient: ACTORS.projSybil,
    });
    const p2 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Decoy B',
      recipient: ACTORS.projDecoy,
    });

    for (const pid of [p1, p2]) {
      for (const s of [1, 2]) {
        engine.contribute({
          caller: makeSybilWallet(s),
          roundId: rid,
          projectId: pid,
          amountUgnot: 25_000_000n,
        });
      }
    }

    const ev = engine.computeRoundEvaluation(rid);
    expect(ev.totalStandardWeight).toBe(50_000_000n);
    expect(ev.totalPairwiseWeight).toBeLessThan(pairwiseM);
    expect(ev.totalPairwiseWeight).toBeGreaterThan(0n);
    expect(ev.topCoordinatedPairs[0].sharedProjects).toBe(2);
    expect(ev.topCoordinatedPairs[0].exceedsPairwiseM).toBe(false);
  });

  it('enforces Vitalik pairwise ceiling across 5 simultaneous decoy projects', () => {
    const pairwiseM = 100_000n;
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Five Decoy Projects Ceiling',
      pairwiseM,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 50_000_000n,
      startHeight: 100n,
      endHeight: 110n,
      attachedUgnot: 10_000_000n,
    });
    const recips = [
      ACTORS.projDocs,
      ACTORS.projExplorer,
      ACTORS.projHardware,
      ACTORS.projSybil,
      ACTORS.projDecoy,
    ];
    for (let idx = 0; idx < recips.length; idx++) {
      const pid = engine.registerProject({
        caller: ACTORS.sponsorPrimary,
        roundId: rid,
        name: `Decoy Grant ${idx + 1}`,
        recipient: recips[idx],
      });
      engine.contribute({
        caller: makeSybilWallet(1),
        roundId: rid,
        projectId: pid,
        amountUgnot: 16_000_000n,
      });
      engine.contribute({
        caller: makeSybilWallet(2),
        roundId: rid,
        projectId: pid,
        amountUgnot: 16_000_000n,
      });
    }
    const ev = engine.computeRoundEvaluation(rid);
    expect(ev.totalPairwiseWeight).toBeLessThan(pairwiseM);
    expect(ev.topCoordinatedPairs[0].sharedProjects).toBe(5);
  });

  it('tighter pairwiseM increases collusion savings reclaimed monotonically', () => {
    const { engine, roundId } = createScenario('sybil-split-defeated');
    const evTight = engine.computeRoundEvaluation(roundId, 100_000n);
    const evDefault = engine.computeRoundEvaluation(roundId, 250_000n);
    const evLoose = engine.computeRoundEvaluation(roundId, 1_000_000n);
    const evVeryLoose = engine.computeRoundEvaluation(roundId, 5_000_000n);

    expect(evTight.collusionSavingsReclaimedUgnot).toBeGreaterThan(
      evDefault.collusionSavingsReclaimedUgnot,
    );
    expect(evDefault.collusionSavingsReclaimedUgnot).toBeGreaterThan(
      evLoose.collusionSavingsReclaimedUgnot,
    );
    expect(evLoose.collusionSavingsReclaimedUgnot).toBeGreaterThan(
      evVeryLoose.collusionSavingsReclaimedUgnot,
    );
  });

  it('keeps underlying round pairwiseM immutable during counterfactual preview', () => {
    const { engine, roundId } = createScenario('sybil-split-defeated');
    const beforeM = engine.getRound(roundId).pairwiseM;
    const preview = engine.computeRoundEvaluation(roundId, 1_000_000n);
    expect(preview.pairwiseM).toBe(1_000_000n);
    expect(engine.getRound(roundId).pairwiseM).toBe(beforeM);
  });

  it('reclaims >70 GNOT in default sybil-split-defeated preset', () => {
    const { engine, roundId } = createScenario('sybil-split-defeated');
    const ev = engine.computeRoundEvaluation(roundId);
    expect(ev.collusionSavingsReclaimedUgnot).toBeGreaterThan(70_000_000n);
    expect(ev.reclaimedShareBps).toBeGreaterThan(7_000n);
    const sybilRow = ev.projects.find((p) => p.project.recipient === ACTORS.projSybil)!;
    expect(sybilRow.collusionDeltaUgnot).toBeLessThan(-70_000_000n);
  });

  it('reduces colluder damping factor below 2% in strict-pairwise-damping preset', () => {
    const { engine, roundId } = createScenario('strict-pairwise-damping');
    const ev = engine.computeRoundEvaluation(roundId);
    expect(ev.topCoordinatedPairs.length).toBeGreaterThan(0);
    const highestCoordPair = ev.topCoordinatedPairs[0];
    expect(highestCoordPair.sharedProjects).toBe(2);
    expect(highestCoordPair.dampingFactorBps).toBeLessThan(200n); // < 2.00%
    expect(highestCoordPair.totalDampedWeight).toBeLessThan(ev.pairwiseM);
  });

  it('rewards broad grassroots donors even when they co-fund two honest grants', () => {
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Honest Overlap Round',
      pairwiseM: 500_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 50_000_000n,
      startHeight: 100n,
      endHeight: 110n,
      attachedUgnot: 10_000_000n,
    });
    const p1 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Docs',
      recipient: ACTORS.projDocs,
    });
    const p2 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Explorer',
      recipient: ACTORS.projExplorer,
    });
    // 6 honest donors give 0.25 GNOT to both
    for (let i = 1; i <= 6; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId: rid,
        projectId: p1,
        amountUgnot: 250_000n,
      });
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId: rid,
        projectId: p2,
        amountUgnot: 250_000n,
      });
    }
    const ev = engine.computeRoundEvaluation(rid);
    expect(ev.projects[0].pairwiseMatchUgnot).toBe(5_000_000n);
    expect(ev.projects[1].pairwiseMatchUgnot).toBe(5_000_000n);
    // Damping factor for M=500k, C_ij=500k is exact 50.00%
    expect(ev.topCoordinatedPairs[0].dampingFactorBps).toBe(5_000n);
  });

  it('sorts topCoordinatedPairs by descending coordinationScore', () => {
    const { engine, roundId } = createScenario('sybil-split-defeated');
    const ev = engine.computeRoundEvaluation(roundId);
    for (let i = 1; i < ev.topCoordinatedPairs.length; i++) {
      expect(
        ev.topCoordinatedPairs[i - 1].coordinationScore >=
          ev.topCoordinatedPairs[i].coordinationScore,
      ).toBe(true);
    }
  });

  it('handles zero-quorum preset with zero weights and zero reclaimed delta', () => {
    const { engine, roundId } = createScenario('zero-quorum-refund');
    const ev = engine.computeRoundEvaluation(roundId);
    expect(ev.totalStandardWeight).toBe(0n);
    expect(ev.totalPairwiseWeight).toBe(0n);
    expect(ev.collusionSavingsReclaimedUgnot).toBe(0n);
    expect(ev.topCoordinatedPairs).toHaveLength(0);
  });

  it('gives zero matching weight in grassroots-vs-whale preset to Solo Whale Vanity Repo', () => {
    const { engine, roundId } = createScenario('grassroots-vs-whale');
    const ev = engine.computeRoundEvaluation(roundId);
    const whale = ev.projects.find((p) => p.project.name === 'Solo Whale Vanity Repo')!;
    expect(whale.standardWeight).toBe(0n);
    expect(whale.pairwiseWeight).toBe(0n);
    expect(whale.pairwiseMatchUgnot).toBe(0n);
    const sumMatch = ev.projects.reduce((acc, p) => acc + p.pairwiseMatchUgnot, 0n);
    expect(sumMatch).toBe(50_000_000n);
  });

  it('produces identical pair weights regardless of contribution arrival order', () => {
    const run = (reverse: boolean) => {
      const e = new GrantMatchEngine(100n);
      const rid = e.createRound({
        caller: ACTORS.sponsorPrimary,
        title: 'Order Invariance',
        pairwiseM: 250_000n,
        minContributionUgnot: 10_000n,
        maxContributionPerWalletUgnot: 50_000_000n,
        startHeight: 100n,
        endHeight: 110n,
        attachedUgnot: 10_000_000n,
      });
      const p1 = e.registerProject({
        caller: ACTORS.sponsorPrimary,
        roundId: rid,
        name: 'Grant A',
        recipient: ACTORS.projDocs,
      });
      const list = [
        [makeGrassrootsDonor(1), 100_000n],
        [makeGrassrootsDonor(2), 400_000n],
        [makeGrassrootsDonor(3), 900_000n],
      ] as const;
      const ordered = reverse ? [...list].reverse() : list;
      for (const [donor, amt] of ordered) {
        e.contribute({ caller: donor, roundId: rid, projectId: p1, amountUgnot: amt });
      }
      return e.computeRoundEvaluation(rid);
    };
    const a = run(false);
    const b = run(true);
    expect(a.totalPairwiseWeight).toBe(b.totalPairwiseWeight);
    expect(a.totalStandardWeight).toBe(b.totalStandardWeight);
  });
});
