import {
  Biome,
  CURRENT_WORLD_GEN_VERSION,
  WorldGenVersion,
} from '../types/world';
import { sampleFbmNormalized, SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed } from './seed';

export interface BiomeThresholds {
  /** Cold threshold below which snow forms (temperature < snowThreshold). */
  snowThreshold: number;
  /** Moisture threshold above which warm regions become grass instead of desert. */
  grassMoistureThreshold: number;
  /** Rocky threshold above which connected stone formations emerge. */
  stoneRockinessThreshold: number;
}

export const DEFAULT_BIOME_THRESHOLDS: BiomeThresholds = {
  snowThreshold: 0.37,
  grassMoistureThreshold: 0.47,
  stoneRockinessThreshold: 0.65,
};

interface WarpedNoiseField {
  primary: SimplexNoise2D;
  warpX: SimplexNoise2D;
  warpY: SimplexNoise2D;
  offsetX: number;
  offsetY: number;
  frequency: number;
  warpFrequency: number;
  warpStrength: number;
}

function createWarpedField(
  worldSeed: number,
  primarySalt: number,
  warpXSalt: number,
  warpYSalt: number,
  offsetSalt: number,
  frequency: number,
  warpFrequency: number,
  warpStrength: number
): WarpedNoiseField {
  const offsetRng = createPrng(deriveStreamSeed(worldSeed, offsetSalt));
  return {
    primary: new SimplexNoise2D(deriveStreamSeed(worldSeed, primarySalt)),
    warpX: new SimplexNoise2D(deriveStreamSeed(worldSeed, warpXSalt)),
    warpY: new SimplexNoise2D(deriveStreamSeed(worldSeed, warpYSalt)),
    offsetX: (offsetRng() - 0.5) * 8192,
    offsetY: (offsetRng() - 0.5) * 8192,
    frequency,
    warpFrequency,
    warpStrength,
  };
}

function sampleWarpedField(
  field: WarpedNoiseField,
  worldX: number,
  worldY: number
): number {
  const sx = worldX + field.offsetX;
  const sy = worldY + field.offsetY;
  const dx =
    field.warpX.sample(sx * field.warpFrequency, sy * field.warpFrequency) *
    field.warpStrength;
  const dy =
    field.warpY.sample(sx * field.warpFrequency, sy * field.warpFrequency) *
    field.warpStrength;

  return sampleFbmNormalized(field.primary, sx + dx, sy + dy, {
    octaves: 2,
    frequency: field.frequency,
    lacunarity: 2.0,
    persistence: 0.22,
  });
}

/**
 * Independent deterministic biome generator.
 * - worldGenVersion = 1: Legacy 2-biome (Grass, Snow) generator preserved for older saved worlds.
 * - worldGenVersion = 2: 4-biome (Grass, Snow, Desert, Stone) generator using three large-scale
 *   domain-warped Simplex noise fields (temperature, moisture, and rocky formation) evaluated
 *   purely from global world coordinates.
 */
export class BiomeGenerator {
  readonly worldSeed: number;
  readonly worldGenVersion: WorldGenVersion;
  readonly thresholds: BiomeThresholds;

  // Legacy v1 field (preserved identically for v1 saved worlds)
  private readonly legacyField: WarpedNoiseField;

  // v2 4-biome climate + rocky formation fields
  private readonly temperatureField: WarpedNoiseField;
  private readonly moistureField: WarpedNoiseField;
  private readonly rockinessField: WarpedNoiseField;

  constructor(
    worldSeed: number,
    worldGenVersion: WorldGenVersion = CURRENT_WORLD_GEN_VERSION,
    thresholds: BiomeThresholds = DEFAULT_BIOME_THRESHOLDS
  ) {
    this.worldSeed = worldSeed;
    this.worldGenVersion = worldGenVersion;
    this.thresholds = thresholds;

    this.legacyField = createWarpedField(
      worldSeed,
      0x11a3b7c1,
      0x29f4d8e3,
      0x47c2a195,
      0x55d19e03,
      0.0022,
      0.0018,
      26
    );

    this.temperatureField = createWarpedField(
      worldSeed,
      0x11a3b7c1,
      0x29f4d8e3,
      0x47c2a195,
      0x55d19e03,
      0.0032,
      0.0022,
      24
    );

    this.moistureField = createWarpedField(
      worldSeed,
      0x33c5d9e7,
      0x61b2c4d9,
      0x79e1a3b5,
      0x91f3b7c5,
      0.0034,
      0.0022,
      24
    );

    this.rockinessField = createWarpedField(
      worldSeed,
      0x55e7f1a9,
      0x83d4e5f7,
      0x9b12c3d5,
      0xb7e9a1c3,
      0.0036,
      0.0022,
      24
    );
  }

  /**
   * Samples the continuous legacy biome field in [0, 1] at global tile coordinates.
   */
  sampleField(worldX: number, worldY: number): number {
    return sampleWarpedField(this.legacyField, worldX, worldY);
  }

  sampleTemperature(worldX: number, worldY: number): number {
    return sampleWarpedField(this.temperatureField, worldX, worldY);
  }

  sampleMoisture(worldX: number, worldY: number): number {
    return sampleWarpedField(this.moistureField, worldX, worldY);
  }

  sampleRockiness(worldX: number, worldY: number): number {
    return sampleWarpedField(this.rockinessField, worldX, worldY);
  }

  private rawBiomeAt(worldX: number, worldY: number): Biome {
    if (this.worldGenVersion === 1) {
      return this.sampleField(worldX, worldY) >= 0.5 ? Biome.Snow : Biome.Grass;
    }

    // Rocky formations form connected stone regions across the landscape
    const rockiness = this.sampleRockiness(worldX, worldY);
    if (rockiness >= this.thresholds.stoneRockinessThreshold) {
      return Biome.Stone;
    }

    // Cold climate regions produce snow
    const temperature = this.sampleTemperature(worldX, worldY);
    if (temperature < this.thresholds.snowThreshold) {
      return Biome.Snow;
    }

    // Warm regions split by moisture between grass (moist) and desert (dry)
    const moisture = this.sampleMoisture(worldX, worldY);
    return moisture < this.thresholds.grassMoistureThreshold
      ? Biome.Desert
      : Biome.Grass;
  }

  private resolveSmoothedBiome(
    center: Biome,
    n: Biome,
    s: Biome,
    w: Biome,
    e: Biome
  ): Biome {
    if (center === n || center === s || center === w || center === e) {
      return center;
    }
    // Isolated 1-tile speck: adopt majority orthogonal neighbor deterministically
    if (n === s || n === w || n === e) return n;
    if (s === w || s === e) return s;
    if (w === e) return w;
    return n;
  }

  /**
   * Pure deterministic biome lookup at global coordinates (worldX, worldY).
   * Eliminates rare 1-tile contour specks deterministically across chunk borders.
   */
  getBiomeAt(worldX: number, worldY: number): Biome {
    const center = this.rawBiomeAt(worldX, worldY);
    if (this.worldGenVersion === 1) {
      return center;
    }

    const n = this.rawBiomeAt(worldX, worldY - 1);
    const s = this.rawBiomeAt(worldX, worldY + 1);
    const w = this.rawBiomeAt(worldX - 1, worldY);
    const e = this.rawBiomeAt(worldX + 1, worldY);
    return this.resolveSmoothedBiome(center, n, s, w, e);
  }

  /**
   * Fills a width x height Uint8Array with biomes starting at (originX, originY),
   * caching raw biome samples across a 1-tile border so output is bit-for-bit
   * identical to getBiomeAt().
   */
  fillBiomeGrid(
    originX: number,
    originY: number,
    width: number,
    height: number,
    out: Uint8Array
  ): void {
    if (this.worldGenVersion === 1) {
      for (let y = 0; y < height; y++) {
        const wy = originY + y;
        const rowOffset = y * width;
        for (let x = 0; x < width; x++) {
          out[rowOffset + x] = this.rawBiomeAt(originX + x, wy);
        }
      }
      return;
    }

    const padW = width + 2;
    const padH = height + 2;
    const raw = new Uint8Array(padW * padH);

    for (let py = 0; py < padH; py++) {
      const wy = originY + py - 1;
      const rowOffset = py * padW;
      for (let px = 0; px < padW; px++) {
        raw[rowOffset + px] = this.rawBiomeAt(originX + px - 1, wy);
      }
    }

    for (let y = 0; y < height; y++) {
      const py = y + 1;
      const rawRow = py * padW;
      const outRow = y * width;
      for (let x = 0; x < width; x++) {
        const px = x + 1;
        const rIdx = rawRow + px;
        out[outRow + x] = this.resolveSmoothedBiome(
          raw[rIdx] as Biome,
          raw[rIdx - padW] as Biome,
          raw[rIdx + padW] as Biome,
          raw[rIdx - 1] as Biome,
          raw[rIdx + 1] as Biome
        );
      }
    }
  }
}
