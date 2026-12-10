import { Biome, CHUNK_SIZE, TreeType } from '../types/world';
import { BiomeGenerator } from './biomeGenerator';
import { ElevationGenerator } from './elevationGenerator';
import { SimplexNoise2D } from './noise';
import { createPrng, deriveStreamSeed, hashCoords01, hashCoords32 } from './seed';

export interface TreeGenerationConfig {
  // Regional forest fBm parameters
  octaves: number;
  initialFrequency: number;
  frequencyMultiplier: number;
  initialAmplitude: number;
  amplitudeMultiplier: number;
  warpFrequency: number;
  warpStrength: number;
  // Medium-scale clearing modifier parameters
  mediumFrequency: number;
  mediumWarpFrequency: number;
  mediumWarpStrength: number;
  // Density & probability curve
  forestThreshold: number;
  transitionWidth: number;
  minPlacementProb: number;
  maxPlacementProb: number;
  // Variable-radius spacing (tiles)
  minRadius: number;
  maxRadius: number;
  // Winding natural corridor parameters
  corridorFrequency: number;
  corridorWarpFrequency: number;
  corridorWarpStrength: number;
  corridorHalfWidth: number;
}

export const DEFAULT_TREE_CONFIG: TreeGenerationConfig = {
  octaves: 4,
  initialFrequency: 0.0028,
  frequencyMultiplier: 2.0,
  initialAmplitude: 1.0,
  amplitudeMultiplier: 0.5,
  warpFrequency: 0.002,
  warpStrength: 56,
  mediumFrequency: 0.014,
  mediumWarpFrequency: 0.008,
  mediumWarpStrength: 18,
  forestThreshold: 0.19,
  transitionWidth: 0.25,
  minPlacementProb: 0.028,
  maxPlacementProb: 0.94,
  minRadius: 1.03,
  maxRadius: 2.92,
  corridorFrequency: 0.0052,
  corridorWarpFrequency: 0.0038,
  corridorWarpStrength: 36,
  corridorHalfWidth: 0.055,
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
 * Independent deterministic procedural tree generator combining:
 * 1. Domain-warped 4-octave Simplex fBm regional forest noise
 * 2. Medium-scale clearing modifier (density = regionalNoise * mediumScaleNoiseModifier)
 * 3. Smoothstep local tree-placement probability (open grasslands -> sparse -> medium -> dense)
 * 4. Low-frequency winding corridor preservation through woodland
 * 5. Deterministic 32-bit coordinate hashing + 3-pass iterated variable-radius Matern type-II spacing
 * 6. Chunk-halo anti-wall & flood-fill connected-component walkability validation
 * 7. Per-tile Grass biome validation and weighted 85% / 10% / 5% color selection
 */
export class TreeGenerator {
  readonly worldSeed: number;
  readonly config: TreeGenerationConfig;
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

  private readonly offsetX: number;
  private readonly offsetY: number;
  private readonly spacingHalo: number;

  constructor(
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator,
    config: TreeGenerationConfig = DEFAULT_TREE_CONFIG
  ) {
    this.worldSeed = worldSeed;
    this.biomeGen = biomeGen;
    this.elevationGen = elevationGen;
    this.config = config;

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

    const offsetRng = createPrng(deriveStreamSeed(worldSeed, FOREST_OFFSET_SALT));
    this.offsetX = (offsetRng() - 0.5) * 8192;
    this.offsetY = (offsetRng() - 0.5) * 8192;
    this.spacingHalo = Math.ceil(this.config.maxRadius);
  }

  /**
   * Samples domain-warped 4-octave normalized fBm regional forest noise in [0, 1].
   */
  sampleRegionalNoise(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const wf = this.config.warpFrequency;
    const w = this.config.warpStrength;

    const warpedX = sx + w * this.warpXNoise.sample(sx * wf, sy * wf);
    const warpedY = sy + w * this.warpYNoise.sample(sx * wf, sy * wf);

    let amplitude = this.config.initialAmplitude;
    let frequency = this.config.initialFrequency;
    let sum = 0;
    let maxAmplitude = 0;

    for (let i = 0; i < this.config.octaves; i++) {
      sum +=
        this.densityNoise.sample(warpedX * frequency, warpedY * frequency) *
        amplitude;
      maxAmplitude += amplitude;
      amplitude *= this.config.amplitudeMultiplier;
      frequency *= this.config.frequencyMultiplier;
    }

    if (maxAmplitude <= 0) return 0;
    return clamp((sum / maxAmplitude) * 0.5 + 0.5, 0, 1);
  }

  /**
   * Medium-scale clearing modifier in [0, 1.15] producing organic glades and clearings
   * inside larger woodland belts.
   */
  sampleMediumModifier(worldX: number, worldY: number): number {
    const sx = worldX + this.offsetX;
    const sy = worldY + this.offsetY;
    const wf = this.config.mediumWarpFrequency;
    const ws = this.config.mediumWarpStrength;

    const wx = sx + ws * this.medWarpXNoise.sample(sx * wf, sy * wf);
    const wy = sy + ws * this.medWarpYNoise.sample(sx * wf, sy * wf);

    const mf = this.config.mediumFrequency;
    const o1 = this.mediumNoise.sample(wx * mf, wy * mf);
    const o2 = this.mediumNoise.sample(wx * mf * 2.0, wy * mf * 2.0) * 0.45;
    const norm = clamp(((o1 + o2) / 1.45) * 0.5 + 0.5, 0, 1);

    // Dips below 0.34 carve gentle clearings; higher values preserve woodland
    if (norm < 0.34) {
      return smoothstep(norm / 0.34) * 0.25;
    }
    return 0.25 + smoothstep((norm - 0.34) / 0.66) * 0.9;
  }

  /**
   * Returns a smooth attenuation factor in [0, 1] that carves winding, natural
   * walking corridors through woodland without straight grid roads.
   */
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

  /**
   * Computes local forest density D in [0, 1] using regionalNoise * mediumScaleNoiseModifier.
   */
  getLocalDensity(worldX: number, worldY: number): number {
    const regional = this.sampleRegionalNoise(worldX, worldY);
    const mediumMod = this.sampleMediumModifier(worldX, worldY);
    const combined = regional * mediumMod;
    return clamp(
      (combined - this.config.forestThreshold) / this.config.transitionWidth,
      0,
      1
    );
  }

  /**
   * Smoothstep placement probability P(x, y), attenuated smoothly along winding corridors.
   */
  getPlacementProbability(density: number, corridorFactor = 1): number {
    const shaped = smoothstep(Math.pow(clamp(density, 0, 1), 0.37));
    const baseProb =
      this.config.minPlacementProb +
      (this.config.maxPlacementProb - this.config.minPlacementProb) * shaped;
    return baseProb * corridorFactor;
  }

  /**
   * Density-dependent exclusion radius r(D) tuned so sparse/medium/dense regions
   * achieve natural Poisson-disc spacing without grid walls.
   */
  getExclusionRadius(density: number): number {
    const t = Math.pow(clamp(density, 0, 1), 0.48);
    return (
      this.config.maxRadius -
      t * (this.config.maxRadius - this.config.minRadius)
    );
  }

  /**
   * Validates per-tile ground suitability (must be exact Grass biome tile & valid ground).
   */
  isSuitableGround(worldX: number, worldY: number): boolean {
    if (this.biomeGen.getBiomeAt(worldX, worldY) !== Biome.Grass) {
      return false;
    }
    const z = this.elevationGen.getElevationAt(worldX, worldY);
    return z >= 0 && z <= 2;
  }

  private evaluateCandidate(
    worldX: number,
    worldY: number
  ): { candidate: boolean; radius: number; priority: number } {
    if (!this.isSuitableGround(worldX, worldY)) {
      return { candidate: false, radius: this.config.maxRadius, priority: 0 };
    }

    const corridorFactor = this.getCorridorFactor(worldX, worldY);
    if (corridorFactor <= 0) {
      return { candidate: false, radius: this.config.maxRadius, priority: 0 };
    }

    const density = this.getLocalDensity(worldX, worldY);
    const prob = this.getPlacementProbability(density, corridorFactor);
    if (prob <= 0) {
      return { candidate: false, radius: this.config.maxRadius, priority: 0 };
    }

    const rVal = hashCoords01(this.worldSeed, worldX, worldY, TREE_PLACEMENT_SALT);
    if (rVal >= prob) {
      return { candidate: false, radius: this.config.maxRadius, priority: 0 };
    }

    return {
      candidate: true,
      radius: this.getExclusionRadius(density),
      priority: hashCoords32(this.worldSeed, worldX, worldY, TREE_PRIORITY_SALT),
    };
  }

  /**
   * Deterministic weighted tree color selection (85% Green, 10% Yellow, 5% Red).
   */
  selectTreeColor(worldX: number, worldY: number): TreeType {
    const c = hashCoords01(this.worldSeed, worldX, worldY, TREE_COLOR_SALT);
    if (c < 0.85) return TreeType.Green;
    if (c < 0.95) return TreeType.Yellow;
    return TreeType.Red;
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
   * Evaluates standalone deterministic tree placement at (worldX, worldY) before
   * chunk-halo walkability validation. Used only as fallback for uncached distant tiles.
   */
  getTreeAt(worldX: number, worldY: number): TreeType {
    const center = this.evaluateCandidate(worldX, worldY);
    if (!center.candidate) {
      return TreeType.None;
    }

    const halo = this.spacingHalo;
    for (let dy = -halo; dy <= halo; dy++) {
      for (let dx = -halo; dx <= halo; dx++) {
        if (dx === 0 && dy === 0) continue;
        const dist = Math.hypot(dx, dy);
        if (dist >= this.config.maxRadius) continue;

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

  /**
   * Checks movement validity inside the local validation grid using exact
   * elevation and diagonal corner-cutting rules.
   */
  private canStepInGrid(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    gridSize: number,
    elevGrid: Uint8Array,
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

  /**
   * Generates a 32x32 Uint8Array of TreeType values for chunk (chunkX, chunkY):
   * 1. Evaluates multi-field density, corridors, and spacing candidates across a full
   *    neighboring-chunk halo.
   * 2. Runs 3-pass iterated variable-radius Matern type-II selection.
   * 3. Breaks overcrowded clumps/walls deterministically.
   * 4. Runs chunk-halo BFS connected-component walkability validation so routes and
   *    clearings remain connected across chunk borders.
   */
  generateChunkTrees(
    chunkX: number,
    chunkY: number,
    chunkBiomes?: Uint8Array
  ): Uint8Array {
    const walkHalo = 12;
    const rMaxCeil = this.spacingHalo; // ceil(maxRadius) = 4
    const spaceHalo = rMaxCeil * 3; // exact finite horizon for 3 passes = 12
    const walkSize = CHUNK_SIZE + walkHalo * 2; // 56x56
    const candSize = walkSize + spaceHalo * 2; // 80x80
    const totalHalo = walkHalo + spaceHalo;

    const candCount = candSize * candSize;
    // candState: 0 = inactive/rejected, 1 = active candidate, 2 = accepted tree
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

    // Step 1: Candidate evaluation over candidate halo
    for (let cy = 0; cy < candSize; cy++) {
      const wy = originY + cy - totalHalo;
      const ly = cy - totalHalo;
      const rowOffset = cy * candSize;
      for (let cx = 0; cx < candSize; cx++) {
        const wx = originX + cx - totalHalo;
        const lx = cx - totalHalo;
        const idx = rowOffset + cx;

        const isGrass =
          chunkBiomes &&
          lx >= 0 &&
          lx < CHUNK_SIZE &&
          ly >= 0 &&
          ly < CHUNK_SIZE
            ? chunkBiomes[ly * CHUNK_SIZE + lx] === Biome.Grass
            : haloBiomes[idx] === Biome.Grass;

        if (!isGrass) continue;

        const rVal = hashCoords01(this.worldSeed, wx, wy, TREE_PLACEMENT_SALT);
        if (rVal >= this.config.maxPlacementProb) continue;

        const density = this.getLocalDensity(wx, wy);
        const baseProb = this.getPlacementProbability(density, 1);
        if (rVal >= baseProb) continue;

        const corridorFactor = this.getCorridorFactor(wx, wy);
        if (corridorFactor <= 0) continue;

        const prob = baseProb * corridorFactor;
        if (rVal < prob) {
          candState[idx] = 1;
          radii[idx] = this.getExclusionRadius(density);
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

      // Commit accepted trees and permanently suppress candidates inside their exclusion discs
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

      // Compact active list for next pass
      let writePos = 0;
      for (let i = 0; i < activeIndices.length; i++) {
        const idx = activeIndices[i];
        if (candState[idx] === 1) {
          activeIndices[writePos++] = idx;
        }
      }
      activeIndices.length = writePos;
    }

    // Copy accepted trees & cached chunk-halo elevations into 56x56 walkability grid
    const walkCount = walkSize * walkSize;
    const treeMask = new Uint8Array(walkCount);
    const elevGrid = new Uint8Array(walkCount);
    this.elevationGen.fillElevationGrid(
      originX - walkHalo,
      originY - walkHalo,
      walkSize,
      walkSize,
      elevGrid
    );

    const treePrio = new Uint32Array(walkCount);
    const survivingList: Array<{ gx: number; gy: number; prio: number }> = [];

    for (let gy = 0; gy < walkSize; gy++) {
      const cy = gy + spaceHalo;
      const wRow = gy * walkSize;
      const cRow = cy * candSize;
      for (let gx = 0; gx < walkSize; gx++) {
        const cIdx = cRow + (gx + spaceHalo);
        if (candState[cIdx] === 2) {
          const wIdx = wRow + gx;
          const p = priorities[cIdx];
          treeMask[wIdx] = 1;
          treePrio[wIdx] = p;
          survivingList.push({ gx, gy, prio: p });
        }
      }
    }

    // Step 3A: Anti-wall filter (prevents solid >=3-tree orthogonal walls or >=4-neighbor blobs)
    survivingList.sort((a, b) => a.prio - b.prio);
    for (const item of survivingList) {
      const gx = item.gx;
      const gy = item.gy;
      const idx = gy * walkSize + gx;
      if (treeMask[idx] === 0) continue;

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
      if (orthoTrees >= 2 || neighborTrees >= 4) {
        treeMask[idx] = 0;
      }
    }

    // Step 3B: Flood-fill connected-component validation across chunk + halo
    // Reconnects all walkable pockets or enclosed clearings trapped by tree rings in batch passes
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

      // Fallback for diagonal-bordered pockets where no single tree bridges two components orthogonally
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

    // Step 4: Extract final 32x32 chunk trees with independent weighted color selection
    const trees = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      const gy = ly + walkHalo;
      const wy = originY + ly;
      const chunkRow = ly * CHUNK_SIZE;
      const walkRow = gy * walkSize;
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const gx = lx + walkHalo;
        const wx = originX + lx;
        const isGrassTile = chunkBiomes
          ? chunkBiomes[chunkRow + lx] === Biome.Grass
          : this.biomeGen.getBiomeAt(wx, wy) === Biome.Grass;
        if (isGrassTile && treeMask[walkRow + gx] !== 0) {
          trees[chunkRow + lx] = this.selectTreeColor(wx, wy);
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
