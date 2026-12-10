import {
  Elevation,
  MAX_ELEVATION,
  MIN_ELEVATION,
  SEA_LEVEL,
} from '../types/world';
import { sampleFbmNormalized, SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed } from './seed';

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Layer 1: Deterministic Multi-Stack Elevation & Sea Level generator (-6..+6).
 * - Macro Height Profile (`macroNoise(x, y)`) mapped cleanly into stepped regions:
 *   0.00 <= macro < 0.28 : Underwater basin (baseHeight -5 to -1)
 *   0.28 <= macro < 0.65 : Lowland plains & hills (baseHeight 0 to 2)
 *   0.65 <= macro < 0.85 : Mid plateaus (baseHeight 2 to 4)
 *   0.85 <= macro <= 1.00: High mountain ridges (baseHeight 4 to 6)
 * - Micro Detail Noise (`detailNoise(x, y)`): 4-octave fBm detail blended smoothly
 *   so adjacent tiles form walkable +/-1 step ramps.
 * - Sea Level = 0: groundHeight < 0 is water, groundHeight >= 0 is land.
 */
export class ElevationGenerator {
  private readonly macroNoise: SimplexNoise2D;
  private readonly detailNoise: SimplexNoise2D;
  private readonly warpXNoise: SimplexNoise2D;
  private readonly warpYNoise: SimplexNoise2D;
  private readonly offsetX: number;
  private readonly offsetY: number;

  constructor(worldSeed: number) {
    this.macroNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x61b2c3d4));
    this.detailNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x73e4f5a6));
    this.warpXNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x8596a7b8));
    this.warpYNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x97a8b9ca));
    const offsetRng = createPrng(deriveStreamSeed(worldSeed, 0xa1b2c3d5));
    this.offsetX = (offsetRng() - 0.5) * 8192;
    this.offsetY = (offsetRng() - 0.5) * 8192;
  }

  /**
   * Low-frequency domain-warped macro noise in [0, 1].
   */
  sampleMacroNoise(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;

    const warpX = this.warpXNoise.sample(sx * 0.0022, sy * 0.0022) * 26;
    const warpY = this.warpYNoise.sample(sx * 0.0022, sy * 0.0022) * 26;

    const raw = sampleFbmNormalized(this.macroNoise, sx + warpX, sy + warpY, {
      octaves: 2,
      frequency: 0.0034,
      lacunarity: 2.0,
      persistence: 0.35,
    });

    return clamp((raw - 0.5) * 1.62 + 0.5, 0, 1);
  }

  /**
   * 4-octave fBm detail noise in [-1, 1] used to add natural multi-stack relief.
   */
  sampleDetailNoise(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const raw = sampleFbmNormalized(this.detailNoise, sx, sy, {
      octaves: 4,
      frequency: 0.015,
      lacunarity: 2.0,
      persistence: 0.44,
    });
    // Map centered around 0 in [-1, 1]
    return clamp((raw - 0.5) * 2.25, -1, 1);
  }

  /**
   * Maps macroNoise in [0, 1] onto the multi-stack stepped height profile (-5.3..+5.65)
   * with smooth transitions across band boundaries so adjacent tiles step by +/-1.
   */
  private macroToBaseHeight(macro: number): number {
    if (macro < 0.28) {
      // Underwater basin: -5.3 to -0.45 (allows detail down to -6)
      const t = macro / 0.28;
      if (t < 0.25) {
        return -5.3 + smoothstep(t / 0.25) * 1.1;
      }
      if (t < 0.55) {
        return -4.2 + smoothstep((t - 0.25) / 0.3) * 1.7;
      }
      if (t < 0.8) {
        return -2.5 + smoothstep((t - 0.55) / 0.25) * 1.2;
      }
      return -1.3 + smoothstep((t - 0.8) / 0.2) * 0.85;
    }
    if (macro < 0.65) {
      // Lowland plains & hills: 0 to 2
      const t = (macro - 0.28) / 0.37;
      if (t < 0.4) {
        return -0.45 + smoothstep(t / 0.4) * 0.65;
      }
      if (t < 0.72) {
        return 0.2 + smoothstep((t - 0.4) / 0.32) * 0.85;
      }
      return 1.05 + smoothstep((t - 0.72) / 0.28) * 1.05;
    }
    if (macro < 0.85) {
      // Mid plateaus: 2 to 4
      const t = (macro - 0.65) / 0.2;
      if (t < 0.55) {
        return 2.1 + smoothstep(t / 0.55) * 0.95;
      }
      return 3.05 + smoothstep((t - 0.55) / 0.45) * 0.9;
    }
    // High mountain ridges: 4 to 6
    const t = (macro - 0.85) / 0.15;
    if (t < 0.55) {
      return 3.95 + smoothstep(t / 0.55) * 0.95;
    }
    return 4.9 + smoothstep((t - 0.55) / 0.45) * 0.75;
  }

  private rawElevationAt(worldX: number, worldY: number): Elevation {
    const macro = this.sampleMacroNoise(worldX, worldY);
    const baseHeight = this.macroToBaseHeight(macro);
    const detail = this.sampleDetailNoise(worldX, worldY);
    const height = Math.round(baseHeight + detail * 0.82);
    return clamp(height, MIN_ELEVATION, MAX_ELEVATION);
  }

  private resolveCoherentElevation(
    center: number,
    n: number,
    s: number,
    w: number,
    e: number
  ): Elevation {
    let resolved = center;

    // Eliminate isolated 1-tile spikes
    if (resolved > n && resolved > s && resolved > w && resolved > e) {
      resolved = Math.max(n, s, w, e);
    } else if (resolved < n && resolved < s && resolved < w && resolved < e) {
      // Eliminate isolated 1-tile pits
      resolved = Math.min(n, s, w, e);
    } else if (
      (n < resolved && s < resolved) ||
      (w < resolved && e < resolved)
    ) {
      const lowerNeighbors =
        (n < resolved ? 1 : 0) +
        (s < resolved ? 1 : 0) +
        (w < resolved ? 1 : 0) +
        (e < resolved ? 1 : 0);
      if (lowerNeighbors >= 3) {
        resolved = resolved - 1;
      }
    }

    // Clamp steep >1 steps toward neighbor median so A* can climb/descend naturally
    const maxN = Math.max(n, s, w, e);
    const minN = Math.min(n, s, w, e);
    if (resolved - minN > 1 && maxN - minN <= 1) {
      resolved = minN + 1;
    } else if (maxN - resolved > 1 && maxN - minN <= 1) {
      resolved = maxN - 1;
    }

    return clamp(resolved, MIN_ELEVATION, MAX_ELEVATION);
  }

  /**
   * Pure deterministic groundHeight lookup in [MIN_ELEVATION, MAX_ELEVATION] (-4..5).
   * Values < 0 are underwater; values >= 0 are land.
   */
  getElevationAt(worldX: number, worldY: number): Elevation {
    const center = this.rawElevationAt(worldX, worldY);
    const n = this.rawElevationAt(worldX, worldY - 1);
    const s = this.rawElevationAt(worldX, worldY + 1);
    const w = this.rawElevationAt(worldX - 1, worldY);
    const e = this.rawElevationAt(worldX + 1, worldY);
    return this.resolveCoherentElevation(center, n, s, w, e);
  }

  isWaterAt(worldX: number, worldY: number): boolean {
    return this.getElevationAt(worldX, worldY) < SEA_LEVEL;
  }

  /**
   * Fills a width x height Int8Array with groundHeight values starting at (originX, originY),
   * bit-for-bit identical to getElevationAt().
   */
  fillElevationGrid(
    originX: number,
    originY: number,
    width: number,
    height: number,
    out: Int8Array
  ): void {
    const padW = width + 2;
    const padH = height + 2;
    const raw = new Int8Array(padW * padH);

    for (let py = 0; py < padH; py++) {
      const wy = originY + py - 1;
      const rowOffset = py * padW;
      for (let px = 0; px < padW; px++) {
        raw[rowOffset + px] = this.rawElevationAt(originX + px - 1, wy);
      }
    }

    for (let y = 0; y < height; y++) {
      const py = y + 1;
      const rawRow = py * padW;
      const outRow = y * width;
      for (let x = 0; x < width; x++) {
        const px = x + 1;
        const rIdx = rawRow + px;
        out[outRow + x] = this.resolveCoherentElevation(
          raw[rIdx],
          raw[rIdx - padW],
          raw[rIdx + padW],
          raw[rIdx - 1],
          raw[rIdx + 1]
        );
      }
    }
  }
}
