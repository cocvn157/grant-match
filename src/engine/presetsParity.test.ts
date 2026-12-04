import { describe, expect, it } from 'vitest';
import {
  ACTORS,
  createScenario,
  labelForAddress,
  makeGrassrootsDonor,
  makeSybilWallet,
  SCENARIO_PRESETS,
} from './presets';

describe('Preset scenarios & deterministic replay parity', () => {
  it('defines 4 distinct civic scenarios with valid default pairwiseM >= 1000', () => {
    expect(SCENARIO_PRESETS).toHaveLength(4);
    const ids = new Set(SCENARIO_PRESETS.map((p) => p.id));
    expect(ids.size).toBe(4);
    for (const p of SCENARIO_PRESETS) {
      expect(p.defaultPairwiseM).toBeGreaterThanOrEqual(1_000n);
    }
  });

  for (const preset of SCENARIO_PRESETS) {
    it(`initializes preset "${preset.id}" with Delta = 0 ugnot and verified solvency`, () => {
      const loaded = createScenario(preset.id);
      expect(loaded.engine.verifySolvency()).toBe(true);
      const st = loaded.engine.getStats();
      expect(st.conservationDiscrepancy).toBe(0n);
      expect(st.roundCount).toBe(1);
      expect(st.activeRoundCount).toBe(1);
    });

    it(`replays preset "${preset.id}" deterministically with identical audit digests`, () => {
      const runA = createScenario(preset.id);
      const runB = createScenario(preset.id);
      expect(runA.engine.getStats().latestAuditDigest).toBe(
        runB.engine.getStats().latestAuditDigest,
      );
      expect(runA.engine.getRound(runA.roundId).latestReceiptDigest).toBe(
        runB.engine.getRound(runB.roundId).latestReceiptDigest,
      );
    });
  }

  it('allows overriding pairwiseM at scenario creation without breaking conservation', () => {
    const loaded = createScenario('sybil-split-defeated', 1_000_000n);
    expect(loaded.engine.getRound(loaded.roundId).pairwiseM).toBe(1_000_000n);
    expect(loaded.engine.verifySolvency()).toBe(true);
  });

  it('maps known actors, grassroots donors, sybil wallets, and unknown addresses to readable labels', () => {
    expect(labelForAddress(ACTORS.sponsorPrimary)).toBe('Tavern Civic Treasury');
    expect(labelForAddress(ACTORS.projDocs)).toBe('Gno Stdlib Documentation');
    expect(labelForAddress(makeGrassrootsDonor(7))).toBe('Grassroots Donor #7');
    expect(labelForAddress(makeSybilWallet(3))).toBe('Colluding Wallet #3');
    expect(labelForAddress('g1unknownaddress000000000000000000009999')).toBe('g1unknow...9999');
  });

  it('tracks dual sponsors accurately in sybil-split-defeated and zero-quorum-refund presets', () => {
    const sybil = createScenario('sybil-split-defeated');
    const sybilSponsors = sybil.engine.listRoundSponsors(sybil.roundId);
    expect(sybilSponsors).toHaveLength(2);
    expect(sybilSponsors.reduce((s, r) => s + r.contributionUgnot, 0n)).toBe(100_000_000n);

    const unmatched = createScenario('zero-quorum-refund');
    const unmatchedSponsors = unmatched.engine.listRoundSponsors(unmatched.roundId);
    expect(unmatchedSponsors).toHaveLength(2);
    expect(unmatchedSponsors.reduce((s, r) => s + r.contributionUgnot, 0n)).toBe(25_000_000n);
  });
});
