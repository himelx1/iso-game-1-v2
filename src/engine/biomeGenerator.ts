import {
  Biome,
  CURRENT_WORLD_GEN_VERSION,
  Elevation,
  SEA_LEVEL,
  WorldGenVersion,
} from '../types/world';
import { ElevationGenerator } from './elevationGenerator';
import { sampleFbmNormalized, SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed, hashCoords01 } from './seed';

export interface BiomeThresholds {
  /** Cold threshold below which snow forms (temperature < snowTempThreshold). */
  snowTempThreshold: number;
  /** Hot temperature threshold above which desert forms on 0 <= z <= 3 (temperature > desertTempThreshold). */
  desertTempThreshold: number;
  /** Minimum temperature inside Normal Grass required to allow small desert sub-patches. */
  desertPatchMinTemp: number;
  /** Max temperature at which high peaks (z >= 5) can form snow inside temperate grass. */
  temperatePeakSnowMaxTemp: number;
}

export const DEFAULT_BIOME_THRESHOLDS: BiomeThresholds = {
  snowTempThreshold: 0.30,
  desertTempThreshold: 0.68,
  desertPatchMinTemp: 0.52,
  temperatePeakSnowMaxTemp: 0.60,
};

// Bounded spatial cell parameters for deterministic organic sub-patches (5-25 tiles).
// Anchor stays in [6, 15] and max reach is 6, so every cluster stays strictly
// within its 22x22 cell ([0, 21]) and can freely straddle 32x32 chunk borders
// without colliding with clusters from neighboring cells.
const PATCH_CELL_SIZE = 22;
const PATCH_ANCHOR_MARGIN = 6;
const PATCH_MAX_REACH = 6;
const PATCH_SPAWN_CHANCE = 0.40;
const SUB_PATCH_MIN = 5;
const SUB_PATCH_MAX = 25;
const PATCH_CACHE_LIMIT = 1024;

const PATCH_ANCHOR_X_SALT = 0x41c64e6d;
const PATCH_ANCHOR_Y_SALT = 0x3039a1b7;
const PATCH_SPAWN_SALT = 0x5d2e9c13;
const PATCH_SIZE_SALT = 0x7a9c5e29;
const PATCH_GROWTH_SALT = 0x8b1d7f35;

const PATCH_ORTHO_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const ALL_NEIGHBOR_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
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

function clamp01(val: number): number {
  return val < 0 ? 0 : val > 1 ? 1 : val;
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
  worldY: number,
  contrast = 1.65
): number {
  const sx = worldX + field.offsetX;
  const sy = worldY + field.offsetY;
  const dx =
    field.warpX.sample(sx * field.warpFrequency, sy * field.warpFrequency) *
    field.warpStrength;
  const dy =
    field.warpY.sample(sx * field.warpFrequency, sy * field.warpFrequency) *
    field.warpStrength;

  const raw = sampleFbmNormalized(field.primary, sx + dx, sy + dy, {
    octaves: 2,
    frequency: field.frequency,
    lacunarity: 2.0,
    persistence: 0.22,
  });

  return clamp01((raw - 0.5) * contrast + 0.5);
}

/**
 * Layer 2: Deterministic 3-Land-Biome Generator (Grass, Snow, Desert) at 500-800 tile scale.
 * - Snow: temperature < 0.30, OR high peaks (groundHeight >= 5) inside temperate zones.
 * - Normal Grass: 0.30 <= temperature <= 0.68 buffer territory (always separates Snow and Desert).
 * - Desert: temperature > 0.68 on 0 <= groundHeight <= 3.
 * - Organic sub-patches (5-25 tiles) on flat lowlands (0 <= groundHeight <= 1):
 *   Grass -> Desert only when temperature > 0.52 (never near Snow);
 *   Desert -> Grass oases; Snow stays 100% pure; water tiles (groundHeight < 0) stay clear.
 */
export class BiomeGenerator {
  readonly worldSeed: number;
  readonly worldGenVersion: WorldGenVersion;
  readonly thresholds: BiomeThresholds;

  private readonly temperatureField: WarpedNoiseField;
  private readonly moistureField: WarpedNoiseField;
  private readonly elevationGen: ElevationGenerator;

  private readonly patchCellCache = new Map<string, PatchCellData | null>();

  constructor(
    worldSeed: number,
    worldGenVersion: WorldGenVersion = CURRENT_WORLD_GEN_VERSION,
    thresholds: BiomeThresholds = DEFAULT_BIOME_THRESHOLDS,
    elevationGen?: ElevationGenerator
  ) {
    this.worldSeed = worldSeed;
    this.worldGenVersion = worldGenVersion;
    this.thresholds = thresholds;
    this.elevationGen = elevationGen ?? new ElevationGenerator(worldSeed);

    // Low regional frequency (~0.00062) yields 500-800 tile climate territories
    this.temperatureField = createWarpedField(
      worldSeed,
      0x11a3b7c1,
      0x29f4d8e3,
      0x47c2a195,
      0x55d19e03,
      0.00062,
      0.00040,
      78
    );

    this.moistureField = createWarpedField(
      worldSeed,
      0x33c5d9e7,
      0x61b2c4d9,
      0x79e1a3b5,
      0x91f3b7c5,
      0.0012,
      0.0008,
      40
    );
  }

  sampleTemperature(worldX: number, worldY: number): number {
    return sampleWarpedField(this.temperatureField, worldX, worldY, 1.62);
  }

  sampleMoisture(worldX: number, worldY: number): number {
    return sampleWarpedField(this.moistureField, worldX, worldY, 1.65);
  }

  private classifyLandBiome(
    z: Elevation,
    temperature: number,
    _moisture: number
  ): Biome {
    if (z < SEA_LEVEL) {
      return Biome.Grass;
    }

    // 1. Snow Biome: cold regions (temp < 0.30) OR high peaks (z >= 5) inside temperate zones
    if (
      temperature < this.thresholds.snowTempThreshold ||
      (z >= 5 && temperature <= this.thresholds.temperatePeakSnowMaxTemp)
    ) {
      return Biome.Snow;
    }

    // 2. Desert Biome: hot/arid regions (temp > 0.68) on 0 <= z <= 3
    if (
      z >= 0 &&
      z <= 3 &&
      temperature > this.thresholds.desertTempThreshold
    ) {
      return Biome.Desert;
    }

    // 3. Normal Grass Biome: temperate buffer (0.30 <= temp <= 0.68) and hot high ridges (z >= 4)
    return Biome.Grass;
  }

  private rawTerritoryAt(worldX: number, worldY: number): Biome {
    const z = this.elevationGen.getElevationAt(worldX, worldY);
    if (z < SEA_LEVEL) {
      return Biome.Grass;
    }
    const temperature = this.sampleTemperature(worldX, worldY);
    const moisture = this.sampleMoisture(worldX, worldY);
    return this.classifyLandBiome(z, temperature, moisture);
  }

  private resolveSmoothedBiome(
    center: Biome,
    n: Biome,
    s: Biome,
    w: Biome,
    e: Biome
  ): Biome {
    let resolved = center;
    if (center !== n && center !== s && center !== w && center !== e) {
      if (n === s || n === w || n === e) resolved = n;
      else if (s === w || s === e) resolved = s;
      else if (w === e) resolved = w;
      else resolved = n;
    }

    // Hard climate buffer guardrail: Snow and Desert can never be cardinally adjacent
    if (
      resolved === Biome.Desert &&
      (n === Biome.Snow || s === Biome.Snow || w === Biome.Snow || e === Biome.Snow)
    ) {
      return Biome.Grass;
    }
    if (
      resolved === Biome.Snow &&
      (n === Biome.Desert || s === Biome.Desert || w === Biome.Desert || e === Biome.Desert)
    ) {
      return Biome.Grass;
    }

    return resolved;
  }

  /**
   * Returns the main smoothed biome territory at global coordinates (before sub-patches).
   */
  getTerritoryAt(worldX: number, worldY: number): Biome {
    const z = this.elevationGen.getElevationAt(worldX, worldY);
    if (z < SEA_LEVEL) {
      return Biome.Grass;
    }
    const center = this.rawTerritoryAt(worldX, worldY);
    const n = this.rawTerritoryAt(worldX, worldY - 1);
    const s = this.rawTerritoryAt(worldX, worldY + 1);
    const w = this.rawTerritoryAt(worldX - 1, worldY);
    const e = this.rawTerritoryAt(worldX + 1, worldY);
    return this.resolveSmoothedBiome(center, n, s, w, e);
  }

  private isNearSnowTerritory(worldX: number, worldY: number): boolean {
    for (const [dx, dy] of ALL_NEIGHBOR_DIRS) {
      if (this.getTerritoryAt(worldX + dx, worldY + dy) === Biome.Snow) {
        return true;
      }
    }
    return false;
  }

  /**
   * Generates or retrieves the deterministic organic sub-patch cluster for a 22x22 cell.
   * - Inside Grass territory: occasional Desert pockets (5-25 tiles) strictly where temp > 0.52 and never adjacent to Snow.
   * - Inside Desert territory: occasional Grass oases (5-25 tiles) on flat lowlands (0 <= z <= 1).
   * - Inside Snow territory: 100% Snow (never generates sub-patches).
   * - Never touches submerged tiles (z < 0).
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

    const az = this.elevationGen.getElevationAt(ax, ay);
    const anchorTerritory =
      az >= SEA_LEVEL && az <= 1 ? this.getTerritoryAt(ax, ay) : Biome.Snow;

    const anchorTempAllowed =
      anchorTerritory === Biome.Desert ||
      (anchorTerritory === Biome.Grass &&
        this.sampleTemperature(ax, ay) > this.thresholds.desertPatchMinTemp &&
        !this.isNearSnowTerritory(ax, ay));

    let result: PatchCellData | null = null;

    if (
      az >= SEA_LEVEL &&
      az <= 1 &&
      anchorTempAllowed &&
      (anchorTerritory === Biome.Grass || anchorTerritory === Biome.Desert) &&
      hashCoords01(this.worldSeed, cellX, cellY, PATCH_SPAWN_SALT) <
        PATCH_SPAWN_CHANCE
    ) {
      const patchBiome =
        anchorTerritory === Biome.Grass ? Biome.Desert : Biome.Grass;

      const sizeRoll = hashCoords01(
        this.worldSeed,
        cellX,
        cellY,
        PATCH_SIZE_SALT
      );
      const targetSize =
        SUB_PATCH_MIN +
        Math.floor(sizeRoll * (SUB_PATCH_MAX - SUB_PATCH_MIN + 1));

      const visited = new Set<number>();
      const localTileIndices = new Set<number>();
      const frontier: Array<{ wx: number; wy: number; score: number }> = [];

      const startLocalIdx =
        (ay - cellOriginY) * PATCH_CELL_SIZE + (ax - cellOriginX);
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
          const lIdx =
            (ny - cellOriginY) * PATCH_CELL_SIZE + (nx - cellOriginX);
          if (visited.has(lIdx)) continue;
          visited.add(lIdx);

          const nz = this.elevationGen.getElevationAt(nx, ny);
          if (nz < SEA_LEVEL || nz > 1) {
            continue;
          }
          if (this.getTerritoryAt(nx, ny) !== anchorTerritory) {
            continue;
          }
          if (
            patchBiome === Biome.Desert &&
            (this.sampleTemperature(nx, ny) <= this.thresholds.desertPatchMinTemp ||
              this.isNearSnowTerritory(nx, ny))
          ) {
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

      if (localTileIndices.size >= SUB_PATCH_MIN) {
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
   * Pure deterministic final tile biome lookup at global coordinates (worldX, worldY).
   * Returns land biome for groundHeight >= 0 (after smoothing + lowland sub-patches).
   */
  getBiomeAt(worldX: number, worldY: number): Biome {
    const z = this.elevationGen.getElevationAt(worldX, worldY);
    if (z < SEA_LEVEL) {
      return Biome.Grass;
    }

    const territory = this.getTerritoryAt(worldX, worldY);
    if (
      z > 1 ||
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
   * Computes a single padded elevation grid once to eliminate redundant noise math.
   */
  fillBiomeGrid(
    originX: number,
    originY: number,
    width: number,
    height: number,
    out: Uint8Array
  ): void {
    const padW = width + 2;
    const padH = height + 2;
    const elevPad = new Int8Array(padW * padH);
    this.elevationGen.fillElevationGrid(
      originX - 1,
      originY - 1,
      padW,
      padH,
      elevPad
    );

    const raw = new Uint8Array(padW * padH);

    for (let py = 0; py < padH; py++) {
      const wy = originY + py - 1;
      const rowOffset = py * padW;
      for (let px = 0; px < padW; px++) {
        const idx = rowOffset + px;
        const z = elevPad[idx];
        if (z < SEA_LEVEL) {
          raw[idx] = Biome.Grass;
        } else {
          const wx = originX + px - 1;
          raw[idx] = this.classifyLandBiome(
            z,
            this.sampleTemperature(wx, wy),
            this.sampleMoisture(wx, wy)
          );
        }
      }
    }

    for (let y = 0; y < height; y++) {
      const py = y + 1;
      const rawRow = py * padW;
      const outRow = y * width;
      for (let x = 0; x < width; x++) {
        const px = x + 1;
        const rIdx = rawRow + px;
        if (elevPad[rIdx] < SEA_LEVEL) {
          out[outRow + x] = Biome.Grass;
        } else {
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

    if (width <= 0 || height <= 0) {
      return;
    }

    // Apply seeded organic sub-patches strictly on flat lowlands (0 <= z <= 1)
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
          const z = elevPad[(gy + 1) * padW + (gx + 1)];
          if (z < SEA_LEVEL || z > 1) {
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
