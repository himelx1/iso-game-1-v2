import {
  Biome,
  CHUNK_LOAD_RADIUS,
  CHUNK_SIZE,
  ChunkData,
  CURRENT_WORLD_GEN_VERSION,
  Elevation,
  GridPoint,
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

export function worldToChunkCoord(worldCoord: number): number {
  return Math.floor(worldCoord / CHUNK_SIZE);
}

export function worldToLocalCoord(worldCoord: number, chunkCoord: number): number {
  return worldCoord - chunkCoord * CHUNK_SIZE;
}

export function makeChunkKey(chunkX: number, chunkY: number): string {
  return `${chunkX},${chunkY}`;
}

/**
 * Manages deterministic 32x32 world chunks with radius-based streaming,
 * directional movement prioritization, and seamless cross-boundary queries.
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
    this.biomeGen = new BiomeGenerator(seed, worldGenVersion);
    this.elevationGen = new ElevationGenerator(seed);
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

  /**
   * Synchronously generates a single 32x32 chunk deterministically from global coordinates.
   */
  generateChunk(chunkX: number, chunkY: number): ChunkData {
    const key = makeChunkKey(chunkX, chunkY);
    const existing = this.chunks.get(key);
    if (existing) {
      existing.lastAccessedFrame = this.frameCounter;
      return existing;
    }

    const biomes = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    const elevations = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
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

    const trees = this.vegetation.generateChunkVegetation(chunkX, chunkY, biomes);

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
    return chunk;
  }

  /**
   * Ensures chunks around a coordinate are loaded synchronously (used at world start).
   */
  preloadAround(worldX: number, worldY: number, radius = CHUNK_LOAD_RADIUS): void {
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
   * in the player's movement direction and unloading chunks outside the radius.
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

    // Collect missing chunks inside radius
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
          // Bias priority toward chunks ahead of player movement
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

    // Unload chunks outside active radius
    for (const [key, chunk] of this.chunks.entries()) {
      const dx = Math.abs(chunk.chunkX - pcx);
      const dy = Math.abs(chunk.chunkY - pcy);
      if (dx > CHUNK_LOAD_RADIUS || dy > CHUNK_LOAD_RADIUS) {
        // Keep pathfinding-touched chunks briefly only if recently accessed this frame
        if (this.frameCounter - chunk.lastAccessedFrame > 2) {
          this.chunks.delete(key);
        }
      }
    }
  }

  /**
   * Reads elevation at any global tile coordinate. Uses cached chunk if loaded,
   * otherwise evaluates deterministically (and optionally caches if requested).
   */
  getElevationAt(worldX: number, worldY: number, cacheMissingChunk = false): Elevation {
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
      return chunk.elevations[ly * CHUNK_SIZE + lx] as Elevation;
    }

    return this.elevationGen.getElevationAt(worldX, worldY);
  }

  /**
   * Reads biome at any global tile coordinate.
   */
  getBiomeAt(worldX: number, worldY: number): Biome {
    const cx = worldToChunkCoord(worldX);
    const cy = worldToChunkCoord(worldY);
    const key = makeChunkKey(cx, cy);
    const chunk = this.chunks.get(key);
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
    cacheMissingChunk = false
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
   * Only Grass tiles can produce TreeType values; other biomes return TreeType.None.
   */
  getTreeAt(
    worldX: number,
    worldY: number,
    cacheMissingChunk = false
  ): TreeType {
    const biome = this.getBiomeAt(worldX, worldY);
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
    cacheMissingChunk = false
  ): boolean {
    const variant = this.getVegetationAt(worldX, worldY, cacheMissingChunk);
    if (variant === 0) return false;
    const biome = this.getBiomeAt(worldX, worldY);
    return this.vegetation.isBlocked(biome, variant);
  }

  /**
   * Returns true when a tile's logical ground footprint is occupied by a tree/blocking vegetation.
   */
  isTreeBlocked(
    worldX: number,
    worldY: number,
    cacheMissingChunk = false
  ): boolean {
    return this.isVegetationBlocked(worldX, worldY, cacheMissingChunk);
  }

  /**
   * Finds the nearest walkable non-tree ground tile around (worldX, worldY).
   */
  findNearestOpenTile(
    worldX: number,
    worldY: number,
    maxRadius = 12
  ): GridPoint {
    const bx = Math.round(worldX);
    const by = Math.round(worldY);
    if (!this.isTreeBlocked(bx, by, true)) {
      return { x: bx, y: by };
    }
    for (let r = 1; r <= maxRadius; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const tx = bx + dx;
          const ty = by + dy;
          if (!this.isTreeBlocked(tx, ty, true)) {
            return { x: tx, y: ty };
          }
        }
      }
    }
    return { x: bx, y: by };
  }
}
