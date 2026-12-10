import {
  Biome,
  CHUNK_LOAD_RADIUS,
  CHUNK_SIZE,
  ChunkData,
  CURRENT_WORLD_GEN_VERSION,
  Elevation,
  GridPoint,
  SEA_LEVEL,
  TreeType,
  WorldGenVersion,
} from '../types/world';
import { BiomeGenerator } from './biomeGenerator';
import { ElevationGenerator } from './elevationGenerator';
import {
  BiomeVegetationCoordinator,
  DEFAULT_VEGETATION_REGISTRY,
  VegetationRegistry,
} from './vegetationRegistry';

const MAX_CACHED_CHUNKS = 81;

export function worldToChunkCoord(worldCoord: number): number {
  return Math.floor(worldCoord / CHUNK_SIZE);
}

export function worldToLocalCoord(worldCoord: number, chunkCoord: number): number {
  return worldCoord - chunkCoord * CHUNK_SIZE;
}

export function makeChunkKey(chunkX: number, chunkY: number): string {
  return `${chunkX},${chunkY}`;
}

export interface StagedChunkBuffer {
  chunkX: number;
  chunkY: number;
  elevations: Int8Array;
  biomes: Uint8Array;
}

/**
 * Manages deterministic 32x32 world chunks with generate-once caching,
 * viewport-aware chunk preloading (zero noise math inside render loops),
 * and seamless cross-boundary tile queries.
 */
export class ChunkManager {
  readonly seed: number;
  readonly worldGenVersion: WorldGenVersion;
  readonly vegetationRegistry: VegetationRegistry;
  private readonly biomeGen: BiomeGenerator;
  private readonly elevationGen: ElevationGenerator;
  private readonly vegetation: BiomeVegetationCoordinator;
  private readonly chunks = new Map<string, ChunkData>();
  private frameCounter = 0;

  constructor(
    seed: number,
    worldGenVersion: WorldGenVersion = CURRENT_WORLD_GEN_VERSION,
    vegetationRegistry: VegetationRegistry = DEFAULT_VEGETATION_REGISTRY
  ) {
    this.seed = seed;
    this.worldGenVersion = worldGenVersion;
    this.vegetationRegistry = vegetationRegistry;
    this.elevationGen = new ElevationGenerator(seed);
    this.biomeGen = new BiomeGenerator(
      seed,
      worldGenVersion,
      undefined,
      this.elevationGen
    );
    this.vegetation = new BiomeVegetationCoordinator(
      seed,
      this.biomeGen,
      this.elevationGen,
      vegetationRegistry
    );
  }

  get activeChunkCount(): number {
    return this.chunks.size;
  }

  hasChunk(chunkX: number, chunkY: number): boolean {
    return this.chunks.has(makeChunkKey(chunkX, chunkY));
  }

  createStagedChunkBuffer(chunkX: number, chunkY: number): StagedChunkBuffer {
    return {
      chunkX,
      chunkY,
      elevations: new Int8Array(CHUNK_SIZE * CHUNK_SIZE),
      biomes: new Uint8Array(CHUNK_SIZE * CHUNK_SIZE),
    };
  }

  computeChunkElevation(buffer: StagedChunkBuffer): void {
    const originX = buffer.chunkX * CHUNK_SIZE;
    const originY = buffer.chunkY * CHUNK_SIZE;
    this.elevationGen.fillElevationGrid(
      originX,
      originY,
      CHUNK_SIZE,
      CHUNK_SIZE,
      buffer.elevations
    );
  }

  computeChunkBiomes(buffer: StagedChunkBuffer): void {
    const originX = buffer.chunkX * CHUNK_SIZE;
    const originY = buffer.chunkY * CHUNK_SIZE;
    this.biomeGen.fillBiomeGrid(
      originX,
      originY,
      CHUNK_SIZE,
      CHUNK_SIZE,
      buffer.biomes
    );
  }

  finalizeStagedChunk(buffer: StagedChunkBuffer): ChunkData {
    const key = makeChunkKey(buffer.chunkX, buffer.chunkY);
    const existing = this.chunks.get(key);
    if (existing) {
      existing.lastAccessedFrame = this.frameCounter;
      return existing;
    }

    const trees = this.vegetation.generateChunkVegetation(
      buffer.chunkX,
      buffer.chunkY,
      buffer.biomes,
      buffer.elevations
    );

    const chunk: ChunkData = {
      key,
      chunkX: buffer.chunkX,
      chunkY: buffer.chunkY,
      biomes: buffer.biomes,
      elevations: buffer.elevations,
      trees,
      lastAccessedFrame: this.frameCounter,
    };
    this.chunks.set(key, chunk);
    this.evictOldestIfNeeded();
    return chunk;
  }

  /**
   * Synchronously generates a single 32x32 chunk once and caches all tile layers.
   */
  generateChunk(chunkX: number, chunkY: number): ChunkData {
    const key = makeChunkKey(chunkX, chunkY);
    const existing = this.chunks.get(key);
    if (existing) {
      existing.lastAccessedFrame = this.frameCounter;
      return existing;
    }

    const biomes = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    const elevations = new Int8Array(CHUNK_SIZE * CHUNK_SIZE);
    const originX = chunkX * CHUNK_SIZE;
    const originY = chunkY * CHUNK_SIZE;

    this.elevationGen.fillElevationGrid(
      originX,
      originY,
      CHUNK_SIZE,
      CHUNK_SIZE,
      elevations
    );
    this.biomeGen.fillBiomeGrid(
      originX,
      originY,
      CHUNK_SIZE,
      CHUNK_SIZE,
      biomes
    );

    const trees = this.vegetation.generateChunkVegetation(
      chunkX,
      chunkY,
      biomes,
      elevations
    );

    const chunk: ChunkData = {
      key,
      chunkX,
      chunkY,
      biomes,
      elevations,
      trees,
      lastAccessedFrame: this.frameCounter,
    };
    this.chunks.set(key, chunk);
    this.evictOldestIfNeeded();
    return chunk;
  }

  private evictOldestIfNeeded(): void {
    if (this.chunks.size <= MAX_CACHED_CHUNKS) return;

    let oldestKey: string | null = null;
    let oldestFrame = Infinity;
    for (const [k, c] of this.chunks.entries()) {
      if (c.lastAccessedFrame < oldestFrame) {
        oldestFrame = c.lastAccessedFrame;
        oldestKey = k;
      }
    }
    if (oldestKey !== null) {
      this.chunks.delete(oldestKey);
    }
  }

  /**
   * Ensures all chunks overlapping the given world tile rectangle are generated
   * and cached so rendering never executes noise math inside frame draw loops.
   */
  ensureChunksForBounds(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number
  ): void {
    this.frameCounter++;
    const minCx = worldToChunkCoord(minX);
    const maxCx = worldToChunkCoord(maxX);
    const minCy = worldToChunkCoord(minY);
    const maxCy = worldToChunkCoord(maxY);

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        this.generateChunk(cx, cy);
      }
    }
  }

  /**
   * Ensures chunks around a coordinate are loaded synchronously (used at world start).
   */
  preloadAround(
    worldX: number,
    worldY: number,
    radius = CHUNK_LOAD_RADIUS
  ): void {
    const pcx = worldToChunkCoord(Math.round(worldX));
    const pcy = worldToChunkCoord(Math.round(worldY));
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        this.generateChunk(pcx + dx, pcy + dy);
      }
    }
  }

  /**
   * Streams chunks within CHUNK_LOAD_RADIUS around player, prioritizing chunks
   * in the player's movement direction while keeping viewport-cached chunks intact.
   */
  updateAroundPlayer(
    worldX: number,
    worldY: number,
    moveDirX: number,
    moveDirY: number,
    maxGeneratePerFrame = 2
  ): void {
    this.frameCounter++;
    const pcx = worldToChunkCoord(Math.round(worldX));
    const pcy = worldToChunkCoord(Math.round(worldY));

    const missing: Array<{ cx: number; cy: number; score: number }> = [];
    for (let dy = -CHUNK_LOAD_RADIUS; dy <= CHUNK_LOAD_RADIUS; dy++) {
      for (let dx = -CHUNK_LOAD_RADIUS; dx <= CHUNK_LOAD_RADIUS; dx++) {
        const cx = pcx + dx;
        const cy = pcy + dy;
        const key = makeChunkKey(cx, cy);
        const existing = this.chunks.get(key);
        if (existing) {
          existing.lastAccessedFrame = this.frameCounter;
        } else {
          const dist = Math.hypot(dx, dy);
          const forwardDot = dx * moveDirX + dy * moveDirY;
          const score = dist - forwardDot * 0.75;
          missing.push({ cx, cy, score });
        }
      }
    }

    if (missing.length > 0) {
      missing.sort((a, b) => a.score - b.score);
      const count = Math.min(missing.length, maxGeneratePerFrame);
      for (let i = 0; i < count; i++) {
        this.generateChunk(missing[i].cx, missing[i].cy);
      }
    }

    // Only prune stale far chunks beyond cache capacity
    if (this.chunks.size > MAX_CACHED_CHUNKS) {
      for (const [key, chunk] of this.chunks.entries()) {
        const dx = Math.abs(chunk.chunkX - pcx);
        const dy = Math.abs(chunk.chunkY - pcy);
        if (
          (dx > CHUNK_LOAD_RADIUS + 1 || dy > CHUNK_LOAD_RADIUS + 1) &&
          this.frameCounter - chunk.lastAccessedFrame > 8
        ) {
          this.chunks.delete(key);
          if (this.chunks.size <= MAX_CACHED_CHUNKS) break;
        }
      }
    }
  }

  /**
   * Reads elevation (groundHeight) from cached chunk, generating & caching on miss.
   */
  getElevationAt(
    worldX: number,
    worldY: number,
    cacheMissingChunk = true
  ): Elevation {
    const cx = worldToChunkCoord(worldX);
    const cy = worldToChunkCoord(worldY);
    const key = makeChunkKey(cx, cy);
    let chunk = this.chunks.get(key);

    if (!chunk && cacheMissingChunk) {
      chunk = this.generateChunk(cx, cy);
    }

    if (chunk) {
      chunk.lastAccessedFrame = this.frameCounter;
      const lx = worldToLocalCoord(worldX, cx);
      const ly = worldToLocalCoord(worldY, cy);
      return chunk.elevations[ly * CHUNK_SIZE + lx];
    }

    return this.elevationGen.getElevationAt(worldX, worldY);
  }

  isWaterAt(worldX: number, worldY: number, cacheMissingChunk = true): boolean {
    return this.getElevationAt(worldX, worldY, cacheMissingChunk) < SEA_LEVEL;
  }

  /**
   * Reads land biome at any global tile coordinate from cached chunk.
   */
  getBiomeAt(
    worldX: number,
    worldY: number,
    cacheMissingChunk = true
  ): Biome {
    const cx = worldToChunkCoord(worldX);
    const cy = worldToChunkCoord(worldY);
    const key = makeChunkKey(cx, cy);
    let chunk = this.chunks.get(key);

    if (!chunk && cacheMissingChunk) {
      chunk = this.generateChunk(cx, cy);
    }

    if (chunk) {
      chunk.lastAccessedFrame = this.frameCounter;
      const lx = worldToLocalCoord(worldX, cx);
      const ly = worldToLocalCoord(worldY, cy);
      return chunk.biomes[ly * CHUNK_SIZE + lx] as Biome;
    }

    return this.biomeGen.getBiomeAt(worldX, worldY);
  }

  /**
   * Reads biome-specific vegetation variant at any global tile coordinate (0 = none).
   */
  getVegetationAt(
    worldX: number,
    worldY: number,
    cacheMissingChunk = true
  ): number {
    const cx = worldToChunkCoord(worldX);
    const cy = worldToChunkCoord(worldY);
    const key = makeChunkKey(cx, cy);
    let chunk = this.chunks.get(key);

    if (!chunk && cacheMissingChunk) {
      chunk = this.generateChunk(cx, cy);
    }

    if (chunk) {
      chunk.lastAccessedFrame = this.frameCounter;
      const lx = worldToLocalCoord(worldX, cx);
      const ly = worldToLocalCoord(worldY, cy);
      return chunk.trees[ly * CHUNK_SIZE + lx];
    }

    return this.vegetation.getVegetationAt(worldX, worldY);
  }

  /**
   * Reads tree presence and color at any global tile coordinate.
   * Only land Grass tiles can produce TreeType values; water or other biomes return TreeType.None.
   */
  getTreeAt(
    worldX: number,
    worldY: number,
    cacheMissingChunk = true
  ): TreeType {
    if (this.isWaterAt(worldX, worldY, cacheMissingChunk)) {
      return TreeType.None;
    }
    const biome = this.getBiomeAt(worldX, worldY, cacheMissingChunk);
    if (biome !== Biome.Grass) {
      return TreeType.None;
    }
    return this.getVegetationAt(worldX, worldY, cacheMissingChunk) as TreeType;
  }

  /**
   * Returns true when a tile's logical ground footprint is occupied by blocking vegetation.
   */
  isVegetationBlocked(
    worldX: number,
    worldY: number,
    cacheMissingChunk = true
  ): boolean {
    const variant = this.getVegetationAt(worldX, worldY, cacheMissingChunk);
    if (variant === 0) return false;
    if (this.isWaterAt(worldX, worldY, cacheMissingChunk)) return false;
    const biome = this.getBiomeAt(worldX, worldY, cacheMissingChunk);
    return this.vegetation.isBlocked(biome, variant);
  }

  /**
   * Returns true when a tile's logical ground footprint is occupied by a tree/blocking vegetation.
   */
  isTreeBlocked(
    worldX: number,
    worldY: number,
    cacheMissingChunk = true
  ): boolean {
    return this.isVegetationBlocked(worldX, worldY, cacheMissingChunk);
  }

  /**
   * Finds the nearest walkable non-tree dry land tile (groundHeight >= 0) around (worldX, worldY).
   * Falls back to nearest non-blocked tile if no dry land exists within maxRadius.
   */
  findNearestOpenTile(
    worldX: number,
    worldY: number,
    maxRadius = 48
  ): GridPoint {
    const bx = Math.round(worldX);
    const by = Math.round(worldY);
    if (
      !this.isWaterAt(bx, by, true) &&
      !this.isTreeBlocked(bx, by, true)
    ) {
      return { x: bx, y: by };
    }
    for (let r = 1; r <= maxRadius; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const tx = bx + dx;
          const ty = by + dy;
          if (
            !this.isWaterAt(tx, ty, true) &&
            !this.isTreeBlocked(tx, ty, true)
          ) {
            return { x: tx, y: ty };
          }
        }
      }
    }
    if (!this.isTreeBlocked(bx, by, true)) {
      return { x: bx, y: by };
    }
    return { x: bx, y: by };
  }
}
