/**
 * Deterministic 32-bit seed normalization and PRNG utilities.
 * Never uses Math.random() for world generation.
 */

export function normalizeSeed(input: number | string): number {
  if (typeof input === 'number' && Number.isFinite(input)) {
    return Math.trunc(input) >>> 0;
  }
  const str = String(input).trim();
  if (/^-?\d+$/.test(str)) {
    return Math.trunc(Number(str)) >>> 0;
  }
  // FNV-1a fallback if non-numeric string passed internally
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

export function generateRandomSeed(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    // Keep within readable 8-digit positive range for clean UI display
    return (arr[0] % 90000000) + 10000000;
  }
  return Math.floor(10000000 + Math.random() * 89999999);
}

/**
 * Mulberry32 deterministic 32-bit PRNG returning [0, 1).
 */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Derives an independent sub-stream seed from a base world seed and a stream salt.
 */
export function deriveStreamSeed(baseSeed: number, streamSalt: number): number {
  let x = (baseSeed ^ Math.imul(streamSalt >>> 0, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

/**
 * Stateless, order-independent 32-bit coordinate hash for (seed, x, y, salt).
 * Correctly handles negative integer world coordinates.
 */
export function hashCoords32(
  seed: number,
  x: number,
  y: number,
  salt: number
): number {
  let h = (seed ^ Math.imul(salt >>> 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (Math.imul(x | 0, 0x85ebca6b) >>> 0), 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h ^ (Math.imul(y | 0, 0x27d4eb2f) >>> 0), 0x165667b1) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministic uniform float in [0, 1) for global coordinates (x, y).
 */
export function hashCoords01(
  seed: number,
  x: number,
  y: number,
  salt: number
): number {
  return hashCoords32(seed, x, y, salt) / 4294967296;
}
