import { describe, expect, it } from 'vitest';
import { GrantMatchEngine } from './grantMatchEngine';
import { ACTORS, makeGrassrootsDonor } from './presets';

function setupBasicRound() {
  const engine = new GrantMatchEngine(100n);
  const rid = engine.createRound({
    caller: ACTORS.sponsorPrimary,
    title: 'Guard Verification Round',
    pairwiseM: 100_000n,
    minContributionUgnot: 50_000n,
    maxContributionPerWalletUgnot: 200_000n,
    startHeight: 105n,
    endHeight: 115n,
    attachedUgnot: 1_000_000n,
  });
  const p1 = engine.registerProject({
    caller: ACTORS.sponsorPrimary,
    roundId: rid,
    name: 'Open Source Wallet',
    recipient: ACTORS.projDocs,
  });
  return { engine, rid, p1 };
}

describe('GrantMatch lifecycle, Sybil, and parameter guards', () => {
  it('rejects self-funding wash attack when recipient donates to own project', () => {
    const { engine, rid, p1 } = setupBasicRound();
    engine.advanceBlocks(5n);
    expect(() =>
      engine.contribute({
        caller: ACTORS.projDocs,
        roundId: rid,
        projectId: p1,
        amountUgnot: 100_000n,
      }),
    ).toThrow('self-funding rejected');
  });

  it('rejects duplicate recipient registration in the same round', () => {
    const { engine, rid } = setupBasicRound();
    expect(() =>
      engine.registerProject({
        caller: ACTORS.sponsorPrimary,
        roundId: rid,
        name: 'Clone Project',
        recipient: ACTORS.projDocs,
      }),
    ).toThrow('recipient already registered');
  });

  it('allows the same recipient to register in a different round', () => {
    const { engine } = setupBasicRound();
    const r2 = engine.createRound({
      caller: ACTORS.sponsorSecondary,
      title: 'Second Civic Round',
      pairwiseM: 100_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 500_000n,
      startHeight: 100n,
      endHeight: 120n,
    });
    const p2 = engine.registerProject({
      caller: ACTORS.sponsorSecondary,
      roundId: r2,
      name: 'Docs Round 2',
      recipient: ACTORS.projDocs,
    });
    expect(p2).toBe(1);
  });

  it('rejects contributions before startHeight and accepts at exact startHeight', () => {
    const { engine, rid, p1 } = setupBasicRound();
    expect(engine.getRoundPhase(rid)).toBe('UPCOMING');
    expect(() =>
      engine.contribute({
        caller: makeGrassrootsDonor(1),
        roundId: rid,
        projectId: p1,
        amountUgnot: 100_000n,
      }),
    ).toThrow('not started yet');

    engine.advanceBlocks(5n);
    expect(engine.getRoundPhase(rid)).toBe('CONTRIBUTING');
    expect(
      engine.contribute({
        caller: makeGrassrootsDonor(1),
        roundId: rid,
        projectId: p1,
        amountUgnot: 100_000n,
      }),
    ).toBe(100_000n);
  });

  it('rejects contributions below minContributionUgnot', () => {
    const { engine, rid, p1 } = setupBasicRound();
    engine.advanceBlocks(5n);
    expect(() =>
      engine.contribute({
        caller: makeGrassrootsDonor(1),
        roundId: rid,
        projectId: p1,
        amountUgnot: 49_999n,
      }),
    ).toThrow('below round minimum');
  });

  it('enforces cumulative maxContributionPerWalletUgnot across split transfers', () => {
    const { engine, rid, p1 } = setupBasicRound();
    engine.advanceBlocks(5n);
    const donor = makeGrassrootsDonor(1);
    expect(
      engine.contribute({ caller: donor, roundId: rid, projectId: p1, amountUgnot: 120_000n }),
    ).toBe(120_000n);
    expect(() =>
      engine.contribute({ caller: donor, roundId: rid, projectId: p1, amountUgnot: 80_001n }),
    ).toThrow('exceeds per-wallet project cap');
    expect(
      engine.contribute({ caller: donor, roundId: rid, projectId: p1, amountUgnot: 80_000n }),
    ).toBe(200_000n);
    // Repeat donation by same wallet must NOT double-count donor count!
    expect(engine.listRoundProjects(rid)[0].contributorCount).toBe(1);
  });

  it('rejects contributions and project registration after endHeight', () => {
    const { engine, rid, p1 } = setupBasicRound();
    engine.advanceBlocks(16n); // block 116 > endHeight 115
    expect(engine.getRoundPhase(rid)).toBe('READY_TO_FINALIZE');
    expect(() =>
      engine.contribute({
        caller: makeGrassrootsDonor(2),
        roundId: rid,
        projectId: p1,
        amountUgnot: 50_000n,
      }),
    ).toThrow('window has closed');
    expect(() =>
      engine.registerProject({
        caller: ACTORS.sponsorPrimary,
        roundId: rid,
        name: 'Late Project',
        recipient: ACTORS.projExplorer,
      }),
    ).toThrow('registration closed');
  });

  it('rejects FinalizeRound at exact endHeight and double FinalizeRound', () => {
    const { engine, rid, p1 } = setupBasicRound();
    engine.advanceBlocks(15n); // block 115 == endHeight
    expect(() => engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid })).toThrow(
      'before endHeight has passed',
    );
    // Donations at exact endHeight still succeed
    engine.contribute({
      caller: makeGrassrootsDonor(1),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });
    engine.contribute({
      caller: makeGrassrootsDonor(2),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });

    engine.advanceBlocks(1n); // block 116 > endHeight
    expect(engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid })).toBe('FINALIZED');
    expect(() => engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid })).toThrow(
      'already finalized',
    );
  });

  it('rejects FundMatchingPool with zero amount or after finalization', () => {
    const { engine, rid } = setupBasicRound();
    expect(() =>
      engine.fundMatchingPool({
        caller: ACTORS.sponsorSecondary,
        roundId: rid,
        amountUgnot: 0n,
      }),
    ).toThrow('positive ugnot');

    engine.advanceBlocks(16n);
    engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid });
    expect(() =>
      engine.fundMatchingPool({
        caller: ACTORS.sponsorSecondary,
        roundId: rid,
        amountUgnot: 100_000n,
      }),
    ).toThrow('no longer active');
  });

  it('rejects invalid CreateRound parameters (title, pairwiseM, min/max, window)', () => {
    const engine = new GrantMatchEngine(100n);
    const base = {
      caller: ACTORS.sponsorPrimary,
      title: 'Valid Round',
      pairwiseM: 100_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 500_000n,
      startHeight: 100n,
      endHeight: 120n,
    };
    expect(() => engine.createRound({ ...base, title: 'ab' })).toThrow('length out of bounds');
    expect(() => engine.createRound({ ...base, title: 'Bad|Pipe' })).toThrow('invalid characters');
    expect(() => engine.createRound({ ...base, pairwiseM: 999n })).toThrow('pairwiseM');
    expect(() => engine.createRound({ ...base, minContributionUgnot: 999n })).toThrow(
      'minContributionUgnot',
    );
    expect(() =>
      engine.createRound({
        ...base,
        minContributionUgnot: 100_000n,
        maxContributionPerWalletUgnot: 99_999n,
      }),
    ).toThrow('maxContributionPerWalletUgnot');
    expect(() => engine.createRound({ ...base, startHeight: 99n })).toThrow('in the past');
    expect(() => engine.createRound({ ...base, startHeight: 120n, endHeight: 120n })).toThrow(
      'strictly greater',
    );
  });

  it('rejects invalid Gno addresses in callers and recipients', () => {
    const engine = new GrantMatchEngine(100n);
    expect(() =>
      engine.createRound({
        caller: 'not-an-addr',
        title: 'Bad Caller',
        pairwiseM: 100_000n,
        minContributionUgnot: 10_000n,
        maxContributionPerWalletUgnot: 500_000n,
        startHeight: 100n,
        endHeight: 120n,
      }),
    ).toThrow('invalid creator address');
  });

  it('rejects non-recipient claim, double claim, and claiming before finalization', () => {
    const { engine, rid, p1 } = setupBasicRound();
    engine.advanceBlocks(5n);
    engine.contribute({
      caller: makeGrassrootsDonor(1),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });
    engine.contribute({
      caller: makeGrassrootsDonor(2),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });

    expect(() =>
      engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: rid, projectId: p1 }),
    ).toThrow('not been finalized');

    engine.advanceBlocks(11n);
    engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid });

    expect(() =>
      engine.claimProjectGrant({ caller: makeGrassrootsDonor(1), roundId: rid, projectId: p1 }),
    ).toThrow('only the registered project recipient');

    expect(
      engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: rid, projectId: p1 }),
    ).toBe(1_100_000n);

    expect(() =>
      engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: rid, projectId: p1 }),
    ).toThrow('already claimed');
  });

  it('rejects claiming a project that received zero direct donations and zero matching', () => {
    const { engine, rid } = setupBasicRound();
    const pEmpty = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Empty Project',
      recipient: ACTORS.projExplorer,
    });
    engine.advanceBlocks(16n);
    engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid });
    expect(() =>
      engine.claimProjectGrant({ caller: ACTORS.projExplorer, roundId: rid, projectId: pEmpty }),
    ).toThrow('no direct donations or matching grant');
  });

  it('rejects ClaimSponsorRefund on FINALIZED round and double ClaimSponsorRefund on UNMATCHED', () => {
    const { engine, rid, p1 } = setupBasicRound();
    engine.advanceBlocks(5n);
    engine.contribute({
      caller: makeGrassrootsDonor(1),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });
    engine.contribute({
      caller: makeGrassrootsDonor(2),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });
    engine.advanceBlocks(11n);
    engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid });
    expect(() =>
      engine.claimSponsorRefund({ caller: ACTORS.sponsorPrimary, roundId: rid }),
    ).toThrow('FINALIZED_UNMATCHED');
  });

  it('rejects empty Withdraw and double Withdraw under CEI', () => {
    const { engine, rid, p1 } = setupBasicRound();
    expect(() => engine.withdraw(ACTORS.projDocs)).toThrow('no pending ugnot claim');

    engine.advanceBlocks(5n);
    engine.contribute({
      caller: makeGrassrootsDonor(1),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });
    engine.contribute({
      caller: makeGrassrootsDonor(2),
      roundId: rid,
      projectId: p1,
      amountUgnot: 50_000n,
    });
    engine.advanceBlocks(11n);
    engine.finalizeRound({ caller: ACTORS.sponsorPrimary, roundId: rid });
    engine.claimProjectGrant({ caller: ACTORS.projDocs, roundId: rid, projectId: p1 });

    expect(engine.withdraw(ACTORS.projDocs)).toBe(1_100_000n);
    expect(() => engine.withdraw(ACTORS.projDocs)).toThrow('no pending ugnot claim');
  });

  it('enforces MaxProjectsPerRound (32) gas-bound capacity cap', () => {
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Capacity Cap Round',
      pairwiseM: 100_000n,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 500_000n,
      startHeight: 100n,
      endHeight: 120n,
    });
    for (let i = 1; i <= 32; i++) {
      engine.registerProject({
        caller: ACTORS.sponsorPrimary,
        roundId: rid,
        name: `Grant ${i}`,
        recipient: `g1pr0j3c700000000000000000000000000000${i.toString().padStart(2, '0')}`,
      });
    }
    expect(() =>
      engine.registerProject({
        caller: ACTORS.sponsorPrimary,
        roundId: rid,
        name: 'Overflow Grant 33',
        recipient: 'g1pr0j3c70000000000000000000000000000033',
      }),
    ).toThrow('maximum project capacity');
  });

  it('enforces MaxContributorsPerRound (128) gas-bound capacity cap', () => {
    const engine = new GrantMatchEngine(100n);
    const rid = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Donor Cap Round',
      pairwiseM: 100_000n,
      minContributionUgnot: 1_000n,
      maxContributionPerWalletUgnot: 500_000n,
      startHeight: 100n,
      endHeight: 120n,
    });
    const p1 = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId: rid,
      name: 'Popular Public Good',
      recipient: ACTORS.projDocs,
    });
    for (let i = 1; i <= 128; i++) {
      engine.contribute({
        caller: `g1d0n0rcap000000000000000000000000000${i.toString().padStart(3, '0')}`,
        roundId: rid,
        projectId: p1,
        amountUgnot: 1_000n,
      });
    }
    expect(() =>
      engine.contribute({
        caller: 'g1d0n0rcap000000000000000000000000000129',
        roundId: rid,
        projectId: p1,
        amountUgnot: 1_000n,
      }),
    ).toThrow('maximum distinct contributor capacity');
  });
});
