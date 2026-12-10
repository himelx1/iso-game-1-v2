import {
  ELEVATION_STEP,
  Elevation,
  GridPoint,
  TILE_HEIGHT,
  TILE_WIDTH,
  TREE_HEIGHT,
  TREE_WIDTH,
  TreeType,
} from '../types/world';
import {
  BiomeSidePalette,
  getBiomeSidePalette,
  getBiomeTileImage,
  TerrainAssets,
} from './assets';
import { IsometricCamera } from './camera';
import { ChunkManager } from './chunkManager';
import {
  isPointInTileDiamond,
  pickTileAtScreen,
  screenToWorldPlane,
  worldToScreen,
} from './projection';

export interface CharacterRenderPayload {
  worldX: number;
  worldY: number;
  worldZ: number;
  sprite: HTMLCanvasElement;
  depthOrder?: number;
  occlusionZ?: number;
  activeClimbTarget?: GridPoint | null;
}

export interface TargetHighlight {
  x: number;
  y: number;
  z: Elevation;
}

interface VisibleBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface ScreenBBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface UprightEntity {
  kind: 'tree' | 'character';
  worldX: number;
  worldY: number;
  groundZ: number;
  depth: number;
  screenX: number;
  screenY: number;
  bbox: ScreenBBox;
  treeImg?: HTMLImageElement;
  treeDrawX?: number;
  treeDrawY?: number;
  character?: CharacterRenderPayload;
  skipTile?: GridPoint | null;
}

/**
 * Computes conservative world tile bounds that encompass all visible tiles,
 * explicitly accounting for elevation lift (up to Z=2), 32px vertical side faces,
 * and neighbor overlap margins so tall elevated tiles are never culled early.
 */
function computeVisibleWorldBounds(
  camera: IsometricCamera,
  viewportW: number,
  viewportH: number
): VisibleBounds {
  const halfW = (viewportW * 0.5) / camera.zoom;
  const halfH = (viewportH * 0.5) / camera.zoom;

  const left = camera.x - halfW - TILE_WIDTH * 1.5 - TREE_WIDTH * 0.5;
  const right = camera.x + halfW + TILE_WIDTH * 1.5 + TREE_WIDTH * 0.5;
  const top = camera.y - halfH - ELEVATION_STEP * 2 - 48;
  // Include full 43px tree sprite height so trees below the bottom edge remain visible
  // whenever their upper canopy extends into the viewport
  const bottom =
    camera.y + halfH + ELEVATION_STEP * 3 + TILE_HEIGHT * 2 + TREE_HEIGHT;

  const corners = [
    screenToWorldPlane(left, top, 0),
    screenToWorldPlane(right, top, 0),
    screenToWorldPlane(left, bottom, 2),
    screenToWorldPlane(right, bottom, 2),
    screenToWorldPlane(left, top, 2),
    screenToWorldPlane(right, bottom, 0),
  ];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }

  return {
    minX: Math.floor(minX) - 3,
    maxX: Math.ceil(maxX) + 4,
    minY: Math.floor(minY) - 3,
    maxY: Math.ceil(maxY) + 4,
  };
}

/**
 * Renders pixel-aligned procedural vertical side faces for exposed cliff walls
 * using integer 2px-wide stepped columns aligned directly beneath the 32x16 top diamond,
 * plus subtle crisp edge definition without heavy black outlines.
 */
function drawProceduralSides(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  sideLeft: number,
  sideRight: number,
  exposeLeftCorner: boolean,
  exposeRightCorner: boolean,
  palette: BiomeSidePalette
): void {
  const baseX = Math.round(sx);
  const baseY = Math.round(sy);
  const exposeCenterRidge = sideLeft > 0 && sideRight > 0;

  if (sideLeft > 0) {
    const wallHeight = sideLeft * ELEVATION_STEP;
    const lipHeight = Math.min(wallHeight, 6);
    const bodyHeight = wallHeight - lipHeight;

    // 1px subtle drop-off edge line directly beneath the top diamond
    ctx.fillStyle = palette.rimShade;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 9 + i, 2, 1);
    }

    // Overhang grass/snow lip
    if (lipHeight > 1) {
      ctx.fillStyle = palette.leftLip;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 10 + i, 2, lipHeight - 1);
      }
    }

    // Earth/rock side body
    if (bodyHeight > 0) {
      ctx.fillStyle = palette.leftBody;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 9 + i + lipHeight, 2, bodyHeight);
      }
      // Subtle 1px horizontal strata highlights for crisp pixel-art rock layering
      if (bodyHeight >= 5) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        for (let i = 0; i < 8; i++) {
          ctx.fillRect(baseX - 16 + i * 2, baseY + 12 + i + lipHeight, 2, 1);
        }
      }
      if (bodyHeight >= 18) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.08)';
        for (let i = 0; i < 8; i++) {
          ctx.fillRect(baseX - 16 + i * 2, baseY + 19 + i + lipHeight, 2, 1);
        }
      }
    }

    // Crisp 1px base contact crease on the bottom pixel row of the cliff
    ctx.fillStyle = palette.cliffCrease;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 7 + i + wallHeight, 2, 1);
    }

    // Exposed outer vertical corner outline when the cliff turns back on the left
    if (exposeLeftCorner) {
      ctx.fillStyle = palette.cornerEdge;
      ctx.fillRect(baseX - 16, baseY + 9, 1, wallHeight - 1);
    }
  }

  if (sideRight > 0) {
    const wallHeight = sideRight * ELEVATION_STEP;
    const lipHeight = Math.min(wallHeight, 6);
    const bodyHeight = wallHeight - lipHeight;

    ctx.fillStyle = palette.rimShade;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX + i * 2, baseY + 16 - i, 2, 1);
    }

    if (lipHeight > 1) {
      ctx.fillStyle = palette.rightLip;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX + i * 2, baseY + 17 - i, 2, lipHeight - 1);
      }
    }

    if (bodyHeight > 0) {
      ctx.fillStyle = palette.rightBody;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX + i * 2, baseY + 16 - i + lipHeight, 2, bodyHeight);
      }
      if (bodyHeight >= 5) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.09)';
        for (let i = 0; i < 8; i++) {
          ctx.fillRect(baseX + i * 2, baseY + 19 - i + lipHeight, 2, 1);
        }
      }
      if (bodyHeight >= 18) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
        for (let i = 0; i < 8; i++) {
          ctx.fillRect(baseX + i * 2, baseY + 26 - i + lipHeight, 2, 1);
        }
      }
    }

    ctx.fillStyle = palette.cliffCrease;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX + i * 2, baseY + 14 - i + wallHeight, 2, 1);
    }

    // Exposed outer vertical corner outline when the cliff turns back on the right
    if (exposeRightCorner) {
      ctx.fillStyle = palette.cornerEdge;
      ctx.fillRect(baseX + 15, baseY + 9, 1, wallHeight - 1);
    }
  }

  // Subtle center vertical ridge where left and right cliff faces meet on a protruding corner
  if (exposeCenterRidge) {
    const sharedHeight = Math.min(sideLeft, sideRight) * ELEVATION_STEP;
    ctx.fillStyle = palette.cliffCrease;
    ctx.fillRect(baseX, baseY + 16, 1, sharedHeight - 1);
  }
}

/**
 * Draws crisp 1px edge highlights along the back ridges of elevated tiles
 * so stacked elevation boundaries remain clearly readable against lower terrain behind them.
 */
function drawRaisedBackEdgeHighlights(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  raisedBackLeft: boolean,
  raisedBackRight: boolean,
  palette: BiomeSidePalette
): void {
  const baseX = Math.round(sx);
  const baseY = Math.round(sy);

  if (raisedBackLeft) {
    ctx.fillStyle = palette.rimHighlight;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 7 - i, 2, 1);
    }
  }

  if (raisedBackRight) {
    ctx.fillStyle = palette.rimShade;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX + i * 2, baseY + i, 2, 1);
    }
  }
}

function drawTargetMarker(
  ctx: CanvasRenderingContext2D,
  target: TargetHighlight,
  pulsePhase: number
): void {
  const top = worldToScreen(target.x, target.y, target.z);
  const cx = Math.round(top.x);
  const cy = Math.round(top.y) + 8;
  const alpha = 0.55 + 0.3 * Math.sin(pulsePhase * 5);

  ctx.save();
  ctx.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 5);
  ctx.lineTo(cx + 10, cy);
  ctx.lineTo(cx, cy + 5);
  ctx.lineTo(cx - 10, cy);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function drawCharacter(
  ctx: CanvasRenderingContext2D,
  char: CharacterRenderPayload
): void {
  const pos = worldToScreen(char.worldX, char.worldY, char.worldZ);
  // Anchor feet cleanly at the tile diamond center (pos.x, pos.y + 8)
  const footX = pos.x;
  const footY = pos.y + TILE_HEIGHT * 0.5;

  // Compact, subtle pixel shadow directly beneath the feet
  ctx.fillStyle = 'rgba(14, 22, 30, 0.24)';
  ctx.fillRect(Math.round(footX - 3), Math.round(footY - 1), 6, 2);

  const drawX = Math.round(footX - char.sprite.width * 0.5);
  const drawY = Math.round(footY - char.sprite.height + 1);
  ctx.drawImage(char.sprite, drawX, drawY);
}

/**
 * Finds and redraws any elevated terrain tiles (z > entity.groundZ) located in front
 * of a lower-elevation upright entity whose top diamond or exposed cliff walls overlap
 * the entity's screen bounding box. Flat ground tiles at z <= entity.groundZ are never
 * included, preventing floor clipping during movement in any direction.
 */
function applyRaisedTerrainOcclusion(
  ctx: CanvasRenderingContext2D,
  entity: UprightEntity,
  chunkManager: ChunkManager,
  assets: TerrainAssets,
  tileOpacities?: Map<string, number>
): void {
  const minD = Math.floor(entity.depth) + 1;
  const maxD = Math.ceil(entity.depth) + 6;
  const baseU = Math.round(entity.screenX / (TILE_WIDTH * 0.5));
  const minU = baseU - 2;
  const maxU = baseU + 2;

  const occluders: Array<{ wx: number; wy: number; z: Elevation; d: number }> = [];

  for (let d = minD; d <= maxD; d++) {
    for (let u = minU; u <= maxU; u++) {
      if (((d + u) & 1) !== 0) continue;
      const wx = (d + u) >> 1;
      const wy = (d - u) >> 1;
      if (entity.skipTile && entity.skipTile.x === wx && entity.skipTile.y === wy) {
        continue;
      }

      const tz = chunkManager.getElevationAt(wx, wy);
      if (tz <= entity.groundZ + 0.02) continue;

      const tPos = worldToScreen(wx, wy, tz);
      const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1);
      const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy);
      const maxWall = Math.max(0, tz - neighborLeftZ, tz - neighborRightZ) * ELEVATION_STEP;

      const tLeft = tPos.x - TILE_WIDTH * 0.5;
      const tRight = tPos.x + TILE_WIDTH * 0.5;
      const tTop = tPos.y;
      const tBottom = tPos.y + TILE_HEIGHT + maxWall;

      if (
        tRight <= entity.bbox.left ||
        tLeft >= entity.bbox.right ||
        tBottom <= entity.bbox.top ||
        tTop >= entity.bbox.bottom
      ) {
        continue;
      }

      occluders.push({ wx, wy, z: tz, d });
    }
  }

  if (occluders.length === 0) {
    return;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(
    entity.bbox.left,
    entity.bbox.top,
    entity.bbox.right - entity.bbox.left,
    entity.bbox.bottom - entity.bbox.top
  );
  ctx.clip();

  for (const occ of occluders) {
    const { wx, wy, z } = occ;
    const biome = chunkManager.getBiomeAt(wx, wy);
    const topImg = getBiomeTileImage(assets, biome);
    const sidePalette = getBiomeSidePalette(assets, biome);
    const pos = worldToScreen(wx, wy, z);
    const drawX = Math.round(pos.x - TILE_WIDTH * 0.5);
    const drawY = Math.round(pos.y);

    const fadeAlpha = tileOpacities?.get(`${wx},${wy}`);
    const hasFade = fadeAlpha !== undefined && fadeAlpha < 0.999;

    if (hasFade) {
      ctx.save();
      ctx.globalAlpha = fadeAlpha;
    }

    // Clip top tile to its exact 32x16 diamond so its 16px lower skirt never leaks
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
    ctx.lineTo(pos.x + TILE_WIDTH * 0.5, pos.y + TILE_HEIGHT * 0.5);
    ctx.lineTo(pos.x, pos.y + TILE_HEIGHT);
    ctx.lineTo(pos.x - TILE_WIDTH * 0.5, pos.y + TILE_HEIGHT * 0.5);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(topImg, drawX, drawY);
    ctx.restore();

    const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1);
    const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy);
    const backLeftZ = chunkManager.getElevationAt(wx - 1, wy);
    const backRightZ = chunkManager.getElevationAt(wx, wy - 1);
    const sideLeft = z - neighborLeftZ;
    const sideRight = z - neighborRightZ;

    if (sideLeft > 0 || sideRight > 0) {
      drawProceduralSides(
        ctx,
        pos.x,
        pos.y,
        sideLeft,
        sideRight,
        sideLeft > 0 && z > backLeftZ,
        sideRight > 0 && z > backRightZ,
        sidePalette
      );
    }

    if (z > backLeftZ || z > backRightZ) {
      drawRaisedBackEdgeHighlights(
        ctx,
        pos.x,
        pos.y,
        z > backLeftZ,
        z > backRightZ,
        sidePalette
      );
    }

    if (hasFade) {
      ctx.restore();
    }
  }

  ctx.restore();
}

const spriteAlphaCache = new WeakMap<
  HTMLImageElement | HTMLCanvasElement,
  { w: number; h: number; alpha: Uint8Array }
>();

function getSpriteAlphaMask(
  source: HTMLImageElement | HTMLCanvasElement
): { w: number; h: number; alpha: Uint8Array } | null {
  const cached = spriteAlphaCache.get(source);
  if (cached) return cached;

  const w =
    source instanceof HTMLImageElement
      ? source.naturalWidth || source.width
      : source.width;
  const h =
    source instanceof HTMLImageElement
      ? source.naturalHeight || source.height
      : source.height;
  if (w <= 0 || h <= 0) return null;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    const alpha = new Uint8Array(w * h);
    for (let i = 0; i < alpha.length; i++) {
      alpha[i] = data[i * 4 + 3];
    }
    const mask = { w, h, alpha };
    spriteAlphaCache.set(source, mask);
    return mask;
  } catch {
    return null;
  }
}

function isOpaqueSpritePixel(
  source: HTMLImageElement | HTMLCanvasElement,
  drawX: number,
  drawY: number,
  logicalX: number,
  logicalY: number
): boolean {
  const mask = getSpriteAlphaMask(source);
  if (!mask) return true;
  const px = Math.floor(logicalX - drawX);
  const py = Math.floor(logicalY - drawY);
  if (px < 0 || px >= mask.w || py < 0 || py >= mask.h) {
    return false;
  }
  return mask.alpha[py * mask.w + px] > 0;
}

function isPointOccludedByRaisedTerrain(
  logicalX: number,
  logicalY: number,
  entity: UprightEntity,
  chunkManager: ChunkManager
): boolean {
  const minD = Math.floor(entity.depth) + 1;
  const maxD = Math.ceil(entity.depth) + 6;
  const baseU = Math.round(entity.screenX / (TILE_WIDTH * 0.5));
  const minU = baseU - 2;
  const maxU = baseU + 2;

  for (let d = minD; d <= maxD; d++) {
    for (let u = minU; u <= maxU; u++) {
      if (((d + u) & 1) !== 0) continue;
      const wx = (d + u) >> 1;
      const wy = (d - u) >> 1;
      if (entity.skipTile && entity.skipTile.x === wx && entity.skipTile.y === wy) {
        continue;
      }

      const tz = chunkManager.getElevationAt(wx, wy);
      if (tz <= entity.groundZ + 0.02) continue;

      if (isPointInTileDiamond(logicalX, logicalY, wx, wy, tz)) {
        return true;
      }

      const top = worldToScreen(wx, wy, tz);
      const relX = logicalX - top.x;
      if (Math.abs(relX) > TILE_WIDTH * 0.5) continue;

      const edgeY =
        relX < 0
          ? top.y + TILE_HEIGHT * 0.5 + (relX + TILE_WIDTH * 0.5) * 0.5
          : top.y + TILE_HEIGHT - relX * 0.5;
      const sideHeight =
        relX < 0
          ? tz - chunkManager.getElevationAt(wx, wy + 1)
          : tz - chunkManager.getElevationAt(wx + 1, wy);

      if (
        sideHeight > 0 &&
        logicalY >= edgeY &&
        logicalY <= edgeY + sideHeight * ELEVATION_STEP
      ) {
        return true;
      }
    }
  }

  return false;
}

function createCharacterEntity(character: CharacterRenderPayload): UprightEntity {
  const charPos = worldToScreen(character.worldX, character.worldY, character.worldZ);
  const footX = charPos.x;
  const footY = charPos.y + TILE_HEIGHT * 0.5;
  const charDrawX = Math.round(footX - character.sprite.width * 0.5);
  const charDrawY = Math.round(footY - character.sprite.height + 1);
  const charDepth = character.depthOrder ?? character.worldX + character.worldY;

  return {
    kind: 'character',
    worldX: character.worldX,
    worldY: character.worldY,
    groundZ: character.occlusionZ ?? character.worldZ,
    depth: charDepth,
    screenX: footX,
    screenY: footY,
    bbox: {
      left: Math.min(charDrawX, Math.round(footX - 3)),
      top: charDrawY,
      right: Math.max(charDrawX + character.sprite.width, Math.round(footX + 3)),
      bottom: Math.max(charDrawY + character.sprite.height, Math.round(footY + 1)),
    },
    treeDrawX: charDrawX,
    treeDrawY: charDrawY,
    character,
    skipTile: character.activeClimbTarget ?? null,
  };
}

function sortUprightEntities(entities: UprightEntity[]): void {
  entities.sort((a, b) => {
    if (Math.abs(a.depth - b.depth) > 1e-4) {
      return a.depth - b.depth;
    }
    if (Math.abs(a.groundZ - b.groundZ) > 1e-4) {
      return a.groundZ - b.groundZ;
    }
    if (Math.abs(a.screenY - b.screenY) > 1e-4) {
      return a.screenY - b.screenY;
    }
    if (a.kind !== b.kind) {
      return a.kind === 'tree' ? -1 : 1;
    }
    return a.screenX - b.screenX;
  });
}

/**
 * Hit-tests logical screen coordinates against visible trees (sprite pixels first
 * in front-to-back order, then the logical ground tile) while respecting character
 * foreground priority and raised terrain occlusion.
 */
export function pickTreeAtScreen(
  logicalX: number,
  logicalY: number,
  camera: IsometricCamera,
  viewportW: number,
  viewportH: number,
  chunkManager: ChunkManager,
  assets: TerrainAssets,
  character: CharacterRenderPayload | null,
  highlightedTree: GridPoint | null = null
): GridPoint | null {
  const bounds = computeVisibleWorldBounds(camera, viewportW, viewportH);
  const minD = bounds.minX + bounds.minY;
  const maxD = bounds.maxX + bounds.maxY;

  const uprightEntities: UprightEntity[] = [];

  for (let d = minD; d <= maxD; d++) {
    const startX = Math.max(bounds.minX, d - bounds.maxY);
    const endX = Math.min(bounds.maxX, d - bounds.minY);

    for (let wx = startX; wx <= endX; wx++) {
      const wy = d - wx;
      const vegVariant = chunkManager.getVegetationAt(wx, wy);
      if (vegVariant === 0) continue;

      const biome = chunkManager.getBiomeAt(wx, wy);
      const isHighlighted =
        highlightedTree !== null &&
        highlightedTree.x === wx &&
        highlightedTree.y === wy;
      const vegSpec = chunkManager.vegetationRegistry.getSpriteSpec(
        assets,
        biome,
        vegVariant,
        isHighlighted
      );
      if (!vegSpec) continue;

      const z = chunkManager.getElevationAt(wx, wy);
      const pos = worldToScreen(wx, wy, z);
      const drawX = Math.round(pos.x - TILE_WIDTH * 0.5);
      const drawY = Math.round(pos.y);
      const tileCenterX = drawX + TILE_WIDTH * 0.5;
      const tileCenterY = drawY + TILE_HEIGHT * 0.5;
      const vegDrawX = tileCenterX - vegSpec.anchorX;
      const vegDrawY = tileCenterY - vegSpec.anchorY;

      uprightEntities.push({
        kind: 'tree',
        worldX: wx,
        worldY: wy,
        groundZ: z,
        depth: d,
        screenX: tileCenterX,
        screenY: tileCenterY,
        bbox: {
          left: Math.floor(vegDrawX),
          top: Math.floor(vegDrawY),
          right: Math.ceil(vegDrawX + vegSpec.width),
          bottom: Math.ceil(vegDrawY + vegSpec.height),
        },
        treeImg: vegSpec.image,
        treeDrawX: vegDrawX,
        treeDrawY: vegDrawY,
      });
    }
  }

  if (character) {
    uprightEntities.push(createCharacterEntity(character));
  }

  sortUprightEntities(uprightEntities);

  // Check visible sprites front-to-back
  for (let i = uprightEntities.length - 1; i >= 0; i--) {
    const entity = uprightEntities[i];
    if (
      logicalX < entity.bbox.left ||
      logicalX >= entity.bbox.right ||
      logicalY < entity.bbox.top ||
      logicalY >= entity.bbox.bottom
    ) {
      continue;
    }

    if (isPointOccludedByRaisedTerrain(logicalX, logicalY, entity, chunkManager)) {
      continue;
    }

    if (entity.kind === 'character' && entity.character) {
      if (
        isOpaqueSpritePixel(
          entity.character.sprite,
          entity.treeDrawX!,
          entity.treeDrawY!,
          logicalX,
          logicalY
        )
      ) {
        return null;
      }
      continue;
    }

    if (entity.kind === 'tree' && entity.treeImg) {
      if (
        isOpaqueSpritePixel(
          entity.treeImg,
          entity.treeDrawX!,
          entity.treeDrawY!,
          logicalX,
          logicalY
        )
      ) {
        return { x: entity.worldX, y: entity.worldY };
      }
    }
  }

  // Fallback: also allow selecting a tree by tapping anywhere on its logical ground tile
  const pickedTile = pickTileAtScreen(logicalX, logicalY, (tx, ty) =>
    chunkManager.getElevationAt(tx, ty, true)
  );
  if (chunkManager.getTreeAt(pickedTile.x, pickedTile.y, true) !== TreeType.None) {
    return { x: pickedTile.x, y: pickedTile.y };
  }

  return null;
}

/**
 * Renders the isometric world using a clean two-pass pipeline:
 * 1. Terrain floor tiles, exposed vertical cliff walls, back edge highlights, and ground target marker.
 * 2. Unified depth-sorted upright objects (trees + character) ordered by logical ground position,
 *    with raised-terrain occlusion masking so higher cliffs occlude behind them while flat ground
 *    never clips the character.
 */
export function renderIsometricWorld(
  ctx: CanvasRenderingContext2D,
  pixelW: number,
  pixelH: number,
  camera: IsometricCamera,
  chunkManager: ChunkManager,
  assets: TerrainAssets,
  character: CharacterRenderPayload | null,
  targetHighlight: TargetHighlight | null = null,
  timeSeconds = 0,
  tileOpacities?: Map<string, number>,
  dpr = 1,
  highlightedTree: GridPoint | null = null
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#111921';
  ctx.fillRect(0, 0, pixelW, pixelH);

  // Uniform isotropic 2:1 isometric transform snapped to device pixels
  const totalScale = camera.zoom * dpr;
  const offsetX = Math.round(pixelW * 0.5 - camera.x * totalScale);
  const offsetY = Math.round(pixelH * 0.5 - camera.y * totalScale);
  ctx.setTransform(totalScale, 0, 0, totalScale, offsetX, offsetY);
  ctx.imageSmoothingEnabled = false;

  const logicalW = pixelW / dpr;
  const logicalH = pixelH / dpr;
  const bounds = computeVisibleWorldBounds(camera, logicalW, logicalH);
  const minD = bounds.minX + bounds.minY;
  const maxD = bounds.maxX + bounds.maxY;

  const uprightEntities: UprightEntity[] = [];

  // Pass 1: Render complete terrain tiles, cliff sides, and ground target ring
  for (let d = minD; d <= maxD; d++) {
    const startX = Math.max(bounds.minX, d - bounds.maxY);
    const endX = Math.min(bounds.maxX, d - bounds.minY);

    for (let wx = startX; wx <= endX; wx++) {
      const wy = d - wx;
      const z = chunkManager.getElevationAt(wx, wy);
      const biome = chunkManager.getBiomeAt(wx, wy);
      const topImg = getBiomeTileImage(assets, biome);
      const sidePalette = getBiomeSidePalette(assets, biome);

      const pos = worldToScreen(wx, wy, z);
      const drawX = Math.round(pos.x - TILE_WIDTH * 0.5);
      const drawY = Math.round(pos.y);

      const fadeAlpha = tileOpacities?.get(`${wx},${wy}`);
      const hasFade = fadeAlpha !== undefined && fadeAlpha < 0.999;

      if (hasFade) {
        ctx.save();
        ctx.globalAlpha = fadeAlpha;
      }

      // Draw original supplied biome tile uncropped and undistorted
      ctx.drawImage(topImg, drawX, drawY);

      const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1);
      const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy);
      const backLeftZ = chunkManager.getElevationAt(wx - 1, wy);
      const backRightZ = chunkManager.getElevationAt(wx, wy - 1);
      const sideLeft = z - neighborLeftZ;
      const sideRight = z - neighborRightZ;

      if (sideLeft > 0 || sideRight > 0) {
        drawProceduralSides(
          ctx,
          pos.x,
          pos.y,
          sideLeft,
          sideRight,
          sideLeft > 0 && z > backLeftZ,
          sideRight > 0 && z > backRightZ,
          sidePalette
        );
      }

      if (z > backLeftZ || z > backRightZ) {
        drawRaisedBackEdgeHighlights(
          ctx,
          pos.x,
          pos.y,
          z > backLeftZ,
          z > backRightZ,
          sidePalette
        );
      }

      if (hasFade) {
        ctx.restore();
      }

      if (targetHighlight && targetHighlight.x === wx && targetHighlight.y === wy) {
        drawTargetMarker(ctx, targetHighlight, timeSeconds);
      }

      const vegVariant = chunkManager.getVegetationAt(wx, wy);
      if (vegVariant !== 0) {
        const isHighlighted =
          highlightedTree !== null &&
          highlightedTree.x === wx &&
          highlightedTree.y === wy;
        const vegSpec = chunkManager.vegetationRegistry.getSpriteSpec(
          assets,
          biome,
          vegVariant,
          isHighlighted
        );
        if (vegSpec) {
          // Reuse the terrain tile's exact projected diamond center
          const tileCenterX = drawX + TILE_WIDTH * 0.5;
          const tileCenterY = drawY + TILE_HEIGHT * 0.5;
          const vegDrawX = tileCenterX - vegSpec.anchorX;
          const vegDrawY = tileCenterY - vegSpec.anchorY;

          uprightEntities.push({
            kind: 'tree',
            worldX: wx,
            worldY: wy,
            groundZ: z,
            depth: d,
            screenX: tileCenterX,
            screenY: tileCenterY,
            bbox: {
              left: Math.floor(vegDrawX),
              top: Math.floor(vegDrawY),
              right: Math.ceil(vegDrawX + vegSpec.width),
              bottom: Math.ceil(vegDrawY + vegSpec.height),
            },
            treeImg: vegSpec.image,
            treeDrawX: vegDrawX,
            treeDrawY: vegDrawY,
          });
        }
      }
    }
  }

  // Pass 2: Add character and depth-sort all upright entities by ground position
  if (character) {
    uprightEntities.push(createCharacterEntity(character));
  }

  sortUprightEntities(uprightEntities);

  for (const entity of uprightEntities) {
    if (entity.kind === 'character' && entity.character) {
      drawCharacter(ctx, entity.character);
    } else if (entity.kind === 'tree' && entity.treeImg) {
      ctx.drawImage(entity.treeImg, entity.treeDrawX!, entity.treeDrawY!);
    }

    // Apply raised-cliff occlusion only from higher tiles (tz > groundZ) in front
    applyRaisedTerrainOcclusion(ctx, entity, chunkManager, assets, tileOpacities);
  }

  ctx.restore();
}
