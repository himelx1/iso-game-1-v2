import { CHUNK_LOAD_RADIUS, CURRENT_WORLD_GEN_VERSION, LEGACY_WORLD_GEN_VERSION, WorldGenVersion, WorldRecord } from '../types/world';
import { createWorldFromManager } from '../storage/worldStore';
import { loadTerrainAssets, TerrainAssets } from './assets';
import { CharacterSpriteSheet } from './characterSprite';
import { ChunkManager, StagedChunkBuffer, worldToChunkCoord } from './chunkManager';
import { warmRenderCaches } from './renderer';

export interface WorldLoadProgress {
  percent: number;
  message: string;
}

export interface PreparedWorldSession {
  world: WorldRecord;
  assets: TerrainAssets;
  manager: ChunkManager;
  sprites: CharacterSpriteSheet;
}

export type WorldLoadRequest =
  | {
      mode: 'create';
      name: string;
      seed: number;
    }
  | {
      mode: 'open';
      world: WorldRecord;
    };

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

async function decodeImageSafely(img: HTMLImageElement): Promise<void> {
  if (typeof img.decode === 'function') {
    try {
      await img.decode();
    } catch {
      // Already loaded via onload; safe to continue
    }
  }
}

function collectInitialChunkCoords(
  centerWorldX: number,
  centerWorldY: number,
  radius = CHUNK_LOAD_RADIUS
): Array<{ cx: number; cy: number }> {
  const pcx = worldToChunkCoord(Math.round(centerWorldX));
  const pcy = worldToChunkCoord(Math.round(centerWorldY));
  const coords: Array<{ cx: number; cy: number; dist: number }> = [];

  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      coords.push({
        cx: pcx + dx,
        cy: pcy + dy,
        dist: Math.hypot(dx, dy),
      });
    }
  }

  // Generate closest chunks around spawn/player first
  coords.sort((a, b) => a.dist - b.dist);
  return coords.map(({ cx, cy }) => ({ cx, cy }));
}

/**
 * Executes asset preloading, water shader cache warming, and multi-stage
 * chunk generation in non-blocking requestAnimationFrame batches.
 */
export async function prepareWorldSessionAsync(
  request: WorldLoadRequest,
  onProgress: (progress: WorldLoadProgress) => void,
  isCancelled: () => boolean
): Promise<PreparedWorldSession | null> {
  // Stage 1: 0% - 25% ("Loading assets...")
  onProgress({
    percent: 2,
    message: 'Loading assets...',
  });
  await nextAnimationFrame();
  if (isCancelled()) return null;

  const assets = await loadTerrainAssets();
  if (isCancelled()) return null;

  const imagesToDecode: HTMLImageElement[] = [
    assets.waterImage,
    assets.underwaterImage,
    assets.grassImage,
    assets.snowImage,
    assets.desertImage,
    assets.greenTreeImage,
    assets.yellowTreeImage,
    assets.redTreeImage,
    assets.greenTreeHighlightedImage,
    assets.yellowTreeHighlightedImage,
    assets.redTreeHighlightedImage,
    assets.desertCactusImage,
    assets.desertCactusHighlightedImage,
  ];

  for (let i = 0; i < imagesToDecode.length; i += 4) {
    const slice = imagesToDecode.slice(i, i + 4);
    await Promise.all(slice.map(decodeImageSafely));
    if (isCancelled()) return null;
    const ratio = Math.min(1, (i + slice.length) / imagesToDecode.length);
    onProgress({
      percent: Math.round(4 + ratio * 14),
      message: 'Loading assets...',
    });
    await nextAnimationFrame();
    if (isCancelled()) return null;
  }

  warmRenderCaches(assets);
  const sprites = new CharacterSpriteSheet();
  onProgress({
    percent: 25,
    message: 'Loading assets...',
  });
  await nextAnimationFrame();
  if (isCancelled()) return null;

  // Resolve seed, gen version, and initial center tile
  const seed = request.mode === 'create' ? request.seed : request.world.seed;
  const worldGenVersion: WorldGenVersion =
    request.mode === 'create'
      ? CURRENT_WORLD_GEN_VERSION
      : (request.world.worldGenVersion ?? LEGACY_WORLD_GEN_VERSION);
  const centerX = request.mode === 'create' ? 0 : request.world.playerX;
  const centerY = request.mode === 'create' ? 0 : request.world.playerY;

  const manager = new ChunkManager(seed, worldGenVersion);
  const chunkCoords = collectInitialChunkCoords(centerX, centerY, CHUNK_LOAD_RADIUS);
  const buffers: StagedChunkBuffer[] = chunkCoords.map(({ cx, cy }) =>
    manager.createStagedChunkBuffer(cx, cy)
  );

  // Stage 2: 25% - 55% ("Shaping multi-stack terrain...")
  onProgress({
    percent: 26,
    message: 'Shaping multi-stack terrain...',
  });
  await nextAnimationFrame();
  if (isCancelled()) return null;

  const elevBatchSize = 4;
  for (let i = 0; i < buffers.length; i += elevBatchSize) {
    const end = Math.min(buffers.length, i + elevBatchSize);
    for (let j = i; j < end; j++) {
      manager.computeChunkElevation(buffers[j]);
    }
    const ratio = end / buffers.length;
    onProgress({
      percent: Math.round(25 + ratio * 30),
      message: 'Shaping multi-stack terrain...',
    });
    await nextAnimationFrame();
    if (isCancelled()) return null;
  }

  // Stage 3: 55% - 80% ("Generating 500–800 tile biomes...")
  onProgress({
    percent: 56,
    message: 'Generating 500–800 tile biomes...',
  });
  await nextAnimationFrame();
  if (isCancelled()) return null;

  const biomeBatchSize = 5;
  for (let i = 0; i < buffers.length; i += biomeBatchSize) {
    const end = Math.min(buffers.length, i + biomeBatchSize);
    for (let j = i; j < end; j++) {
      manager.computeChunkBiomes(buffers[j]);
    }
    const ratio = end / buffers.length;
    onProgress({
      percent: Math.round(55 + ratio * 25),
      message: 'Generating 500–800 tile biomes...',
    });
    await nextAnimationFrame();
    if (isCancelled()) return null;
  }

  // Stage 4: 80% - 95% ("Growing vegetation...")
  onProgress({
    percent: 81,
    message: 'Growing vegetation...',
  });
  await nextAnimationFrame();
  if (isCancelled()) return null;

  const vegBatchSize = 5;
  for (let i = 0; i < buffers.length; i += vegBatchSize) {
    const end = Math.min(buffers.length, i + vegBatchSize);
    for (let j = i; j < end; j++) {
      manager.finalizeStagedChunk(buffers[j]);
    }
    const ratio = end / buffers.length;
    onProgress({
      percent: Math.round(80 + ratio * 12),
      message: 'Growing vegetation...',
    });
    await nextAnimationFrame();
    if (isCancelled()) return null;
  }

  const world =
    request.mode === 'create'
      ? await createWorldFromManager(request.name, manager)
      : request.world;

  if (isCancelled()) return null;

  // Stage 5 handoff: 95% ("Preparing world...")
  onProgress({
    percent: 95,
    message: 'Preparing world...',
  });

  return {
    world,
    assets,
    manager,
    sprites,
  };
}
