import { describe, expect, it } from 'vitest';
import {
  computeShareBps,
  formatBpsPercent,
  formatGnot,
  formatUgnot,
  iSqrtInt64,
  MAX_INT64,
  MIN_INT64,
  mulDivInt64,
  pairwiseDampedTerm,
  safeAddInt64,
  safeMulInt64,
  safeSubInt64,
  sha256HexSync,
  shortAddr,
  shortDigest,
} from './math';

describe('math.ts — 128-bit integer parity with realm/math.gno', () => {
  it('computes exact ISqrtInt64 across small boundary values', () => {
    const cases: Array<[bigint, bigint]> = [
      [0n, 0n],
      [1n, 1n],
      [2n, 1n],
      [3n, 1n],
      [4n, 2n],
      [8n, 2n],
      [9n, 3n],
      [15n, 3n],
      [16n, 4n],
    ];
    for (const [n, want] of cases) {
      expect(iSqrtInt64(n)).toBe(want);
    }
  });

  it('computes exact ISqrtInt64 across ugnot scale values', () => {
    expect(iSqrtInt64(10_000n)).toBe(100n);
    expect(iSqrtInt64(250_000n)).toBe(500n);
    expect(iSqrtInt64(999_999n)).toBe(999n);
    expect(iSqrtInt64(1_000_000n)).toBe(1_000n);
    expect(iSqrtInt64(1_000_001n)).toBe(1_000n);
    expect(iSqrtInt64(25_000_000n)).toBe(5_000n);
    expect(iSqrtInt64(100_000_000n)).toBe(10_000n);
  });

  it('computes exact ISqrtInt64 at MAX_INT64 with r^2 <= n < (r+1)^2', () => {
    const r = iSqrtInt64(MAX_INT64);
    expect(r).toBe(3_037_000_499n);
    expect(r * r <= MAX_INT64).toBe(true);
    expect((r + 1n) * (r + 1n) > MAX_INT64).toBe(true);
  });

  it('rejects negative and > MAX_INT64 inputs in iSqrtInt64', () => {
    expect(() => iSqrtInt64(-1n)).toThrow();
    expect(() => iSqrtInt64(MAX_INT64 + 1n)).toThrow();
  });

  it('computes overflow-safe 128-bit mulDivInt64', () => {
    expect(mulDivInt64(1_000_000_000_000_000n, 1_000_000_000n, 1_000_000_000_000n)).toBe(
      1_000_000_000_000n,
    );
    expect(mulDivInt64(MAX_INT64, 100n, 100n)).toBe(MAX_INT64);
    expect(mulDivInt64(0n, 999n, 7n)).toBe(0n);
    expect(mulDivInt64(999n, 0n, 7n)).toBe(0n);
  });

  it('floors fractional quotients deterministically in mulDivInt64', () => {
    expect(mulDivInt64(7n, 1n, 2n)).toBe(3n);
    expect(mulDivInt64(25_000_000n, 250_000n, 25_250_000n)).toBe(247_524n);
  });

  it('rejects invalid operands and int64 overflow in mulDivInt64', () => {
    expect(() => mulDivInt64(-1n, 10n, 5n)).toThrow();
    expect(() => mulDivInt64(10n, -1n, 5n)).toThrow();
    expect(() => mulDivInt64(10n, 10n, 0n)).toThrow();
    expect(() => mulDivInt64(MAX_INT64, 2n, 1n)).toThrow();
  });

  it('guards safeAddInt64 against overflow and underflow', () => {
    expect(safeAddInt64(100n, 250n)).toBe(350n);
    expect(() => safeAddInt64(MAX_INT64, 1n)).toThrow('overflow');
    expect(() => safeAddInt64(MIN_INT64, -1n)).toThrow('underflow');
  });

  it('guards safeSubInt64 against underflow and overflow', () => {
    expect(safeSubInt64(500n, 200n)).toBe(300n);
    expect(() => safeSubInt64(MIN_INT64, 1n)).toThrow('underflow');
    expect(() => safeSubInt64(MAX_INT64, -1n)).toThrow('overflow');
  });

  it('guards safeMulInt64 against negative operands and overflow', () => {
    expect(safeMulInt64(0n, MAX_INT64)).toBe(0n);
    expect(safeMulInt64(5_000n, 5_000n)).toBe(25_000_000n);
    expect(() => safeMulInt64(-2n, 4n)).toThrow();
    expect(() => safeMulInt64(MAX_INT64, 2n)).toThrow('overflow');
  });

  it('enforces Vitalik pairwise damping ceiling < pairwiseM', () => {
    expect(pairwiseDampedTerm(250_000n, 250_000n, 250_000n)).toBe(125_000n);
    expect(pairwiseDampedTerm(25_000_000n, 250_000n, 25_000_000n)).toBe(247_524n);
    expect(pairwiseDampedTerm(100_000_000n, 250_000n, 100_000_000n)).toBe(249_376n);
    expect(pairwiseDampedTerm(0n, 250_000n, 0n)).toBe(0n);
  });

  it('rejects invalid pairwiseDampedTerm inputs', () => {
    expect(() => pairwiseDampedTerm(100n, 0n, 100n)).toThrow();
    expect(() => pairwiseDampedTerm(200n, 100n, 100n)).toThrow();
    expect(() => pairwiseDampedTerm(-1n, 100n, 100n)).toThrow();
  });

  it('computes share basis points safely', () => {
    expect(computeShareBps(0n, 100n)).toBe(0n);
    expect(computeShareBps(50n, 0n)).toBe(0n);
    expect(computeShareBps(75n, 100n)).toBe(7_500n);
    expect(computeShareBps(100n, 100n)).toBe(10_000n);
  });

  it('formats GNOT, ugnot, and basis point percentages consistently', () => {
    expect(formatGnot(100_000_000n)).toBe('100.00 GNOT');
    expect(formatGnot(79_110_000n, true)).toBe('+79.11 GNOT');
    expect(formatGnot(-12_340_000n, true)).toBe('-12.34 GNOT');
    expect(formatUgnot(1_000_003n)).toBe('1,000,003 ugnot');
    expect(formatUgnot(-500n, true)).toBe('-500 ugnot');
    expect(formatBpsPercent(7_911n)).toBe('79.11%');
    expect(formatBpsPercent(5n)).toBe('0.05%');
  });

  it('truncates long addresses and digests deterministically', () => {
    expect(shortAddr('g1fhl5xrwkjy3enekd3puz5w8j2d4252uwhewdf4')).toBe('g1fhl5xr...wdf4');
    expect(shortAddr('g1short')).toBe('g1short');
    expect(shortDigest('abcdef0123456789abcdef0123456789')).toBe('abcdef012345...6789');
    expect(shortDigest('short')).toBe('short');
  });

  it('matches NIST SHA-256 test vectors bit-for-bit', () => {
    expect(sha256HexSync('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256HexSync('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(
      sha256HexSync('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    ).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });
});
