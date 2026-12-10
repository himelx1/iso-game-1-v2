import {
  Biome,
  CHUNK_SIZE,
  MAX_ELEVATION,
  SEA_LEVEL,
  TreeType,
} from '../types/world';
import { BiomeGenerator } from './biomeGenerator';
import { ElevationGenerator } from './elevationGenerator';
import { sampleFbmNormalized, SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed, hashCoords01, hashCoords32 } from './seed';

export interface WeightedTreeVariant {
  variantId: number;
  weight: number;
  pocketWeight?: number;
}

export const DEFAULT_GRASS_TREE_VARIANTS: ReadonlyArray<WeightedTreeVariant> = [
  { variantId: TreeType.Green, weight: 0.888, pocketWeight: 0.50 },
  { variantId: TreeType.Yellow, weight: 0.075, pocketWeight: 0.333 },
  { variantId: TreeType.Red, weight: 0.037, pocketWeight: 0.167 },
];

export const SNOW_TREE_VARIANTS: ReadonlyArray<WeightedTreeVariant> = [];

export interface TreeGenerationConfig {
  // Shared grove fBm noise parameters
  octaves: number;
  initialFrequency: number;
  frequencyMultiplier: number;
  initialAmplitude: number;
  amplitudeMultiplier: number;
  warpFrequency: number;
  warpStrength: number;
  // Secondary clearing modifier
  mediumFrequency: number;
  mediumWarpFrequency: number;
  mediumWarpStrength: number;
  // Grove regime thresholds & spawn chances
  clearingCutoff: number;       // groveNoise < 0.35 -> 0%
  deepGroveThreshold: number;   // groveNoise >= 0.65 -> deep grove
  edgeMinProb: number;          // ~8% at 0.35
  edgeMaxProb: number;          // ~12% approaching 0.65
  deepMinProb: number;          // ~22% at 0.65
  deepMaxProb: number;          // ~28% at 1.0
  // Regime spacing bounds (tiles)
  edgeMinRadius: number;        // 2..3 tiles in forest edges
  edgeMaxRadius: number;
  deepMinRadius: number;        // 1..2 tiles in deep groves
  deepMaxRadius: number;
  // Winding corridor preservation
  corridorFrequency: number;
  corridorWarpFrequency: number;
  corridorWarpStrength: number;
  corridorHalfWidth: number;
  // Autumn pocket bias threshold
  autumnFrequency: number;
  autumnPocketThreshold: number;
}

export const DEFAULT_TREE_CONFIG: TreeGenerationConfig = {
  octaves: 4,
  initialFrequency: 0.0032,
  frequencyMultiplier: 2.0,
  initialAmplitude: 1.0,
  amplitudeMultiplier: 0.48,
  warpFrequency: 0.0022,
  warpStrength: 44,
  mediumFrequency: 0.015,
  mediumWarpFrequency: 0.008,
  mediumWarpStrength: 16,
  clearingCutoff: 0.35,
  deepGroveThreshold: 0.65,
  edgeMinProb: 0.08,
  edgeMaxProb: 0.12,
  deepMinProb: 0.22,
  deepMaxProb: 0.28,
  edgeMinRadius: 2.1,
  edgeMaxRadius: 2.95,
  deepMinRadius: 1.25,
  deepMaxRadius: 1.95,
  corridorFrequency: 0.0052,
  corridorWarpFrequency: 0.0038,
  corridorWarpStrength: 34,
  corridorHalfWidth: 0.05,
  autumnFrequency: 0.085,
  autumnPocketThreshold: 0.81,
};

const FOREST_DENSITY_SALT = 0x3c6ef372;
const FOREST_WARP_X_SALT = 0x517cc1b7;
const FOREST_WARP_Y_SALT = 0x27220a95;
const FOREST_MEDIUM_SALT = 0x6b8b4567;
const FOREST_MED_WARP_X_SALT = 0x327b23c6;
const FOREST_MED_WARP_Y_SALT = 0x643c9869;
const FOREST_CORRIDOR_SALT = 0x4b0f3b58;
const FOREST_CORR_WARP_X_SALT = 0x19a3c4e1;
const FOREST_CORR_WARP_Y_SALT = 0x7d2e8b13;
const FOREST_AUTUMN_SALT = 0x52dce729;
const FOREST_OFFSET_SALT = 0x9e3779b9;
const TREE_PLACEMENT_SALT = 0x85ebca6b;
const TREE_PRIORITY_SALT = 0xc2b2ae35;
const TREE_COLOR_SALT = 0x27d4eb2f;

const ORTHO_DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

const ALL_DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Shared dynamic grove vegetation generator for Normal Grass and Snow biomes:
 * 1. Shared seeded Grove Density Noise (groveNoise(x, y)):
 *    - < 0.35: open clearings/meadows (0% spawn)
 *    - 0.35..0.65: forest edges/scattered woodland (~8-12%, 2-3 tile spacing)
 *    - >= 0.65: deep groves (~22-28%, 1-2 tile spacing, walkable interior)
 * 2. Cliff-safe placement blocking front-facing drop-offs (S, SE, SW) and narrow 1-tile passes/ramps.
 * 3. Weighted biome variants (Grass: 85% Green / 10% Yellow / 5% Red with small autumn pockets;
 *    Snow: [] empty list ready for future snow-tree assets).
 */
export class TreeGenerator {
  readonly worldSeed: number;
  readonly config: TreeGenerationConfig;
  readonly targetBiome: Biome;
  readonly variants: ReadonlyArray<WeightedTreeVariant>;

  private readonly biomeGen: BiomeGenerator;
  private readonly elevationGen: ElevationGenerator;

  private readonly densityNoise: SimplexNoise2D;
  private readonly warpXNoise: SimplexNoise2D;
  private readonly warpYNoise: SimplexNoise2D;

  private readonly mediumNoise: SimplexNoise2D;
  private readonly medWarpXNoise: SimplexNoise2D;
  private readonly medWarpYNoise: SimplexNoise2D;

  private readonly corridorNoise: SimplexNoise2D;
  private readonly corrWarpXNoise: SimplexNoise2D;
  private readonly corrWarpYNoise: SimplexNoise2D;

  private readonly autumnNoise: SimplexNoise2D;

  private readonly offsetX: number;
  private readonly offsetY: number;
  private readonly spacingHalo: number;

  constructor(
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator,
    config: TreeGenerationConfig = DEFAULT_TREE_CONFIG,
    targetBiome: Biome = Biome.Grass,
    variants: ReadonlyArray<WeightedTreeVariant> = DEFAULT_GRASS_TREE_VARIANTS
  ) {
    this.worldSeed = worldSeed;
    this.biomeGen = biomeGen;
    this.elevationGen = elevationGen;
    this.config = config;
    this.targetBiome = targetBiome;
    this.variants = variants;

    this.densityNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_DENSITY_SALT)
    );
    this.warpXNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_WARP_X_SALT)
    );
    this.warpYNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_WARP_Y_SALT)
    );

    this.mediumNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_MEDIUM_SALT)
    );
    this.medWarpXNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_MED_WARP_X_SALT)
    );
    this.medWarpYNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_MED_WARP_Y_SALT)
    );

    this.corridorNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_CORRIDOR_SALT)
    );
    this.corrWarpXNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_CORR_WARP_X_SALT)
    );
    this.corrWarpYNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_CORR_WARP_Y_SALT)
    );

    this.autumnNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, FOREST_AUTUMN_SALT)
    );

    const offsetRng = createPrng(deriveStreamSeed(worldSeed, FOREST_OFFSET_SALT));
    this.offsetX = (offsetRng() - 0.5) * 8192;
    this.offsetY = (offsetRng() - 0.5) * 8192;
    this.spacingHalo = Math.ceil(
      Math.max(this.config.edgeMaxRadius, this.config.deepMaxRadius)
    );
  }

  /**
   * Shared seeded Grove Density Noise map groveNoise(x, y) in [0, 1]
   * used across both Normal Grass and Snow biomes.
   */
  sampleGroveNoise(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;

    const wf = this.config.warpFrequency;
    const w = this.config.warpStrength;
    const warpedX = sx + w * this.warpXNoise.sample(sx * wf, sy * wf);
    const warpedY = sy + w * this.warpYNoise.sample(sx * wf, sy * wf);

    const macroRaw = sampleFbmNormalized(this.densityNoise, warpedX, warpedY, {
      octaves: this.config.octaves,
      frequency: this.config.initialFrequency,
      lacunarity: this.config.frequencyMultiplier,
      persistence: this.config.amplitudeMultiplier,
    });

    const mwf = this.config.mediumWarpFrequency;
    const mws = this.config.mediumWarpStrength;
    const mwx = sx + mws * this.medWarpXNoise.sample(sx * mwf, sy * mwf);
    const mwy = sy + mws * this.medWarpYNoise.sample(sx * mwf, sy * mwf);
    const medRaw = sampleFbmNormalized(this.mediumNoise, mwx, mwy, {
      octaves: 2,
      frequency: this.config.mediumFrequency,
      lacunarity: 2.0,
      persistence: 0.45,
    });

    // Stretch combined fBm across [0, 1] so clearings (<0.35), woodland edges (0.35..0.65),
    // and deep groves (>=0.65) form well-balanced natural zones
    const combined = macroRaw * 0.72 + medRaw * 0.28;
    return clamp((combined - 0.5) * 2.15 + 0.5, 0, 1);
  }

  sampleRegionalNoise(worldX: number, worldY: number): number {
    return this.sampleGroveNoise(worldX, worldY);
  }

  getCorridorFactor(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const wf = this.config.corridorWarpFrequency;
    const ws = this.config.corridorWarpStrength;

    const wx = sx + ws * this.corrWarpXNoise.sample(sx * wf, sy * wf);
    const wy = sy + ws * this.corrWarpYNoise.sample(sx * wf, sy * wf);

    const cf = this.config.corridorFrequency;
    const ridge = Math.abs(this.corridorNoise.sample(wx * cf, wy * cf));
    const hw = this.config.corridorHalfWidth;

    if (ridge <= hw) {
      return 0;
    }
    if (ridge < hw * 1.8) {
      return smoothstep((ridge - hw) / (hw * 0.8));
    }
    return 1;
  }

  getLocalDensity(worldX: number, worldY: number): number {
    return this.sampleGroveNoise(worldX, worldY);
  }

  getPlacementProbability(groveNoise: number, corridorFactor = 1): number {
    if (groveNoise < this.config.clearingCutoff) {
      return 0;
    }
    if (groveNoise < this.config.deepGroveThreshold) {
      const t = smoothstep(
        (groveNoise - this.config.clearingCutoff) /
          (this.config.deepGroveThreshold - this.config.clearingCutoff)
      );
      const base =
        this.config.edgeMinProb +
        (this.config.edgeMaxProb - this.config.edgeMinProb) * t;
      return base * corridorFactor;
    }
    const t = smoothstep(
      (groveNoise - this.config.deepGroveThreshold) /
        (1 - this.config.deepGroveThreshold)
    );
    const base =
      this.config.deepMinProb +
      (this.config.deepMaxProb - this.config.deepMinProb) * t;
    return base * corridorFactor;
  }

  getExclusionRadius(groveNoise: number): number {
    if (groveNoise < this.config.deepGroveThreshold) {
      const t = clamp(
        (groveNoise - this.config.clearingCutoff) /
          (this.config.deepGroveThreshold - this.config.clearingCutoff),
        0,
        1
      );
      return (
        this.config.edgeMaxRadius -
        t * (this.config.edgeMaxRadius - this.config.edgeMinRadius)
      );
    }
    const t = clamp(
      (groveNoise - this.config.deepGroveThreshold) /
        (1 - this.config.deepGroveThreshold),
      0,
      1
    );
    return (
      this.config.deepMaxRadius -
      t * (this.config.deepMaxRadius - this.config.deepMinRadius)
    );
  }

  /**
   * Cliff-safe placement rule:
   * 1. Block spawning on front-facing drop-off edges (where SW (x, y+1), SE (x+1, y),
   *    or S (x+1, y+1) neighbors have lower elevation than the tile).
   * 2. Require at least 3 walkable cardinal neighbors (|nz - z| <= 1) so 1-tile
   *    passes or narrow cliff ramps never become blocked.
   * Trees at the base of back-facing cliffs are allowed.
   */
  isCliffSafeAt(worldX: number, worldY: number): boolean {
    const z = this.elevationGen.getElevationAt(worldX, worldY);
    if (z < SEA_LEVEL || z > MAX_ELEVATION) return false;

    const swZ = this.elevationGen.getElevationAt(worldX, worldY + 1);
    const seZ = this.elevationGen.getElevationAt(worldX + 1, worldY);
    const sZ = this.elevationGen.getElevationAt(worldX + 1, worldY + 1);
    if (swZ < z || seZ < z || sZ < z) {
      return false;
    }

    const nZ = this.elevationGen.getElevationAt(worldX, worldY - 1);
    const wZ = this.elevationGen.getElevationAt(worldX - 1, worldY);
    let walkableCardinal = 0;
    if (Math.abs(nZ - z) <= 1) walkableCardinal++;
    if (Math.abs(swZ - z) <= 1) walkableCardinal++;
    if (Math.abs(wZ - z) <= 1) walkableCardinal++;
    if (Math.abs(seZ - z) <= 1) walkableCardinal++;

    return walkableCardinal >= 3;
  }

  /**
   * Validates per-tile ground suitability (must match targetBiome & be cliff-safe).
   */
  isSuitableGround(worldX: number, worldY: number): boolean {
    if (this.biomeGen.getBiomeAt(worldX, worldY) !== this.targetBiome) {
      return false;
    }
    return this.isCliffSafeAt(worldX, worldY);
  }

  private isCliffSafeInGrid(
    gx: number,
    gy: number,
    gridSize: number,
    elevGrid: Int8Array
  ): boolean {
    if (gx <= 0 || gx >= gridSize - 1 || gy <= 0 || gy >= gridSize - 1) {
      return false;
    }
    const idx = gy * gridSize + gx;
    const z = elevGrid[idx];
    if (z < SEA_LEVEL || z > MAX_ELEVATION) {
      return false;
    }
    const swZ = elevGrid[idx + gridSize]; // (x, y+1)
    const seZ = elevGrid[idx + 1];        // (x+1, y)
    const sZ = elevGrid[idx + gridSize + 1]; // (x+1, y+1)
    if (swZ < z || seZ < z || sZ < z) {
      return false;
    }

    const nZ = elevGrid[idx - gridSize];
    const wZ = elevGrid[idx - 1];
    let walkableCardinal = 0;
    if (Math.abs(nZ - z) <= 1) walkableCardinal++;
    if (Math.abs(swZ - z) <= 1) walkableCardinal++;
    if (Math.abs(wZ - z) <= 1) walkableCardinal++;
    if (Math.abs(seZ - z) <= 1) walkableCardinal++;

    return walkableCardinal >= 3;
  }

  private evaluateCandidate(
    worldX: number,
    worldY: number
  ): { candidate: boolean; radius: number; priority: number } {
    if (this.variants.length === 0) {
      return { candidate: false, radius: this.config.edgeMaxRadius, priority: 0 };
    }
    if (!this.isSuitableGround(worldX, worldY)) {
      return { candidate: false, radius: this.config.edgeMaxRadius, priority: 0 };
    }

    const corridorFactor = this.getCorridorFactor(worldX, worldY);
    if (corridorFactor <= 0) {
      return { candidate: false, radius: this.config.edgeMaxRadius, priority: 0 };
    }

    const grove = this.sampleGroveNoise(worldX, worldY);
    const prob = this.getPlacementProbability(grove, corridorFactor);
    if (prob <= 0) {
      return { candidate: false, radius: this.config.edgeMaxRadius, priority: 0 };
    }

    const rVal = hashCoords01(this.worldSeed, worldX, worldY, TREE_PLACEMENT_SALT);
    if (rVal >= prob) {
      return { candidate: false, radius: this.config.edgeMaxRadius, priority: 0 };
    }

    return {
      candidate: true,
      radius: this.getExclusionRadius(grove),
      priority: hashCoords32(this.worldSeed, worldX, worldY, TREE_PRIORITY_SALT),
    };
  }

  /**
   * Deterministic weighted tree variant selection.
   * For Grass: overall ~85% Green, ~10% Yellow, ~5% Red with subtle secondary
   * autumn pocket noise so Yellow and Red occasionally cluster in 2-3 tree pockets.
   * For Snow ([]): returns 0 until snow tree assets are added.
   */
  selectVariantId(worldX: number, worldY: number): number {
    if (this.variants.length === 0) {
      return 0;
    }

    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const af = this.config.autumnFrequency;
    const autumnVal = clamp(
      this.autumnNoise.sample(sx * af, sy * af) * 0.5 + 0.5,
      0,
      1
    );
    const inAutumnPocket = autumnVal > this.config.autumnPocketThreshold;

    let totalWeight = 0;
    for (const v of this.variants) {
      totalWeight += inAutumnPocket ? v.pocketWeight ?? v.weight : v.weight;
    }
    if (totalWeight <= 0) return 0;

    const roll =
      hashCoords01(this.worldSeed, worldX, worldY, TREE_COLOR_SALT) * totalWeight;
    let accum = 0;
    for (const v of this.variants) {
      const w = inAutumnPocket ? v.pocketWeight ?? v.weight : v.weight;
      if (w <= 0) continue;
      accum += w;
      if (roll < accum) {
        return v.variantId;
      }
    }
    return this.variants[this.variants.length - 1].variantId;
  }

  selectTreeColor(worldX: number, worldY: number): TreeType {
    return this.selectVariantId(worldX, worldY) as TreeType;
  }

  private outranks(
    prioN: number,
    nx: number,
    ny: number,
    prioC: number,
    cx: number,
    cy: number
  ): boolean {
    if (prioN !== prioC) return prioN > prioC;
    if (nx !== cx) return nx > cx;
    return ny > cy;
  }

  getTreeAt(worldX: number, worldY: number): TreeType {
    if (this.variants.length === 0) {
      return TreeType.None;
    }

    const center = this.evaluateCandidate(worldX, worldY);
    if (!center.candidate) {
      return TreeType.None;
    }

    const halo = this.spacingHalo;
    for (let dy = -halo; dy <= halo; dy++) {
      for (let dx = -halo; dx <= halo; dx++) {
        if (dx === 0 && dy === 0) continue;
        const dist = Math.hypot(dx, dy);
        if (dist >= this.config.edgeMaxRadius) continue;

        const nx = worldX + dx;
        const ny = worldY + dy;
        const neighbor = this.evaluateCandidate(nx, ny);
        if (!neighbor.candidate) continue;

        const conflictRadius = Math.max(center.radius, neighbor.radius);
        if (
          dist < conflictRadius &&
          this.outranks(
            neighbor.priority,
            nx,
            ny,
            center.priority,
            worldX,
            worldY
          )
        ) {
          return TreeType.None;
        }
      }
    }

    return this.selectTreeColor(worldX, worldY);
  }

  private canStepInGrid(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    gridSize: number,
    elevGrid: Int8Array,
    treeMask: Uint8Array
  ): boolean {
    if (bx < 0 || bx >= gridSize || by < 0 || by >= gridSize) return false;
    const bIdx = by * gridSize + bx;
    if (treeMask[bIdx] !== 0) return false;

    const aIdx = ay * gridSize + ax;
    const az = elevGrid[aIdx];
    const bz = elevGrid[bIdx];
    if (Math.abs(az - bz) > 1) return false;

    const dx = bx - ax;
    const dy = by - ay;
    if (dx !== 0 && dy !== 0) {
      const sAIdx = ay * gridSize + (ax + dx);
      const sBIdx = (ay + dy) * gridSize + ax;
      if (treeMask[sAIdx] !== 0 || treeMask[sBIdx] !== 0) return false;
      const za = elevGrid[sAIdx];
      const zb = elevGrid[sBIdx];
      if (
        Math.abs(az - za) > 1 ||
        Math.abs(bz - za) > 1 ||
        Math.abs(az - zb) > 1 ||
        Math.abs(bz - zb) > 1
      ) {
        return false;
      }
    }

    return true;
  }

  generateChunkTrees(
    chunkX: number,
    chunkY: number,
    chunkBiomes?: Uint8Array
  ): Uint8Array {
    if (this.variants.length === 0) {
      // Runs identical shared grove logic wired to empty snow-tree asset list ([]) -> 0 trees
      return new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    }

    const walkHalo = 12;
    const rMaxCeil = this.spacingHalo; // 3
    const spaceHalo = rMaxCeil * 3; // 9
    const walkSize = CHUNK_SIZE + walkHalo * 2; // 56x56
    const candSize = walkSize + spaceHalo * 2; // 74x74
    const totalHalo = walkHalo + spaceHalo; // 21

    const candCount = candSize * candSize;
    const candState = new Uint8Array(candCount);
    const radii = new Float32Array(candCount);
    const priorities = new Uint32Array(candCount);
    const activeIndices: number[] = [];

    const originX = chunkX * CHUNK_SIZE;
    const originY = chunkY * CHUNK_SIZE;

    const haloBiomes = new Uint8Array(candCount);
    this.biomeGen.fillBiomeGrid(
      originX - totalHalo,
      originY - totalHalo,
      candSize,
      candSize,
      haloBiomes
    );

    const haloElev = new Int8Array(candCount);
    this.elevationGen.fillElevationGrid(
      originX - totalHalo,
      originY - totalHalo,
      candSize,
      candSize,
      haloElev
    );

    // Step 1: Candidate evaluation over candidate halo using shared groveNoise & cliff-safety
    for (let cy = 1; cy < candSize - 1; cy++) {
      const wy = originY + cy - totalHalo;
      const ly = cy - totalHalo;
      const rowOffset = cy * candSize;
      for (let cx = 1; cx < candSize - 1; cx++) {
        const wx = originX + cx - totalHalo;
        const lx = cx - totalHalo;
        const idx = rowOffset + cx;

        const isTargetBiome =
          chunkBiomes &&
          lx >= 0 &&
          lx < CHUNK_SIZE &&
          ly >= 0 &&
          ly < CHUNK_SIZE
            ? chunkBiomes[ly * CHUNK_SIZE + lx] === this.targetBiome
            : haloBiomes[idx] === this.targetBiome;

        if (!isTargetBiome) continue;

        const rVal = hashCoords01(this.worldSeed, wx, wy, TREE_PLACEMENT_SALT);
        if (rVal >= this.config.deepMaxProb) continue;

        if (!this.isCliffSafeInGrid(cx, cy, candSize, haloElev)) continue;

        const grove = this.sampleGroveNoise(wx, wy);
        const baseProb = this.getPlacementProbability(grove, 1);
        if (rVal >= baseProb) continue;

        const corridorFactor = this.getCorridorFactor(wx, wy);
        if (corridorFactor <= 0) continue;

        const prob = baseProb * corridorFactor;
        if (rVal < prob) {
          candState[idx] = 1;
          radii[idx] = this.getExclusionRadius(grove);
          priorities[idx] = hashCoords32(this.worldSeed, wx, wy, TREE_PRIORITY_SALT);
          activeIndices.push(idx);
        }
      }
    }

    // Step 2: 3-pass iterated variable-radius Matern type-II thinning
    for (let pass = 0; pass < 3 && activeIndices.length > 0; pass++) {
      const acceptedInPass: number[] = [];

      for (let i = 0; i < activeIndices.length; i++) {
        const cIdx = activeIndices[i];
        if (candState[cIdx] !== 1) continue;

        const cx = cIdx % candSize;
        const cy = (cIdx / candSize) | 0;
        const wx = originX + cx - totalHalo;
        const wy = originY + cy - totalHalo;
        const cRadius = radii[cIdx];
        const cPrio = priorities[cIdx];

        const minY = cy - rMaxCeil < 0 ? 0 : cy - rMaxCeil;
        const maxY = cy + rMaxCeil >= candSize ? candSize - 1 : cy + rMaxCeil;
        const minX = cx - rMaxCeil < 0 ? 0 : cx - rMaxCeil;
        const maxX = cx + rMaxCeil >= candSize ? candSize - 1 : cx + rMaxCeil;

        let rejected = false;
        for (let ny = minY; ny <= maxY && !rejected; ny++) {
          const dy = ny - cy;
          const nRow = ny * candSize;
          for (let nx = minX; nx <= maxX; nx++) {
            const dx = nx - cx;
            if (dx === 0 && dy === 0) continue;
            const nIdx = nRow + nx;
            if (candState[nIdx] !== 1) continue;

            const dist = Math.hypot(dx, dy);
            const conflictRadius =
              cRadius > radii[nIdx] ? cRadius : radii[nIdx];
            if (
              dist < conflictRadius &&
              this.outranks(
                priorities[nIdx],
                wx + dx,
                wy + dy,
                cPrio,
                wx,
                wy
              )
            ) {
              rejected = true;
              break;
            }
          }
        }

        if (!rejected) {
          acceptedInPass.push(cIdx);
        }
      }

      if (acceptedInPass.length === 0) break;

      for (let i = 0; i < acceptedInPass.length; i++) {
        const aIdx = acceptedInPass[i];
        candState[aIdx] = 2;
        const ax = aIdx % candSize;
        const ay = (aIdx / candSize) | 0;
        const aRadius = radii[aIdx];

        const minY = ay - rMaxCeil < 0 ? 0 : ay - rMaxCeil;
        const maxY = ay + rMaxCeil >= candSize ? candSize - 1 : ay + rMaxCeil;
        const minX = ax - rMaxCeil < 0 ? 0 : ax - rMaxCeil;
        const maxX = ax + rMaxCeil >= candSize ? candSize - 1 : ax + rMaxCeil;

        for (let ny = minY; ny <= maxY; ny++) {
          const dy = ny - ay;
          const nRow = ny * candSize;
          for (let nx = minX; nx <= maxX; nx++) {
            const dx = nx - ax;
            if (dx === 0 && dy === 0) continue;
            const nIdx = nRow + nx;
            if (candState[nIdx] !== 1) continue;

            const dist = Math.hypot(dx, dy);
            const conflictRadius =
              aRadius > radii[nIdx] ? aRadius : radii[nIdx];
            if (dist < conflictRadius) {
              candState[nIdx] = 0;
            }
          }
        }
      }

      let writePos = 0;
      for (let i = 0; i < activeIndices.length; i++) {
        const idx = activeIndices[i];
        if (candState[idx] === 1) {
          activeIndices[writePos++] = idx;
        }
      }
      activeIndices.length = writePos;
    }

    // Copy accepted trees & cached elevations into 56x56 walkability grid
    const walkCount = walkSize * walkSize;
    const treeMask = new Uint8Array(walkCount);
    const elevGrid = new Int8Array(walkCount);
    const treePrio = new Uint32Array(walkCount);
    const survivingList: Array<{ gx: number; gy: number; prio: number }> = [];

    for (let gy = 0; gy < walkSize; gy++) {
      const cy = gy + spaceHalo;
      const wRow = gy * walkSize;
      const cRow = cy * candSize;
      for (let gx = 0; gx < walkSize; gx++) {
        const cIdx = cRow + (gx + spaceHalo);
        const wIdx = wRow + gx;
        elevGrid[wIdx] = haloElev[cIdx];
        if (candState[cIdx] === 2) {
          const p = priorities[cIdx];
          treeMask[wIdx] = 1;
          treePrio[wIdx] = p;
          survivingList.push({ gx, gy, prio: p });
        }
      }
    }

    // Step 3A: Anti-wall & minimum 3 walkable cardinal neighbors filter
    survivingList.sort((a, b) => a.prio - b.prio);
    for (const item of survivingList) {
      const gx = item.gx;
      const gy = item.gy;
      const idx = gy * walkSize + gx;
      if (treeMask[idx] === 0) continue;

      const tz = elevGrid[idx];
      let neighborTrees = 0;
      let orthoTrees = 0;
      for (const [dx, dy] of ALL_DIRS) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || nx >= walkSize || ny < 0 || ny >= walkSize) continue;
        if (treeMask[ny * walkSize + nx] !== 0) {
          neighborTrees++;
          if (dx === 0 || dy === 0) orthoTrees++;
        }
      }

      let walkableOpenCardinal = 0;
      for (const [dx, dy] of ORTHO_DIRS) {
        const nx = gx + dx;
        const ny = gy + dy;
        if (nx < 0 || nx >= walkSize || ny < 0 || ny >= walkSize) continue;
        const nIdx = ny * walkSize + nx;
        if (treeMask[nIdx] === 0 && Math.abs(elevGrid[nIdx] - tz) <= 1) {
          walkableOpenCardinal++;
        }
      }

      if (orthoTrees >= 2 || neighborTrees >= 4 || walkableOpenCardinal < 3) {
        treeMask[idx] = 0;
      }
    }

    // Step 3B: Flood-fill connected-component walkability validation
    const compIds = new Int32Array(walkCount);
    const bfsQueue = new Int32Array(walkCount);

    for (let pass = 0; pass < 32; pass++) {
      compIds.fill(-1);
      let compCount = 0;
      const compSizes: number[] = [];

      for (let startIdx = 0; startIdx < walkCount; startIdx++) {
        if (treeMask[startIdx] !== 0 || compIds[startIdx] !== -1) continue;

        const cid = compCount++;
        let head = 0;
        let tail = 0;
        bfsQueue[tail++] = startIdx;
        compIds[startIdx] = cid;

        while (head < tail) {
          const cur = bfsQueue[head++];
          const ax = cur % walkSize;
          const ay = (cur / walkSize) | 0;

          for (const [dx, dy] of ALL_DIRS) {
            const bx = ax + dx;
            const by = ay + dy;
            if (bx < 0 || bx >= walkSize || by < 0 || by >= walkSize) continue;
            const bIdx = by * walkSize + bx;
            if (compIds[bIdx] !== -1) continue;
            if (
              this.canStepInGrid(ax, ay, bx, by, walkSize, elevGrid, treeMask)
            ) {
              compIds[bIdx] = cid;
              bfsQueue[tail++] = bIdx;
            }
          }
        }
        compSizes.push(tail);
      }

      if (compCount <= 1) break;

      let mainCid = 0;
      for (let i = 1; i < compCount; i++) {
        if (compSizes[i] > compSizes[mainCid]) mainCid = i;
      }

      const bestTreePerComp = new Int32Array(compCount).fill(-1);
      const bestPrioPerComp = new Uint32Array(compCount).fill(0xffffffff);

      for (let gy = 1; gy < walkSize - 1; gy++) {
        const rowOffset = gy * walkSize;
        for (let gx = 1; gx < walkSize - 1; gx++) {
          const tIdx = rowOffset + gx;
          if (treeMask[tIdx] === 0) continue;

          const tz = elevGrid[tIdx];
          let c0 = -1;
          let c1 = -1;
          let c2 = -1;
          let c3 = -1;
          let count = 0;

          for (const [dx, dy] of ORTHO_DIRS) {
            const nIdx = (gy + dy) * walkSize + (gx + dx);
            const cid = compIds[nIdx];
            if (cid === -1) continue;
            if (Math.abs(elevGrid[nIdx] - tz) > 1) continue;

            if (cid !== c0 && cid !== c1 && cid !== c2 && cid !== c3) {
              if (count === 0) c0 = cid;
              else if (count === 1) c1 = cid;
              else if (count === 2) c2 = cid;
              else c3 = cid;
              count++;
            }
          }

          if (count >= 2) {
            const p = treePrio[tIdx];
            if (c0 !== -1 && c0 !== mainCid && (bestTreePerComp[c0] === -1 || p < bestPrioPerComp[c0])) {
              bestTreePerComp[c0] = tIdx;
              bestPrioPerComp[c0] = p;
            }
            if (c1 !== -1 && c1 !== mainCid && (bestTreePerComp[c1] === -1 || p < bestPrioPerComp[c1])) {
              bestTreePerComp[c1] = tIdx;
              bestPrioPerComp[c1] = p;
            }
            if (c2 !== -1 && c2 !== mainCid && (bestTreePerComp[c2] === -1 || p < bestPrioPerComp[c2])) {
              bestTreePerComp[c2] = tIdx;
              bestPrioPerComp[c2] = p;
            }
            if (c3 !== -1 && c3 !== mainCid && (bestTreePerComp[c3] === -1 || p < bestPrioPerComp[c3])) {
              bestTreePerComp[c3] = tIdx;
              bestPrioPerComp[c3] = p;
            }
          }
        }
      }

      let removedAny = false;
      for (let cid = 0; cid < compCount; cid++) {
        if (cid === mainCid) continue;
        const tIdx = bestTreePerComp[cid];
        if (tIdx !== -1 && treeMask[tIdx] !== 0) {
          treeMask[tIdx] = 0;
          removedAny = true;
        }
      }

      if (!removedAny) {
        for (let gy = 1; gy < walkSize - 1; gy++) {
          const rowOffset = gy * walkSize;
          for (let gx = 1; gx < walkSize - 1; gx++) {
            const tIdx = rowOffset + gx;
            if (treeMask[tIdx] === 0) continue;

            const tz = elevGrid[tIdx];
            let touchesSmall = -1;
            let touchesOther = false;
            for (const [dx, dy] of ALL_DIRS) {
              const nIdx = (gy + dy) * walkSize + (gx + dx);
              const cid = compIds[nIdx];
              if (cid === -1) continue;
              if (Math.abs(elevGrid[nIdx] - tz) > 1) continue;
              if (cid !== mainCid) {
                touchesSmall = cid;
              } else {
                touchesOther = true;
              }
            }
            if (touchesSmall !== -1 && touchesOther) {
              const p = treePrio[tIdx];
              if (
                bestTreePerComp[touchesSmall] === -1 ||
                p < bestPrioPerComp[touchesSmall]
              ) {
                bestTreePerComp[touchesSmall] = tIdx;
                bestPrioPerComp[touchesSmall] = p;
              }
            }
          }
        }

        for (let cid = 0; cid < compCount; cid++) {
          if (cid === mainCid) continue;
          const tIdx = bestTreePerComp[cid];
          if (tIdx !== -1 && treeMask[tIdx] !== 0) {
            treeMask[tIdx] = 0;
            removedAny = true;
          }
        }
      }

      if (!removedAny) break;
    }

    // Step 4: Extract final 32x32 chunk trees with weighted variant selection
    const trees = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      const gy = ly + walkHalo;
      const wy = originY + ly;
      const chunkRow = ly * CHUNK_SIZE;
      const walkRow = gy * walkSize;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const gx = lx + walkHalo;
        const wx = originX + lx;
        const isTarget = chunkBiomes
          ? chunkBiomes[chunkRow + lx] === this.targetBiome
          : this.biomeGen.getBiomeAt(wx, wy) === this.targetBiome;
        if (isTarget && treeMask[walkRow + gx] !== 0) {
          trees[chunkRow + lx] = this.selectVariantId(wx, wy);
        }
      }
    }

    return trees;
  }

  generateChunkVegetation(
    chunkX: number,
    chunkY: number,
    chunkBiomes?: Uint8Array
  ): Uint8Array {
    return this.generateChunkTrees(chunkX, chunkY, chunkBiomes);
  }

  getVegetationAt(worldX: number, worldY: number): number {
    return this.getTreeAt(worldX, worldY);
  }
}
