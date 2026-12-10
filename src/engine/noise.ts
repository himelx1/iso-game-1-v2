import { createPrng } from './seed';

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

const GRAD2: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * Deterministic 2D Simplex Noise generator seeded by a 32-bit integer.
 */
export class SimplexNoise2D {
  private readonly perm: Uint8Array;
  private readonly permMod8: Uint8Array;

  constructor(seed: number) {
    const rng = createPrng(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      p[i] = i;
    }
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    this.perm = new Uint8Array(512);
    this.permMod8 = new Uint8Array(512);
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
      this.permMod8[i] = this.perm[i] & 7;
    }
  }

  /**
   * Returns deterministic 2D simplex noise approximately in [-1, 1].
   */
  sample(xin: number, yin: number): number {
    let n0 = 0;
    let n1 = 0;
    let n2 = 0;

    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const X0 = i - t;
    const Y0 = j - t;
    const x0 = xin - X0;
    const y0 = yin - Y0;

    let i1: number;
    let j1: number;
    if (x0 > y0) {
      i1 = 1;
      j1 = 0;
    } else {
      i1 = 0;
      j1 = 1;
    }

    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;

    const ii = ((i % 256) + 256) % 256;
    const jj = ((j % 256) + 256) % 256;

    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 >= 0) {
      t0 *= t0;
      const g = GRAD2[this.permMod8[ii + this.perm[jj]]];
      n0 = t0 * t0 * (g[0] * x0 + g[1] * y0);
    }

    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 >= 0) {
      t1 *= t1;
      const g = GRAD2[this.permMod8[ii + i1 + this.perm[jj + j1]]];
      n1 = t1 * t1 * (g[0] * x1 + g[1] * y1);
    }

    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 >= 0) {
      t2 *= t2;
      const g = GRAD2[this.permMod8[ii + 1 + this.perm[jj + 1]]];
      n2 = t2 * t2 * (g[0] * x2 + g[1] * y2);
    }

    return 70 * (n0 + n1 + n2);
  }
}

export interface FbmOptions {
  octaves: number;
  frequency: number;
  lacunarity: number;
  persistence: number;
}

/**
 * Evaluates normalized [0, 1] Fractal Brownian Motion using a SimplexNoise2D instance.
 */
export function sampleFbmNormalized(
  noise: SimplexNoise2D,
  x: number,
  y: number,
  opts: FbmOptions
): number {
  let amplitude = 1;
  let frequency = opts.frequency;
  let sum = 0;
  let maxAmplitude = 0;

  for (let o = 0; o < opts.octaves; o++) {
    sum += noise.sample(x * frequency, y * frequency) * amplitude;
    maxAmplitude += amplitude;
    amplitude *= opts.persistence;
    frequency *= opts.lacunarity;
  }

  const normalized = sum / maxAmplitude; // ~[-1, 1]
  return Math.max(0, Math.min(1, normalized * 0.5 + 0.5));
}
