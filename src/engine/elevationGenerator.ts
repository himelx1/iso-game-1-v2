import { Elevation } from '../types/world';
import { sampleFbmNormalized, SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed } from './seed';

export interface ElevationThresholds {
  lowThreshold: number;
  highThreshold: number;
}

export const DEFAULT_ELEVATION_THRESHOLDS: ElevationThresholds = {
  lowThreshold: 0.48,
  highThreshold: 0.63,
};

/**
 * Independent deterministic terrain height-map generator producing broad flat
 * lowlands, extended mid-level terraces, and wide upper plateaus across three
 * elevation levels (0, 1, 2) with long level stretches and gradual transitions.
 */
export class ElevationGenerator {
  private readonly macroNoise: SimplexNoise2D;
  private readonly contourNoise: SimplexNoise2D;
  private readonly warpXNoise: SimplexNoise2D;
  private readonly warpYNoise: SimplexNoise2D;
  private readonly thresholds: ElevationThresholds;
  private readonly offsetX: number;
  private readonly offsetY: number;

  constructor(
    worldSeed: number,
    thresholds: ElevationThresholds = DEFAULT_ELEVATION_THRESHOLDS
  ) {
    this.macroNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x61b2c3d4));
    this.contourNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x73e4f5a6));
    this.warpXNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x8596a7b8));
    this.warpYNoise = new SimplexNoise2D(deriveStreamSeed(worldSeed, 0x97a8b9ca));
    const offsetRng = createPrng(deriveStreamSeed(worldSeed, 0xa1b2c3d5));
    this.offsetX = (offsetRng() - 0.5) * 8192;
    this.offsetY = (offsetRng() - 0.5) * 8192;
    this.thresholds = thresholds;
  }

  /**
   * Evaluates raw normalized elevation in [0, 1] at global coordinates (worldX, worldY).
   */
  sampleNormalizedHeight(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    // Long-wavelength domain warping keeps plateau boundaries organic without craters
    const warpX = this.warpXNoise.sample(sx * 0.0028, sy * 0.0028) * 16;
    const warpY = this.warpYNoise.sample(sx * 0.0028, sy * 0.0028) * 16;

    const wx = sx + warpX;
    const wy = sy + warpY;

    // Broad macro frequency produces 80-160+ tile stretches of level ground
    const macro = sampleFbmNormalized(this.macroNoise, wx, wy, {
      octaves: 2,
      frequency: 0.0036,
      lacunarity: 2.0,
      persistence: 0.25,
    });

    // Subtle gentle contour variation without noisy hills or craters
    const contour = sampleFbmNormalized(this.contourNoise, wx, wy, {
      octaves: 1,
      frequency: 0.0085,
      lacunarity: 2.0,
      persistence: 0.5,
    });

    return macro * 0.93 + contour * 0.07;
  }

  private rawElevationAt(worldX: number, worldY: number): Elevation {
    const h = this.sampleNormalizedHeight(worldX, worldY);
    if (h < this.thresholds.lowThreshold) {
      return 0;
    }
    if (h < this.thresholds.highThreshold) {
      return 1;
    }
    return 2;
  }

  /**
   * Pure deterministic elevation lookup with local coherence smoothing so isolated
   * one-tile spikes, pits, or narrow fingers are removed regardless of chunk order.
   */
  getElevationAt(worldX: number, worldY: number): Elevation {
    const center = this.rawElevationAt(worldX, worldY);
    const n = this.rawElevationAt(worldX, worldY - 1);
    const s = this.rawElevationAt(worldX, worldY + 1);
    const w = this.rawElevationAt(worldX - 1, worldY);
    const e = this.rawElevationAt(worldX + 1, worldY);

    // Eliminate isolated 1-tile spikes
    if (center > n && center > s && center > w && center > e) {
      return Math.max(n, s, w, e) as Elevation;
    }

    // Eliminate isolated 1-tile pits
    if (center < n && center < s && center < w && center < e) {
      return Math.min(n, s, w, e) as Elevation;
    }

    // Smooth single-tile-wide narrow fingers
    if (center > 0 && ((n < center && s < center) || (w < center && e < center))) {
      const lowerNeighbors =
        (n < center ? 1 : 0) +
        (s < center ? 1 : 0) +
        (w < center ? 1 : 0) +
        (e < center ? 1 : 0);
      if (lowerNeighbors >= 3) {
        return (center - 1) as Elevation;
      }
    }

    return center;
  }

  /**
   * Fills a width x height Uint8Array with elevations starting at (originX, originY),
   * caching raw height samples across the 1-tile padding border so output is
   * bit-for-bit identical to getElevationAt() at ~5x higher speed.
   */
  fillElevationGrid(
    originX: number,
    originY: number,
    width: number,
    height: number,
    out: Uint8Array
  ): void {
    const padW = width + 2;
    const padH = height + 2;
    const raw = new Uint8Array(padW * padH);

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
        const center = raw[rIdx];
        const n = raw[rIdx - padW];
        const s = raw[rIdx + padW];
        const w = raw[rIdx - 1];
        const e = raw[rIdx + 1];

        if (center > n && center > s && center > w && center > e) {
          out[outRow + x] = Math.max(n, s, w, e);
        } else if (center < n && center < s && center < w && center < e) {
          out[outRow + x] = Math.min(n, s, w, e);
        } else if (
          center > 0 &&
          ((n < center && s < center) || (w < center && e < center))
        ) {
          const lowerNeighbors =
            (n < center ? 1 : 0) +
            (s < center ? 1 : 0) +
            (w < center ? 1 : 0) +
            (e < center ? 1 : 0);
          out[outRow + x] = lowerNeighbors >= 3 ? center - 1 : center;
        } else {
          out[outRow + x] = center;
        }
      }
    }
  }
}
