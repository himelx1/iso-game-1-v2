import {
  Biome,
  CURRENT_WORLD_GEN_VERSION,
  WorldGenVersion,
} from '../types/world';
import { sampleFbmNormalized, SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed, hashCoords01 } from './seed';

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

// Bounded spatial cell parameters for deterministic organic sub-patches.
// Anchor stays in [6, 15] and max reach is 6, so every cluster stays strictly
// within its 22x22 cell ([0, 21]) and can freely straddle 32x32 chunk borders
// without colliding with clusters from neighboring cells.
const PATCH_CELL_SIZE = 22;
const PATCH_ANCHOR_MARGIN = 6;
const PATCH_MAX_REACH = 6;
const PATCH_SPAWN_CHANCE = 0.58;
const GRASS_POCKET_MIN = 5;
const GRASS_POCKET_MAX = 30;
const DESERT_POCKET_MIN = 5;
const DESERT_POCKET_MAX = 25;
const PATCH_CACHE_LIMIT = 1024;

const PATCH_ANCHOR_X_SALT = 0x41c64e6d;
const PATCH_ANCHOR_Y_SALT = 0x3039a1b7;
const PATCH_SPAWN_SALT = 0x5d2e9c13;
const PATCH_BIOME_SALT = 0x6f8b3d41;
const PATCH_SIZE_SALT = 0x7a9c5e29;
const PATCH_GROWTH_SALT = 0x8b1d7f35;

const PATCH_ORTHO_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

interface PatchCellData {
  anchorTerritory: Biome;
  patchBiome: Biome;
  localTileIndices: Set<number>;
}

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
 *   domain-warped Simplex noise fields (temperature, moisture, and rocky formation) plus
 *   seeded organic sub-patch pockets inside Grass and Desert territories.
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

  // Deterministic bounded cache for computed 22x22 sub-patch cells
  private readonly patchCellCache = new Map<string, PatchCellData | null>();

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

  private rawTerritoryAt(worldX: number, worldY: number): Biome {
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
   * Returns the main smoothed biome territory at global coordinates (before sub-patches).
   */
  getTerritoryAt(worldX: number, worldY: number): Biome {
    const center = this.rawTerritoryAt(worldX, worldY);
    if (this.worldGenVersion === 1) {
      return center;
    }

    const n = this.rawTerritoryAt(worldX, worldY - 1);
    const s = this.rawTerritoryAt(worldX, worldY + 1);
    const w = this.rawTerritoryAt(worldX - 1, worldY);
    const e = this.rawTerritoryAt(worldX + 1, worldY);
    return this.resolveSmoothedBiome(center, n, s, w, e);
  }

  /**
   * Generates or retrieves the deterministic organic sub-patch cluster for a 22x22 cell.
   * - Inside Grass territory: Desert or Stone pockets (5..30 tiles), never Snow.
   * - Inside Desert territory: Grass or Stone pockets (5..25 tiles), never Snow.
   * - Inside Snow or Stone territory: never generates sub-patches.
   */
  private getPatchForCell(cellX: number, cellY: number): PatchCellData | null {
    const key = `${cellX},${cellY}`;
    if (this.patchCellCache.has(key)) {
      return this.patchCellCache.get(key) ?? null;
    }

    const span = PATCH_CELL_SIZE - PATCH_ANCHOR_MARGIN * 2;
    const cellOriginX = cellX * PATCH_CELL_SIZE;
    const cellOriginY = cellY * PATCH_CELL_SIZE;
    const ax =
      cellOriginX +
      PATCH_ANCHOR_MARGIN +
      Math.floor(
        hashCoords01(this.worldSeed, cellX, cellY, PATCH_ANCHOR_X_SALT) * span
      );
    const ay =
      cellOriginY +
      PATCH_ANCHOR_MARGIN +
      Math.floor(
        hashCoords01(this.worldSeed, cellX, cellY, PATCH_ANCHOR_Y_SALT) * span
      );

    const anchorTerritory = this.getTerritoryAt(ax, ay);
    let result: PatchCellData | null = null;

    if (
      (anchorTerritory === Biome.Grass || anchorTerritory === Biome.Desert) &&
      hashCoords01(this.worldSeed, cellX, cellY, PATCH_SPAWN_SALT) <
        PATCH_SPAWN_CHANCE
    ) {
      const biomeRoll = hashCoords01(
        this.worldSeed,
        cellX,
        cellY,
        PATCH_BIOME_SALT
      );
      const patchBiome =
        anchorTerritory === Biome.Grass
          ? biomeRoll < 0.5
            ? Biome.Desert
            : Biome.Stone
          : biomeRoll < 0.5
          ? Biome.Grass
          : Biome.Stone;

      const minSize =
        anchorTerritory === Biome.Grass ? GRASS_POCKET_MIN : DESERT_POCKET_MIN;
      const maxSize =
        anchorTerritory === Biome.Grass ? GRASS_POCKET_MAX : DESERT_POCKET_MAX;
      const sizeRoll = hashCoords01(
        this.worldSeed,
        cellX,
        cellY,
        PATCH_SIZE_SALT
      );
      const targetSize =
        minSize + Math.floor(sizeRoll * (maxSize - minSize + 1));

      // Seeded organic 4-connected cluster growth strictly inside [ax-6..ax+6, ay-6..ay+6]
      // and strictly confined to matching territory tiles
      const visited = new Set<number>();
      const localTileIndices = new Set<number>();
      const frontier: Array<{ wx: number; wy: number; score: number }> = [];

      const startLocalIdx = (ay - cellOriginY) * PATCH_CELL_SIZE + (ax - cellOriginX);
      visited.add(startLocalIdx);
      localTileIndices.add(startLocalIdx);

      const pushNeighbors = (px: number, py: number) => {
        for (const [dx, dy] of PATCH_ORTHO_DIRS) {
          const nx = px + dx;
          const ny = py + dy;
          if (
            Math.abs(nx - ax) > PATCH_MAX_REACH ||
            Math.abs(ny - ay) > PATCH_MAX_REACH
          ) {
            continue;
          }
          const lIdx = (ny - cellOriginY) * PATCH_CELL_SIZE + (nx - cellOriginX);
          if (visited.has(lIdx)) continue;
          visited.add(lIdx);

          if (this.getTerritoryAt(nx, ny) !== anchorTerritory) {
            continue;
          }

          const dist = Math.hypot(nx - ax, ny - ay);
          const score =
            hashCoords01(this.worldSeed, nx, ny, PATCH_GROWTH_SALT) +
            dist * 0.14;
          frontier.push({ wx: nx, wy: ny, score });
        }
      };

      pushNeighbors(ax, ay);

      while (localTileIndices.size < targetSize && frontier.length > 0) {
        let bestIdx = 0;
        for (let i = 1; i < frontier.length; i++) {
          if (frontier[i].score < frontier[bestIdx].score) {
            bestIdx = i;
          }
        }
        const picked = frontier[bestIdx];
        frontier[bestIdx] = frontier[frontier.length - 1];
        frontier.pop();

        const lIdx =
          (picked.wy - cellOriginY) * PATCH_CELL_SIZE +
          (picked.wx - cellOriginX);
        localTileIndices.add(lIdx);
        pushNeighbors(picked.wx, picked.wy);
      }

      if (localTileIndices.size >= minSize) {
        result = {
          anchorTerritory,
          patchBiome,
          localTileIndices,
        };
      }
    }

    if (this.patchCellCache.size >= PATCH_CACHE_LIMIT) {
      const oldestKey = this.patchCellCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.patchCellCache.delete(oldestKey);
      }
    }
    this.patchCellCache.set(key, result);
    return result;
  }

  /**
   * Pure deterministic final tile biome lookup at global coordinates (worldX, worldY),
   * resolving territory first and then seeded organic sub-patches.
   */
  getBiomeAt(worldX: number, worldY: number): Biome {
    const territory = this.getTerritoryAt(worldX, worldY);
    if (
      this.worldGenVersion === 1 ||
      (territory !== Biome.Grass && territory !== Biome.Desert)
    ) {
      return territory;
    }

    const cellX = Math.floor(worldX / PATCH_CELL_SIZE);
    const cellY = Math.floor(worldY / PATCH_CELL_SIZE);
    const patch = this.getPatchForCell(cellX, cellY);
    if (patch && patch.anchorTerritory === territory) {
      const lx = worldX - cellX * PATCH_CELL_SIZE;
      const ly = worldY - cellY * PATCH_CELL_SIZE;
      if (patch.localTileIndices.has(ly * PATCH_CELL_SIZE + lx)) {
        return patch.patchBiome;
      }
    }

    return territory;
  }

  /**
   * Fills a width x height Uint8Array with final resolved tile biomes starting at
   * (originX, originY), producing bit-for-bit identical output to getBiomeAt().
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
          out[rowOffset + x] = this.rawTerritoryAt(originX + x, wy);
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
        raw[rowOffset + px] = this.rawTerritoryAt(originX + px - 1, wy);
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

    if (width <= 0 || height <= 0) {
      return;
    }

    // Apply seeded organic sub-patches across overlapping 22x22 cells
    const minCellX = Math.floor(originX / PATCH_CELL_SIZE);
    const maxCellX = Math.floor((originX + width - 1) / PATCH_CELL_SIZE);
    const minCellY = Math.floor(originY / PATCH_CELL_SIZE);
    const maxCellY = Math.floor((originY + height - 1) / PATCH_CELL_SIZE);

    for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
      const cellOriginY = cellY * PATCH_CELL_SIZE;
      for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
        const patch = this.getPatchForCell(cellX, cellY);
        if (!patch) continue;

        const cellOriginX = cellX * PATCH_CELL_SIZE;
        for (const lIdx of patch.localTileIndices) {
          const lx = lIdx % PATCH_CELL_SIZE;
          const ly = (lIdx / PATCH_CELL_SIZE) | 0;
          const wx = cellOriginX + lx;
          const wy = cellOriginY + ly;
          const gx = wx - originX;
          const gy = wy - originY;
          if (gx < 0 || gx >= width || gy < 0 || gy >= height) {
            continue;
          }
          const outIdx = gy * width + gx;
          if (out[outIdx] === patch.anchorTerritory) {
            out[outIdx] = patch.patchBiome;
          }
        }
      }
    }
  }
}
