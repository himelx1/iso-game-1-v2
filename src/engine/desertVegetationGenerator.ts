import {
  Biome,
  CHUNK_SIZE,
  DESERT_CACTUS_HEIGHT,
  DESERT_CACTUS_WIDTH,
  DesertVegetationType,
  MAX_ELEVATION,
  SEA_LEVEL,
} from '../types/world';
import { TreeColorId, TreeModelId } from './assets';
import { BiomeGenerator } from './biomeGenerator';
import { ElevationGenerator } from './elevationGenerator';
import { SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed, hashCoords01, hashCoords32 } from './seed';

export interface WeightedDesertVariant {
  variantId: DesertVegetationType;
  variantKey: TreeColorId;
  model: TreeModelId;
  weight: number;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  blocksMovement: boolean;
}

/**
 * Weighted variant table for Desert vegetation (currently cactus: 100%).
 * Additional desert trees, shrubs, or props can be appended here with their
 * relative weights without altering the regional density or spacing pipeline.
 */
export const DESERT_VEGETATION_VARIANTS: ReadonlyArray<WeightedDesertVariant> = [
  {
    variantId: DesertVegetationType.Cactus,
    variantKey: 'cactus',
    model: 'tree1',
    weight: 1.0,
    width: DESERT_CACTUS_WIDTH,
    height: DESERT_CACTUS_HEIGHT,
    anchorX: DESERT_CACTUS_WIDTH / 2,
    anchorY: 34,
    blocksMovement: true,
  },
];

export type DesertDensityZoneKind =
  | 'barren'
  | 'sparse'
  | 'transition'
  | 'moderate';

export interface DesertVegetationConfig {
  // Layer 1: Macro regional zone fBm (creates ~100-150+ tile barren expanses vs vegetated regions)
  regionalOctaves: number;
  regionalFrequency: number;
  regionalLacunarity: number;
  regionalPersistence: number;
  regionalWarpFrequency: number;
  regionalWarpStrength: number;
  // Layer 2: Medium pocket / sparse-vs-moderate modulation fBm
  pocketFrequency: number;
  pocketWarpFrequency: number;
  pocketWarpStrength: number;
  // Layer 3: Random transition pocket detail noise
  transitionFrequency: number;
  // Zone thresholds & probabilities
  barrenCutoff: number;
  sparseUpperCutoff: number;
  moderateThreshold: number;
  sparseMinProb: number;
  sparseMaxProb: number;
  moderateMinProb: number;
  moderateMaxProb: number;
  // Strict hard minimum spacing range in tiles (10 to 15 tiles)
  minSpacingRadius: number;
  maxSpacingRadius: number;
}

export const DEFAULT_DESERT_VEGETATION_CONFIG: DesertVegetationConfig = {
  regionalOctaves: 3,
  regionalFrequency: 0.0026,
  regionalLacunarity: 2.0,
  regionalPersistence: 0.48,
  regionalWarpFrequency: 0.0019,
  regionalWarpStrength: 54,
  pocketFrequency: 0.014,
  pocketWarpFrequency: 0.0072,
  pocketWarpStrength: 18,
  transitionFrequency: 0.029,
  barrenCutoff: 0.39,
  sparseUpperCutoff: 0.50,
  moderateThreshold: 0.50,
  sparseMinProb: 0.02,
  sparseMaxProb: 0.09,
  moderateMinProb: 0.12,
  moderateMaxProb: 0.12,
  minSpacingRadius: 6.0,
  maxSpacingRadius: 7.0,
};

// Independent stream salts strictly isolated from Grass TreeGenerator salts
const DESERT_REGIONAL_SALT = 0x4f1bbcdc;
const DESERT_WARP_X_SALT = 0x7a2f19d3;
const DESERT_WARP_Y_SALT = 0x1b8e6a45;
const DESERT_POCKET_SALT = 0x632be5ab;
const DESERT_POCKET_WARP_X_SALT = 0x2d49f107;
const DESERT_POCKET_WARP_Y_SALT = 0x5c8a31e9;
const DESERT_TRANSITION_SALT = 0x89d4e721;
const DESERT_OFFSET_SALT = 0x3f6a92d1;
const DESERT_PLACEMENT_SALT = 0x91e10da5;
const DESERT_PRIORITY_SALT = 0x55a9c73b;
const DESERT_VARIANT_SALT = 0x6e4b19f7;

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Dedicated deterministic multi-layer Desert vegetation generator.
 * Runs strictly on resolved Desert land tiles (groundHeight >= 0):
 * - Preserves natural open sand expanses & clearings (zoneScore < 0.39 -> 0% spawn)
 * - Transition zones smoothly blend sparse scatter (2-9% chance) into cactus pockets
 * - Cactus pockets have a reliable 12% candidate spawn chance
 * - Enforces a strict 6-tile minimum spacing (within 5-7 tile range) seamlessly across
 *   chunk boundaries via a fast 3-pass Matern spatial grid check
 * - Guarantees 1-tile walkable paths are never blocked
 */
export class DesertVegetationGenerator {
  readonly worldSeed: number;
  readonly config: DesertVegetationConfig;
  readonly variants: ReadonlyArray<WeightedDesertVariant>;
  private readonly totalVariantWeight: number;

  private readonly biomeGen: BiomeGenerator;
  private readonly elevationGen: ElevationGenerator;

  private readonly regionalNoise: SimplexNoise2D;
  private readonly warpXNoise: SimplexNoise2D;
  private readonly warpYNoise: SimplexNoise2D;

  private readonly pocketNoise: SimplexNoise2D;
  private readonly pocketWarpXNoise: SimplexNoise2D;
  private readonly pocketWarpYNoise: SimplexNoise2D;

  private readonly transitionNoise: SimplexNoise2D;

  private readonly offsetX: number;
  private readonly offsetY: number;
  private readonly spacingHalo: number;

  constructor(
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator,
    config: DesertVegetationConfig = DEFAULT_DESERT_VEGETATION_CONFIG,
    variants: ReadonlyArray<WeightedDesertVariant> = DESERT_VEGETATION_VARIANTS
  ) {
    this.worldSeed = worldSeed;
    this.biomeGen = biomeGen;
    this.elevationGen = elevationGen;
    this.config = config;
    this.variants = variants;

    let weightSum = 0;
    for (const v of variants) {
      if (v.weight > 0) weightSum += v.weight;
    }
    this.totalVariantWeight = weightSum;

    this.regionalNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, DESERT_REGIONAL_SALT)
    );
    this.warpXNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, DESERT_WARP_X_SALT)
    );
    this.warpYNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, DESERT_WARP_Y_SALT)
    );

    this.pocketNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, DESERT_POCKET_SALT)
    );
    this.pocketWarpXNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, DESERT_POCKET_WARP_X_SALT)
    );
    this.pocketWarpYNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, DESERT_POCKET_WARP_Y_SALT)
    );

    this.transitionNoise = new SimplexNoise2D(
      deriveStreamSeed(worldSeed, DESERT_TRANSITION_SALT)
    );

    const offsetRng = createPrng(deriveStreamSeed(worldSeed, DESERT_OFFSET_SALT));
    this.offsetX = (offsetRng() - 0.5) * 16384;
    this.offsetY = (offsetRng() - 0.5) * 16384;
    this.spacingHalo = Math.ceil(this.config.maxSpacingRadius);
  }

  /**
   * Layer 1: Low-frequency regional zone noise in [0, 1].
   */
  sampleRegionalZone(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const wf = this.config.regionalWarpFrequency;
    const ws = this.config.regionalWarpStrength;

    const wx = sx + ws * this.warpXNoise.sample(sx * wf, sy * wf);
    const wy = sy + ws * this.warpYNoise.sample(sx * wf, sy * wf);

    let amplitude = 1.0;
    let frequency = this.config.regionalFrequency;
    let sum = 0;
    let maxAmplitude = 0;

    for (let i = 0; i < this.config.regionalOctaves; i++) {
      sum += this.regionalNoise.sample(wx * frequency, wy * frequency) * amplitude;
      maxAmplitude += amplitude;
      amplitude *= this.config.regionalPersistence;
      frequency *= this.config.regionalLacunarity;
    }

    if (maxAmplitude <= 0) return 0;
    return clamp((sum / maxAmplitude) * 0.5 + 0.5, 0, 1);
  }

  /**
   * Layer 2: Medium-scale pocket modulation noise in [0, 1].
   */
  samplePocketNoise(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const wf = this.config.pocketWarpFrequency;
    const ws = this.config.pocketWarpStrength;

    const wx = sx + ws * this.pocketWarpXNoise.sample(sx * wf, sy * wf);
    const wy = sy + ws * this.pocketWarpYNoise.sample(sx * wf, sy * wf);

    const pf = this.config.pocketFrequency;
    const o1 = this.pocketNoise.sample(wx * pf, wy * pf);
    const o2 = this.pocketNoise.sample(wx * pf * 2.0, wy * pf * 2.0) * 0.42;
    return clamp(((o1 + o2) / 1.42) * 0.5 + 0.5, 0, 1);
  }

  /**
   * Layer 3: Local transition-pocket variation in [0, 1].
   */
  sampleTransitionNoise(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const tf = this.config.transitionFrequency;
    return clamp(this.transitionNoise.sample(sx * tf, sy * tf) * 0.5 + 0.5, 0, 1);
  }

  /**
   * Evaluates combined multi-layer density zone, spawn probability (12% in pockets),
   * and minimum spacing radius (6-7 tiles, strictly >= 6.0).
   */
  evaluateZone(
    worldX: number,
    worldY: number
  ): {
    zone: DesertDensityZoneKind;
    probability: number;
    exclusionRadius: number;
  } {
    const regional = this.sampleRegionalZone(worldX, worldY);
    const pocket = this.samplePocketNoise(worldX, worldY);
    const transition = this.sampleTransitionNoise(worldX, worldY);

    const rawScore = regional * 0.60 + pocket * 0.28 + transition * 0.12;
    const zoneScore = clamp((rawScore - 0.5) * 2.1 + 0.5, 0, 1);

    if (zoneScore < this.config.barrenCutoff) {
      return {
        zone: 'barren',
        probability: 0,
        exclusionRadius: this.config.maxSpacingRadius,
      };
    }

    if (zoneScore < this.config.sparseUpperCutoff) {
      const t = smoothstep(
        (zoneScore - this.config.barrenCutoff) /
          (this.config.sparseUpperCutoff - this.config.barrenCutoff)
      );
      return {
        zone: 'sparse',
        probability:
          this.config.sparseMinProb +
          (this.config.sparseMaxProb - this.config.sparseMinProb) * t,
        exclusionRadius:
          this.config.maxSpacingRadius -
          t * (this.config.maxSpacingRadius - this.config.minSpacingRadius),
      };
    }

    if (zoneScore < this.config.moderateThreshold) {
      const t = smoothstep(
        (zoneScore - this.config.sparseUpperCutoff) /
          (this.config.moderateThreshold - this.config.sparseUpperCutoff)
      );
      return {
        zone: 'transition',
        probability:
          this.config.sparseMaxProb +
          (this.config.moderateMinProb - this.config.sparseMaxProb) * t,
        exclusionRadius:
          this.config.maxSpacingRadius -
          t * (this.config.maxSpacingRadius - this.config.minSpacingRadius),
      };
    }

    const t = smoothstep((zoneScore - this.config.moderateThreshold) / 0.25);
    return {
      zone: 'moderate',
      probability:
        this.config.moderateMinProb +
        (this.config.moderateMaxProb - this.config.moderateMinProb) * t,
      exclusionRadius: this.config.minSpacingRadius,
    };
  }

  /**
   * Checks strict flat non-water desert elevation and guarantees 1-tile walkable
   * paths are never pinched or disconnected:
   * - groundHeight >= SEA_LEVEL (never water)
   * - All 4 cardinal neighbors share the exact same elevation z
   * - At most 1 diagonal neighbor has |nz - z| > 1 so surrounding 8-neighbor ring stays connected
   */
  isFlatDesertElevation(worldX: number, worldY: number): boolean {
    const z = this.elevationGen.getElevationAt(worldX, worldY);
    if (z < SEA_LEVEL || z > MAX_ELEVATION) return false;
    if (
      this.elevationGen.getElevationAt(worldX, worldY - 1) !== z ||
      this.elevationGen.getElevationAt(worldX, worldY + 1) !== z ||
      this.elevationGen.getElevationAt(worldX - 1, worldY) !== z ||
      this.elevationGen.getElevationAt(worldX + 1, worldY) !== z
    ) {
      return false;
    }

    let blockedDiagonals = 0;
    if (Math.abs(this.elevationGen.getElevationAt(worldX - 1, worldY - 1) - z) > 1) {
      blockedDiagonals++;
    }
    if (Math.abs(this.elevationGen.getElevationAt(worldX + 1, worldY - 1) - z) > 1) {
      blockedDiagonals++;
    }
    if (Math.abs(this.elevationGen.getElevationAt(worldX - 1, worldY + 1) - z) > 1) {
      blockedDiagonals++;
    }
    if (Math.abs(this.elevationGen.getElevationAt(worldX + 1, worldY + 1) - z) > 1) {
      blockedDiagonals++;
    }

    return blockedDiagonals <= 1;
  }

  private isFlatDesertInGrid(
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
    if (z < SEA_LEVEL || z > MAX_ELEVATION) return false;

    if (
      elevGrid[idx - gridSize] !== z ||
      elevGrid[idx + gridSize] !== z ||
      elevGrid[idx - 1] !== z ||
      elevGrid[idx + 1] !== z
    ) {
      return false;
    }

    let blockedDiagonals = 0;
    if (Math.abs(elevGrid[idx - gridSize - 1] - z) > 1) blockedDiagonals++;
    if (Math.abs(elevGrid[idx - gridSize + 1] - z) > 1) blockedDiagonals++;
    if (Math.abs(elevGrid[idx + gridSize - 1] - z) > 1) blockedDiagonals++;
    if (Math.abs(elevGrid[idx + gridSize + 1] - z) > 1) blockedDiagonals++;

    return blockedDiagonals <= 1;
  }

  isSuitableDesertTile(worldX: number, worldY: number): boolean {
    if (this.biomeGen.getBiomeAt(worldX, worldY) !== Biome.Desert) {
      return false;
    }
    return this.isFlatDesertElevation(worldX, worldY);
  }

  /**
   * Deterministically picks a weighted Desert vegetation variant ID.
   */
  selectVariantId(worldX: number, worldY: number): number {
    if (this.variants.length === 0 || this.totalVariantWeight <= 0) {
      return DesertVegetationType.None;
    }
    if (this.variants.length === 1) {
      return this.variants[0].variantId;
    }
    const roll =
      hashCoords01(this.worldSeed, worldX, worldY, DESERT_VARIANT_SALT) *
      this.totalVariantWeight;
    let accum = 0;
    for (const v of this.variants) {
      if (v.weight <= 0) continue;
      accum += v.weight;
      if (roll < accum) {
        return v.variantId;
      }
    }
    return this.variants[this.variants.length - 1].variantId;
  }

  private evaluateCandidate(
    worldX: number,
    worldY: number,
    knownBiome?: Biome
  ): { candidate: boolean; radius: number; priority: number } {
    const maxProb = Math.max(this.config.moderateMaxProb, this.config.sparseMaxProb);
    const rVal = hashCoords01(this.worldSeed, worldX, worldY, DESERT_PLACEMENT_SALT);
    if (rVal >= maxProb) {
      return {
        candidate: false,
        radius: this.config.maxSpacingRadius,
        priority: 0,
      };
    }

    const isDesert =
      knownBiome !== undefined
        ? knownBiome === Biome.Desert
        : this.biomeGen.getBiomeAt(worldX, worldY) === Biome.Desert;
    if (!isDesert || !this.isFlatDesertElevation(worldX, worldY)) {
      return {
        candidate: false,
        radius: this.config.maxSpacingRadius,
        priority: 0,
      };
    }

    const { probability, exclusionRadius } = this.evaluateZone(worldX, worldY);
    if (probability <= 0 || rVal >= probability) {
      return {
        candidate: false,
        radius: this.config.maxSpacingRadius,
        priority: 0,
      };
    }

    return {
      candidate: true,
      radius: exclusionRadius,
      priority: hashCoords32(this.worldSeed, worldX, worldY, DESERT_PRIORITY_SALT),
    };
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

  /**
   * Generates a 32x32 Uint8Array of DesertVegetationType IDs for chunk (chunkX, chunkY),
   * using a 3-hop spatial grid halo (21 tiles = 3 * maxSpacingRadius) for fast,
   * seamless cross-chunk enforcement of the 6-tile minimum spacing rule.
   */
  generateChunkVegetation(
    chunkX: number,
    chunkY: number,
    chunkBiomes?: Uint8Array
  ): Uint8Array {
    const rMaxCeil = this.spacingHalo; // 7
    const totalHalo = rMaxCeil * 3; // 21
    const candSize = CHUNK_SIZE + totalHalo * 2; // 74x74
    const candCount = candSize * candSize;

    const originX = chunkX * CHUNK_SIZE;
    const originY = chunkY * CHUNK_SIZE;
    const haloOriginX = originX - totalHalo;
    const haloOriginY = originY - totalHalo;

    const elevGridSize = candSize + 2;
    const haloElev = new Int8Array(elevGridSize * elevGridSize);
    this.elevationGen.fillElevationGrid(
      haloOriginX - 1,
      haloOriginY - 1,
      elevGridSize,
      elevGridSize,
      haloElev
    );

    const haloBiomes = new Uint8Array(candCount);
    this.biomeGen.fillBiomeGrid(
      haloOriginX,
      haloOriginY,
      candSize,
      candSize,
      haloBiomes
    );

    // candState: 0 = empty/rejected, 1 = active candidate, 2 = accepted cactus
    const candState = new Uint8Array(candCount);
    const radii = new Float32Array(candCount);
    const priorities = new Uint32Array(candCount);
    const activeIndices: number[] = [];

    // Step 1: Fast pre-filter with coordinate hash before zone noise evaluation
    const maxProb = Math.max(this.config.moderateMaxProb, this.config.sparseMaxProb);
    for (let cy = 0; cy < candSize; cy++) {
      const wy = haloOriginY + cy;
      const ly = cy - totalHalo;
      const rowOffset = cy * candSize;
      for (let cx = 0; cx < candSize; cx++) {
        const wx = haloOriginX + cx;
        const rVal = hashCoords01(this.worldSeed, wx, wy, DESERT_PLACEMENT_SALT);
        if (rVal >= maxProb) continue;

        const idx = rowOffset + cx;
        const lx = cx - totalHalo;
        const isDesert =
          chunkBiomes &&
          lx >= 0 &&
          lx < CHUNK_SIZE &&
          ly >= 0 &&
          ly < CHUNK_SIZE
            ? chunkBiomes[ly * CHUNK_SIZE + lx] === Biome.Desert
            : haloBiomes[idx] === Biome.Desert;

        if (!isDesert) continue;
        if (!this.isFlatDesertInGrid(cx + 1, cy + 1, elevGridSize, haloElev)) continue;

        const { probability, exclusionRadius } = this.evaluateZone(wx, wy);
        if (probability <= 0 || rVal >= probability) continue;

        candState[idx] = 1;
        radii[idx] = exclusionRadius;
        priorities[idx] = hashCoords32(this.worldSeed, wx, wy, DESERT_PRIORITY_SALT);
        activeIndices.push(idx);
      }
    }

    // Step 2: 3-pass iterated Matern type-II thinning with fast spatial grid neighbor lookup
    for (let pass = 0; pass < 3 && activeIndices.length > 0; pass++) {
      const acceptedInPass: number[] = [];

      for (let i = 0; i < activeIndices.length; i++) {
        const cIdx = activeIndices[i];
        if (candState[cIdx] !== 1) continue;

        const cx = cIdx % candSize;
        const cy = (cIdx / candSize) | 0;
        const wx = haloOriginX + cx;
        const wy = haloOriginY + cy;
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

    // Step 3: Extract final 32x32 chunk vegetation strictly on Desert tiles
    const result = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      const cy = ly + totalHalo;
      const wy = originY + ly;
      const chunkRow = ly * CHUNK_SIZE;
      const candRow = cy * candSize;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const cx = lx + totalHalo;
        const idx = candRow + cx;
        if (candState[idx] !== 2) continue;

        const wx = originX + lx;
        const isDesert = chunkBiomes
          ? chunkBiomes[chunkRow + lx] === Biome.Desert
          : this.biomeGen.getBiomeAt(wx, wy) === Biome.Desert;

        if (isDesert) {
          result[chunkRow + lx] = this.selectVariantId(wx, wy);
        }
      }
    }

    return result;
  }

  /**
   * Exact point query matching generateChunkVegetation by running the identical
   * 3-pass Matern resolution over the minimal 21-tile finite horizon around (worldX, worldY).
   */
  getVegetationAt(worldX: number, worldY: number): number {
    const center = this.evaluateCandidate(worldX, worldY);
    if (!center.candidate) {
      return DesertVegetationType.None;
    }

    const rMaxCeil = this.spacingHalo; // 7
    const totalHalo = rMaxCeil * 3; // 21
    const gridSize = totalHalo * 2 + 1; // 43
    const gridCount = gridSize * gridSize;

    const haloOriginX = worldX - totalHalo;
    const haloOriginY = worldY - totalHalo;
    const candState = new Uint8Array(gridCount);
    const radii = new Float32Array(gridCount);
    const priorities = new Uint32Array(gridCount);
    const activeIndices: number[] = [];

    for (let gy = 0; gy < gridSize; gy++) {
      const wy = haloOriginY + gy;
      const rowOffset = gy * gridSize;
      for (let gx = 0; gx < gridSize; gx++) {
        const wx = haloOriginX + gx;
        const info = this.evaluateCandidate(wx, wy);
        if (!info.candidate) continue;

        const idx = rowOffset + gx;
        candState[idx] = 1;
        radii[idx] = info.radius;
        priorities[idx] = info.priority;
        activeIndices.push(idx);
      }
    }

    const centerIdx = totalHalo * gridSize + totalHalo;

    for (let pass = 0; pass < 3 && activeIndices.length > 0; pass++) {
      const acceptedInPass: number[] = [];

      for (let i = 0; i < activeIndices.length; i++) {
        const cIdx = activeIndices[i];
        if (candState[cIdx] !== 1) continue;

        const cx = cIdx % gridSize;
        const cy = (cIdx / gridSize) | 0;
        const wx = haloOriginX + cx;
        const wy = haloOriginY + cy;
        const cRadius = radii[cIdx];
        const cPrio = priorities[cIdx];

        const minY = cy - rMaxCeil < 0 ? 0 : cy - rMaxCeil;
        const maxY = cy + rMaxCeil >= gridSize ? gridSize - 1 : cy + rMaxCeil;
        const minX = cx - rMaxCeil < 0 ? 0 : cx - rMaxCeil;
        const maxX = cx + rMaxCeil >= gridSize ? gridSize - 1 : cx + rMaxCeil;

        let rejected = false;
        for (let ny = minY; ny <= maxY && !rejected; ny++) {
          const dy = ny - cy;
          const nRow = ny * gridSize;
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
        if (aIdx === centerIdx) {
          return this.selectVariantId(worldX, worldY);
        }

        const ax = aIdx % gridSize;
        const ay = (aIdx / gridSize) | 0;
        const aRadius = radii[aIdx];

        const minY = ay - rMaxCeil < 0 ? 0 : ay - rMaxCeil;
        const maxY = ay + rMaxCeil >= gridSize ? gridSize - 1 : ay + rMaxCeil;
        const minX = ax - rMaxCeil < 0 ? 0 : ax - rMaxCeil;
        const maxX = ax + rMaxCeil >= gridSize ? gridSize - 1 : ax + rMaxCeil;

        for (let ny = minY; ny <= maxY; ny++) {
          const dy = ny - ay;
          const nRow = ny * gridSize;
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
              if (nIdx === centerIdx) {
                return DesertVegetationType.None;
              }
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

    return candState[centerIdx] === 2
      ? this.selectVariantId(worldX, worldY)
      : DesertVegetationType.None;
  }
}
