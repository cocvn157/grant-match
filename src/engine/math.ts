export const MAX_INT64 = (1n << 63n) - 1n;
export const MIN_INT64 = -MAX_INT64 - 1n;
export const BPS_SCALE = 10_000n;
export const UGNOT_PER_GNOT = 1_000_000n;

export const MIN_CONTRIBUTION_FLOOR_UGNOT = 1_000n;
export const MAX_WALLET_CONTRIB_UGNOT = 1_000_000_000_000n;
export const MIN_PAIRWISE_M = 1_000n;
export const MAX_PAIRWISE_M = 1_000_000_000_000n;
export const MAX_DURATION_BLOCKS = 20_000_000n;
export const MAX_PROJECTS_PER_ROUND = 32;
export const MAX_CONTRIBUTORS_PER_ROUND = 128;

export function requireCond(cond: boolean, msg: string): void {
  if (!cond) {
    throw new Error(msg);
  }
}

export function safeAddInt64(a: bigint, b: bigint): bigint {
  if (b > 0n && a > MAX_INT64 - b) {
    throw new Error('int64 addition overflow');
  }
  if (b < 0n && a < MIN_INT64 - b) {
    throw new Error('int64 addition underflow');
  }
  return a + b;
}

export function safeSubInt64(a: bigint, b: bigint): bigint {
  if (b > 0n && a < MIN_INT64 + b) {
    throw new Error('int64 subtraction underflow');
  }
  if (b < 0n && a > MAX_INT64 + b) {
    throw new Error('int64 subtraction overflow');
  }
  return a - b;
}

export function safeMulInt64(a: bigint, b: bigint): bigint {
  requireCond(a >= 0n && b >= 0n, 'safeMulInt64 requires non-negative operands');
  if (a === 0n || b === 0n) {
    return 0n;
  }
  if (a > MAX_INT64 / b) {
    throw new Error('int64 multiplication overflow');
  }
  return a * b;
}

/**
 * Exact 128-bit parity with realm/math.gno MulDivInt64: floor((a * b) / denom).
 */
export function mulDivInt64(a: bigint, b: bigint, denom: bigint): bigint {
  requireCond(a >= 0n && b >= 0n, 'MulDivInt64 requires non-negative operands');
  requireCond(denom > 0n, 'MulDivInt64 requires positive denominator');
  if (a === 0n || b === 0n) {
    return 0n;
  }
  const q = (a * b) / denom;
  requireCond(q <= MAX_INT64, 'MulDivInt64 result overflows int64');
  return q;
}

/**
 * Exact binary digit-by-digit integer square root over [0, MAX_INT64].
 * Bit-for-bit identical to realm/math.gno ISqrtInt64.
 */
export function iSqrtInt64(n: bigint): bigint {
  requireCond(n >= 0n && n <= MAX_INT64, 'ISqrtInt64 requires non-negative int64 input');
  if (n <= 1n) {
    return n;
  }
  let rem = n;
  let res = 0n;
  let bit = 1n << 62n;
  while (bit > rem) {
    bit >>= 2n;
  }
  while (bit !== 0n) {
    if (rem >= res + bit) {
      rem -= res + bit;
      res = (res >> 1n) + bit;
    } else {
      res >>= 1n;
    }
    bit >>= 2n;
  }
  return res;
}

/**
 * Vitalik/CLR Pairwise-Bounded QF pair weight:
 * floor((pairProduct * pairwiseM) / (pairwiseM + pairCoordination)).
 */
export function pairwiseDampedTerm(
  pairProduct: bigint,
  pairwiseM: bigint,
  pairCoordination: bigint,
): bigint {
  requireCond(pairProduct >= 0n, 'pairProduct must be non-negative');
  requireCond(pairwiseM > 0n, 'pairwiseM must be positive');
  requireCond(pairCoordination >= pairProduct, 'pairCoordination must be >= pairProduct');
  if (pairProduct === 0n) {
    return 0n;
  }
  const denom = safeAddInt64(pairwiseM, pairCoordination);
  return mulDivInt64(pairProduct, pairwiseM, denom);
}

export function computeShareBps(part: bigint, total: bigint): bigint {
  if (part <= 0n || total <= 0n) {
    return 0n;
  }
  return mulDivInt64(part, BPS_SCALE, total);
}

/**
 * Formats ugnot as a consistent 2-decimal GNOT display string (e.g. "79.11 GNOT").
 */
export function formatGnot(ugnot: bigint, signed = false): string {
  const negative = ugnot < 0n;
  const abs = negative ? -ugnot : ugnot;
  const whole = abs / UGNOT_PER_GNOT;
  const frac2 = (abs % UGNOT_PER_GNOT) / 10_000n;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fracStr = frac2.toString().padStart(2, '0');
  const prefix = negative ? '-' : signed && ugnot > 0n ? '+' : '';
  return `${prefix}${wholeStr}.${fracStr} GNOT`;
}

export function formatUgnot(ugnot: bigint, signed = false): string {
  const negative = ugnot < 0n;
  const abs = negative ? -ugnot : ugnot;
  const grouped = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const prefix = negative ? '-' : signed && ugnot > 0n ? '+' : '';
  return `${prefix}${grouped} ugnot`;
}

export function formatBpsPercent(bps: bigint): string {
  const negative = bps < 0n;
  const abs = negative ? -bps : bps;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const prefix = negative ? '-' : '';
  return `${prefix}${whole.toString()}.${frac.toString().padStart(2, '0')}%`;
}

// Pure synchronous SHA-256 matching Go crypto/sha256.Sum256 bit-for-bit.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = BigInt(bytes.length) * 8n;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
  dv.setUint32(paddedLen - 4, Number(bitLen & 0xffffffffn), false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

export function shortAddr(addr: string): string {
  if (addr.length <= 14) {
    return addr;
  }
  return `${addr.slice(0, 8)}...${addr.slice(-4)}`;
}

export function shortDigest(digest: string): string {
  if (digest.length <= 16) {
    return digest;
  }
  return `${digest.slice(0, 12)}...${digest.slice(-4)}`;
}
