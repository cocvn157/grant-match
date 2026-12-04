package grantmatch

const (
	MaxInt64 int64 = 1<<63 - 1
	MinInt64 int64 = -MaxInt64 - 1
	BpsScale int64 = 10000
)

func require(cond bool, msg string) {
	if !cond {
		panic(msg)
	}
}

func safeAddInt64(a, b int64) int64 {
	if b > 0 && a > MaxInt64-b {
		panic("int64 addition overflow")
	}
	if b < 0 && a < MinInt64-b {
		panic("int64 addition underflow")
	}
	return a + b
}

func safeSubInt64(a, b int64) int64 {
	if b > 0 && a < MinInt64+b {
		panic("int64 subtraction underflow")
	}
	if b < 0 && a > MaxInt64+b {
		panic("int64 subtraction overflow")
	}
	return a - b
}

func safeMulInt64(a, b int64) int64 {
	require(a >= 0 && b >= 0, "safeMulInt64 requires non-negative operands")
	if a == 0 || b == 0 {
		return 0
	}
	if a > MaxInt64/b {
		panic("int64 multiplication overflow")
	}
	return a * b
}

func mul64To128(a, b uint64) (uint64, uint64) {
	const mask32 = (uint64(1) << 32) - 1
	aLo := a & mask32
	aHi := a >> 32
	bLo := b & mask32
	bHi := b >> 32

	p0 := aLo * bLo
	p1 := aLo * bHi
	p2 := aHi * bLo
	p3 := aHi * bHi

	mid := (p0 >> 32) + (p1 & mask32) + (p2 & mask32)
	lo := (p0 & mask32) | (mid << 32)
	hi := p3 + (p1 >> 32) + (p2 >> 32) + (mid >> 32)
	return hi, lo
}

func divMod128By64(hi, lo, d uint64) (uint64, uint64) {
	require(d > 0, "division by zero")
	require(hi < d, "128-bit division quotient overflow")

	rem := hi
	var q uint64
	for i := 0; i < 64; i++ {
		rem = (rem << 1) | (lo >> 63)
		lo <<= 1
		q <<= 1
		if rem >= d {
			rem -= d
			q |= 1
		}
	}
	return q, rem
}

// MulDivInt64 computes floor((a * b) / denom) using exact unsigned 128-bit intermediate
// arithmetic so large int64 products never silently overflow.
func MulDivInt64(a, b, denom int64) int64 {
	require(a >= 0 && b >= 0, "MulDivInt64 requires non-negative operands")
	require(denom > 0, "MulDivInt64 requires positive denominator")
	if a == 0 || b == 0 {
		return 0
	}
	hi, lo := mul64To128(uint64(a), uint64(b))
	q, _ := divMod128By64(hi, lo, uint64(denom))
	require(q <= uint64(MaxInt64), "MulDivInt64 result overflows int64")
	return int64(q)
}

// ISqrtInt64 computes exact deterministic floor(sqrt(n)) over the full non-negative int64
// domain [0, MaxInt64] using binary digit-by-digit integer arithmetic (zero floats).
// Guarantees r*r <= n < (r+1)*(r+1) for every valid n >= 0.
func ISqrtInt64(n int64) int64 {
	require(n >= 0, "ISqrtInt64 requires non-negative input")
	if n <= 1 {
		return n
	}
	rem := uint64(n)
	var res uint64
	bit := uint64(1) << 62
	for bit > rem {
		bit >>= 2
	}
	for bit != 0 {
		if rem >= res+bit {
			rem -= res + bit
			res = (res >> 1) + bit
		} else {
			res >>= 1
		}
		bit >>= 2
	}
	return int64(res)
}

// PairwiseDampedTerm computes the Vitalik/CLR Pairwise-Bounded QF pair weight:
// floor((k_pij * pairwiseM) / (pairwiseM + C_ij))
// where k_pij = ISqrtInt64(c_{p,i}) * ISqrtInt64(c_{p,j}) and C_ij = sum_q k_{q,i,j}.
// Because sum_p k_pij == C_ij, the sum across all projects for any pair (i,j) is strictly
// bounded above by pairwiseM regardless of how much capital the pair splits or coordinates.
func PairwiseDampedTerm(pairProduct, pairwiseM, pairCoordination int64) int64 {
	require(pairProduct >= 0, "pairProduct must be non-negative")
	require(pairwiseM > 0, "pairwiseM must be positive")
	require(pairCoordination >= pairProduct, "pairCoordination must be >= pairProduct")
	if pairProduct == 0 {
		return 0
	}
	denom := safeAddInt64(pairwiseM, pairCoordination)
	return MulDivInt64(pairProduct, pairwiseM, denom)
}

// ComputeShareBps returns floor((part * 10000) / total) in basis points (0..10000).
func ComputeShareBps(part, total int64) int64 {
	if part <= 0 || total <= 0 {
		return 0
	}
	return MulDivInt64(part, BpsScale, total)
}
