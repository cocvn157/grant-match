import { GrantMatchEngine } from './grantMatchEngine';
import type { ScenarioPresetId, ScenarioPresetMeta } from './types';

export const ACTORS = {
  sponsorPrimary: 'g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4',
  sponsorSecondary: 'g1mkthqavfqeq47aj0u2xprh6qd5d889fwx2gtra',
  projDocs: 'g19usmxt8xfa0ajxfcswuxtsw468vpg46p3qxrru',
  projExplorer: 'g14645zns72yy37kw6d2877v9xqjjlmhyvqzqsxs',
  projHardware: 'g1d3jn86gj2s986wsam9jn4u8wkz5me0szu67cjm',
  projSybil: 'g1syb1lclus7er90000000000000000000000001',
  projDecoy: 'g1dec0ypr0j3ct90000000000000000000000002',
  soloWhale: 'g1s0l0wha1e00000000000000000000000000099',
} as const;

export function makeGrassrootsDonor(index: number): string {
  const num = index.toString().padStart(2, '0');
  return `g1c1v1cd0n0r00000000000000000000000000${num}`;
}

export function makeSybilWallet(index: number): string {
  const num = index.toString().padStart(2, '0');
  return `g1syb1lwa11e70000000000000000000000000${num}`;
}

export const ACTOR_LABELS: Record<string, string> = {
  [ACTORS.sponsorPrimary]: 'Tavern Civic Treasury',
  [ACTORS.sponsorSecondary]: 'Gno Foundation Co-Sponsor',
  [ACTORS.projDocs]: 'Gno Stdlib Documentation',
  [ACTORS.projExplorer]: 'Onyx-1 Block Explorer',
  [ACTORS.projHardware]: 'GnoKey Hardware Bridge',
  [ACTORS.projSybil]: 'Colluding Whale Cluster',
  [ACTORS.projDecoy]: 'Cross-Funded Decoy Pool',
  [ACTORS.soloWhale]: 'Single Whale Donor',
};

export function labelForAddress(addr: string): string {
  if (ACTOR_LABELS[addr]) return ACTOR_LABELS[addr];
  if (addr.startsWith('g1c1v1cd0n0r')) {
    const idx = Number(addr.slice(-2));
    return `Grassroots Donor #${idx}`;
  }
  if (addr.startsWith('g1syb1lwa11e7')) {
    const idx = Number(addr.slice(-2));
    return `Colluding Wallet #${idx}`;
  }
  return `${addr.slice(0, 8)}...${addr.slice(-4)}`;
}

export const SCENARIO_PRESETS: ScenarioPresetMeta[] = [
  {
    id: 'sybil-split-defeated',
    title: 'Whale Sybil Split Defeated',
    subtitle: '1 Whale splits 100 GNOT across 4 wallets vs 20 grassroots donors',
    summary:
      'Under Standard QF, 4 colluding whale wallets capture over 88% of the 100 GNOT matching pool. Pairwise damping clamps each colluding pair below M = 0.25 GNOT and reclaims over 72 GNOT for community public goods.',
    defaultPairwiseM: 250_000n,
  },
  {
    id: 'grassroots-vs-whale',
    title: 'Grassroots vs Single Whale',
    subtitle: '10 small civic donors against a 100 GNOT solo whale',
    summary:
      'A single whale donating 100 GNOT alone generates zero donor pairs and receives 0.00 GNOT from the matching pool while keeping 100% of their direct transfer.',
    defaultPairwiseM: 250_000n,
  },
  {
    id: 'strict-pairwise-damping',
    title: 'Strict Cross-Project Ceiling',
    subtitle: 'Tight M = 0.10 GNOT with colluders splitting across two decoy grants',
    summary:
      'Demonstrates Vitalik pairwise bound across multiple projects: even when 4 colluding wallets co-fund both a primary and decoy project, their combined damped pair weight stays strictly below M.',
    defaultPairwiseM: 100_000n,
  },
  {
    id: 'zero-quorum-refund',
    title: 'Zero-Quorum Sponsor Refund',
    subtitle: '25 GNOT matching pool with only 1 donor -> FINALIZED_UNMATCHED',
    summary:
      'When no project reaches at least 2 distinct contributors, FinalizeRound enters FINALIZED_UNMATCHED and unlocks 100% progressive zero-dust sponsor refunds with zero trapped funds.',
    defaultPairwiseM: 200_000n,
  },
];

export interface LoadedScenario {
  engine: GrantMatchEngine;
  roundId: number;
  preset: ScenarioPresetMeta;
  nextGrassrootsIndex: number;
  nextSybilIndex: number;
}

export function createScenario(
  presetId: ScenarioPresetId,
  overridePairwiseM?: bigint,
): LoadedScenario {
  const preset =
    SCENARIO_PRESETS.find((p) => p.id === presetId) ?? SCENARIO_PRESETS[0];
  const pairwiseM = overridePairwiseM ?? preset.defaultPairwiseM;
  const engine = new GrantMatchEngine(100n);

  if (presetId === 'sybil-split-defeated') {
    const roundId = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Gno.land Public Goods Round #15',
      pairwiseM,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 50_000_000n,
      startHeight: 100n,
      endHeight: 120n,
      attachedUgnot: 60_000_000n,
    });
    engine.fundMatchingPool({
      caller: ACTORS.sponsorSecondary,
      roundId,
      amountUgnot: 40_000_000n,
    });

    const pDocs = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Gno Stdlib Documentation',
      recipient: ACTORS.projDocs,
    });
    const pExp = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Onyx-1 Block Explorer',
      recipient: ACTORS.projExplorer,
    });
    const pHw = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'GnoKey Hardware Bridge',
      recipient: ACTORS.projHardware,
    });
    const pSybil = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Colluding Whale Cluster',
      recipient: ACTORS.projSybil,
    });

    // 10 grassroots donors on Gno Stdlib Documentation @ 0.25 GNOT each
    for (let i = 1; i <= 10; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId,
        projectId: pDocs,
        amountUgnot: 250_000n,
      });
    }
    // 6 grassroots donors on Onyx-1 Block Explorer @ 0.30 GNOT each
    for (let i = 11; i <= 16; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId,
        projectId: pExp,
        amountUgnot: 300_000n,
      });
    }
    // 4 grassroots donors on GnoKey Hardware Bridge @ 0.25 GNOT each
    for (let i = 17; i <= 20; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId,
        projectId: pHw,
        amountUgnot: 250_000n,
      });
    }
    // 4 colluding whale wallets @ 25.00 GNOT each = 100.00 GNOT direct
    for (let s = 1; s <= 4; s++) {
      engine.contribute({
        caller: makeSybilWallet(s),
        roundId,
        projectId: pSybil,
        amountUgnot: 25_000_000n,
      });
    }

    return {
      engine,
      roundId,
      preset,
      nextGrassrootsIndex: 21,
      nextSybilIndex: 5,
    };
  }

  if (presetId === 'grassroots-vs-whale') {
    const roundId = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Civic Docs vs Solo Whale Round',
      pairwiseM,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 150_000_000n,
      startHeight: 100n,
      endHeight: 120n,
      attachedUgnot: 50_000_000n,
    });
    const pDocs = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Gno Stdlib Documentation',
      recipient: ACTORS.projDocs,
    });
    const pExp = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Onyx-1 Block Explorer',
      recipient: ACTORS.projExplorer,
    });
    const pWhale = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Solo Whale Vanity Repo',
      recipient: ACTORS.projSybil,
    });

    for (let i = 1; i <= 8; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId,
        projectId: pDocs,
        amountUgnot: 250_000n,
      });
    }
    for (let i = 9; i <= 13; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId,
        projectId: pExp,
        amountUgnot: 200_000n,
      });
    }
    engine.contribute({
      caller: ACTORS.soloWhale,
      roundId,
      projectId: pWhale,
      amountUgnot: 100_000_000n,
    });

    return {
      engine,
      roundId,
      preset,
      nextGrassrootsIndex: 14,
      nextSybilIndex: 1,
    };
  }

  if (presetId === 'strict-pairwise-damping') {
    const roundId = engine.createRound({
      caller: ACTORS.sponsorPrimary,
      title: 'Strict Pairwise Cross-Project Audit',
      pairwiseM,
      minContributionUgnot: 10_000n,
      maxContributionPerWalletUgnot: 50_000_000n,
      startHeight: 100n,
      endHeight: 120n,
      attachedUgnot: 80_000_000n,
    });
    const pDocs = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Gno Stdlib Documentation',
      recipient: ACTORS.projDocs,
    });
    const pExp = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Onyx-1 Block Explorer',
      recipient: ACTORS.projExplorer,
    });
    const pSybil = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Colluding Whale Cluster',
      recipient: ACTORS.projSybil,
    });
    const pDecoy = engine.registerProject({
      caller: ACTORS.sponsorPrimary,
      roundId,
      name: 'Cross-Funded Decoy Pool',
      recipient: ACTORS.projDecoy,
    });

    for (let i = 1; i <= 9; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId,
        projectId: pDocs,
        amountUgnot: 200_000n,
      });
    }
    for (let i = 10; i <= 15; i++) {
      engine.contribute({
        caller: makeGrassrootsDonor(i),
        roundId,
        projectId: pExp,
        amountUgnot: 250_000n,
      });
    }
    // Same 4 Sybil wallets co-fund BOTH Colluding Whale Cluster AND Cross-Funded Decoy Pool
    for (let s = 1; s <= 4; s++) {
      engine.contribute({
        caller: makeSybilWallet(s),
        roundId,
        projectId: pSybil,
        amountUgnot: 15_000_000n,
      });
      engine.contribute({
        caller: makeSybilWallet(s),
        roundId,
        projectId: pDecoy,
        amountUgnot: 15_000_000n,
      });
    }

    return {
      engine,
      roundId,
      preset,
      nextGrassrootsIndex: 16,
      nextSybilIndex: 5,
    };
  }

  // zero-quorum-refund
  const roundId = engine.createRound({
    caller: ACTORS.sponsorPrimary,
    title: 'Zero-Quorum Sponsor Refund Round',
    pairwiseM,
    minContributionUgnot: 10_000n,
    maxContributionPerWalletUgnot: 50_000_000n,
    startHeight: 100n,
    endHeight: 120n,
    attachedUgnot: 15_000_000n,
  });
  engine.fundMatchingPool({
    caller: ACTORS.sponsorSecondary,
    roundId,
    amountUgnot: 10_000_000n,
  });
  const pDocs = engine.registerProject({
    caller: ACTORS.sponsorPrimary,
    roundId,
    name: 'Gno Stdlib Documentation',
    recipient: ACTORS.projDocs,
  });
  engine.registerProject({
    caller: ACTORS.sponsorPrimary,
    roundId,
    name: 'Onyx-1 Block Explorer',
    recipient: ACTORS.projExplorer,
  });
  // Only 1 single donor contributes -> 0 pairs -> FINALIZED_UNMATCHED when finalized!
  engine.contribute({
    caller: makeGrassrootsDonor(1),
    roundId,
    projectId: pDocs,
    amountUgnot: 500_000n,
  });

  return {
    engine,
    roundId,
    preset,
    nextGrassrootsIndex: 2,
    nextSybilIndex: 1,
  };
}
