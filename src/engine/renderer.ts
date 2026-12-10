import {
  ELEVATION_STEP,
  Elevation,
  GridPoint,
  MAX_ELEVATION,
  MIN_ELEVATION,
  SEA_LEVEL,
  TILE_HEIGHT,
  TILE_WIDTH,
  TREE_HEIGHT,
  TREE_WIDTH,
  WATER_SURFACE_Y_OFFSET,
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
  renderZ?: number;
  isSwimming?: boolean;
  isMoving?: boolean;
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

const UNDERWATER_DEPTH_OVERLAYS: ReadonlyArray<number> = [
  0,    // depth 1 (-1): bright & clear
  0.12, // depth 2 (-2): bright & clear
  0.24, // depth 3 (-3): rgba(8, 35, 62, 0.24)
  0.36, // depth 4 (-4): rgba(8, 35, 62, 0.36)
  0.48, // depth 5 (-5): rgba(8, 35, 62, 0.48)
  0.55, // depth 6 (-6): rgba(8, 35, 62, 0.55)
];

const underwaterDepthSpriteCache = new WeakMap<
  HTMLImageElement,
  HTMLCanvasElement[]
>();
let reusableWaterSheetCanvas: HTMLCanvasElement | null = null;

function getUnderwaterDepthSprites(
  underwaterImage: HTMLImageElement
): HTMLCanvasElement[] {
  const cached = underwaterDepthSpriteCache.get(underwaterImage);
  if (cached) return cached;

  const w = underwaterImage.naturalWidth || TILE_WIDTH;
  const h = underwaterImage.naturalHeight || TILE_WIDTH;
  const variants: HTMLCanvasElement[] = [];

  for (let i = 0; i < UNDERWATER_DEPTH_OVERLAYS.length; i++) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cctx = c.getContext('2d');
    if (cctx) {
      cctx.imageSmoothingEnabled = false;
      cctx.drawImage(underwaterImage, 0, 0);
      const darkAlpha = UNDERWATER_DEPTH_OVERLAYS[i];
      if (darkAlpha > 0) {
        cctx.globalCompositeOperation = 'source-atop';
        cctx.fillStyle = `rgba(8, 35, 62, ${darkAlpha.toFixed(2)})`;
        cctx.fillRect(0, 0, w, h);
        cctx.globalCompositeOperation = 'source-over';
      }
    }
    variants.push(c);
  }

  underwaterDepthSpriteCache.set(underwaterImage, variants);
  return variants;
}

export function warmRenderCaches(assets: TerrainAssets): void {
  if (typeof document === 'undefined') return;
  getUnderwaterDepthSprites(assets.underwaterImage);
}

function getWaterSheetCanvas(
  pixelW: number,
  pixelH: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!reusableWaterSheetCanvas) {
    reusableWaterSheetCanvas = document.createElement('canvas');
  }
  if (
    reusableWaterSheetCanvas.width !== pixelW ||
    reusableWaterSheetCanvas.height !== pixelH
  ) {
    reusableWaterSheetCanvas.width = pixelW;
    reusableWaterSheetCanvas.height = pixelH;
  }
  return reusableWaterSheetCanvas;
}

/**
 * Computes conservative world tile bounds that encompass all visible tiles,
 * accounting for both deep underwater seabeds (MIN_ELEVATION) and tall mountain
 * peaks (MAX_ELEVATION) plus 2-3 tile camera culling margins.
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
  const top = camera.y - halfH - ELEVATION_STEP * MAX_ELEVATION - 48;
  const bottom =
    camera.y +
    halfH +
    ELEVATION_STEP * (MAX_ELEVATION + 1) +
    Math.abs(MIN_ELEVATION) * ELEVATION_STEP +
    WATER_SURFACE_Y_OFFSET +
    TILE_HEIGHT * 2 +
    TREE_HEIGHT;

  const corners = [
    screenToWorldPlane(left, top, MIN_ELEVATION),
    screenToWorldPlane(right, top, MIN_ELEVATION),
    screenToWorldPlane(left, top, 0),
    screenToWorldPlane(right, top, 0),
    screenToWorldPlane(left, top, MAX_ELEVATION),
    screenToWorldPlane(left, bottom, MAX_ELEVATION),
    screenToWorldPlane(right, bottom, MAX_ELEVATION),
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
    minX: Math.floor(minX) - 2,
    maxX: Math.ceil(maxX) + 3,
    minY: Math.floor(minY) - 2,
    maxY: Math.ceil(maxY) + 3,
  };
}

/**
 * Helper to fill a 32x16 isometric pixel diamond at (drawX, drawY) cleanly.
 */
function fillIsoDiamondPixels(
  ctx: CanvasRenderingContext2D,
  drawX: number,
  drawY: number,
  fillStyle: string
): void {
  ctx.fillStyle = fillStyle;
  for (let row = 0; row < 8; row++) {
    const w = (row + 1) * 4;
    const x = drawX + 14 - row * 2;
    ctx.fillRect(x, drawY + row, w, 1);
  }
  for (let row = 8; row < 16; row++) {
    const w = (16 - row) * 4;
    const x = drawX + (row - 8) * 2;
    ctx.fillRect(x, drawY + row, w, 1);
  }
}

/**
 * Layer 4 Height-Based Shading: applies +2.5% brightness stepping per
 * elevation step above Sea Level (0) up to +6 strictly inside the 32x16 diamond.
 */
function drawElevationShading(
  ctx: CanvasRenderingContext2D,
  drawX: number,
  drawY: number,
  z: Elevation
): void {
  if (z <= SEA_LEVEL) return;
  const alpha = Math.min(0.18, z * 0.025);
  fillIsoDiamondPixels(ctx, drawX, drawY, `rgba(255, 253, 245, ${alpha.toFixed(3)})`);
}

/**
 * Renders pixel-aligned vertical side faces for exposed cliff walls and 7px
 * recessed shoreline banks in integer pixel height, including crisp 1px top-front
 * rim highlights and shoreline dark-teal contact shadows where banks meet water.
 */
function drawProceduralSides(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  sideLeftPx: number,
  sideRightPx: number,
  exposeLeftCorner: boolean,
  exposeRightCorner: boolean,
  palette: BiomeSidePalette,
  waterContactLeft = false,
  waterContactRight = false
): void {
  const baseX = Math.round(sx);
  const baseY = Math.round(sy);
  const exposeCenterRidge = sideLeftPx > 0 && sideRightPx > 0;

  if (sideLeftPx > 0) {
    const wallHeight = Math.round(sideLeftPx);
    const lipHeight = Math.min(wallHeight, 6);
    const bodyHeight = wallHeight - lipHeight;

    ctx.save();
    ctx.globalAlpha *= 0.45;
    ctx.fillStyle = palette.rimHighlight;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 8 + i, 2, 1);
    }
    ctx.restore();

    ctx.fillStyle = palette.rimShade;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 9 + i, 2, 1);
    }

    if (lipHeight > 1) {
      ctx.fillStyle = palette.leftLip;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 10 + i, 2, lipHeight - 1);
      }
    }

    if (bodyHeight > 0) {
      ctx.fillStyle = palette.leftBody;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 9 + i + lipHeight, 2, bodyHeight);
      }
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

    if (waterContactLeft) {
      // Crisp 1px dark-teal shoreline contact shadow along the recessed water surface
      ctx.fillStyle = 'rgba(10, 48, 56, 0.58)';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 8 + i + wallHeight, 2, 1);
      }
    } else {
      ctx.fillStyle = 'rgba(10, 14, 22, 0.36)';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 7 + i + wallHeight, 2, 1);
      }
      ctx.fillStyle = 'rgba(10, 14, 22, 0.16)';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 8 + i + wallHeight, 2, 1);
      }
    }

    if (exposeLeftCorner && wallHeight > 1) {
      ctx.fillStyle = palette.cornerEdge;
      ctx.fillRect(baseX - 16, baseY + 9, 1, wallHeight - 1);
    }
  }

  if (sideRightPx > 0) {
    const wallHeight = Math.round(sideRightPx);
    const lipHeight = Math.min(wallHeight, 6);
    const bodyHeight = wallHeight - lipHeight;

    ctx.save();
    ctx.globalAlpha *= 0.32;
    ctx.fillStyle = palette.rimHighlight;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX + i * 2, baseY + 15 - i, 2, 1);
    }
    ctx.restore();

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

    if (waterContactRight) {
      // Crisp 1px dark-teal shoreline contact shadow along the recessed water surface
      ctx.fillStyle = 'rgba(10, 48, 56, 0.62)';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX + i * 2, baseY + 15 - i + wallHeight, 2, 1);
      }
    } else {
      ctx.fillStyle = 'rgba(10, 14, 22, 0.38)';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX + i * 2, baseY + 14 - i + wallHeight, 2, 1);
      }
      ctx.fillStyle = 'rgba(10, 14, 22, 0.18)';
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX + i * 2, baseY + 15 - i + wallHeight, 2, 1);
      }
    }

    if (exposeRightCorner && wallHeight > 1) {
      ctx.fillStyle = palette.cornerEdge;
      ctx.fillRect(baseX + 15, baseY + 9, 1, wallHeight - 1);
    }
  }

  if (exposeCenterRidge) {
    const sharedHeight = Math.min(Math.round(sideLeftPx), Math.round(sideRightPx));
    if (sharedHeight > 1) {
      ctx.fillStyle = palette.cliffCrease;
      ctx.fillRect(baseX, baseY + 16, 1, sharedHeight - 1);
    }
  }
}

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

/**
 * Draws the submerged lower portion of a land shore tile's cliff walls
 * (from the 5px water line down to the submerged neighbor seabed) inside Pass 1A
 * so it shows naturally beneath the 0.58 translucent water surface.
 */
function drawSubmergedShoreWalls(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  z: Elevation,
  neighborLeftZ: Elevation,
  neighborRightZ: Elevation,
  backLeftZ: Elevation,
  backRightZ: Elevation,
  palette: BiomeSidePalette
): void {
  const baseX = Math.round(sx);
  const baseY = Math.round(sy);
  const waterStartOffset = z * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET;

  const leftTotal =
    neighborLeftZ < SEA_LEVEL ? (z - neighborLeftZ) * ELEVATION_STEP : 0;
  const rightTotal =
    neighborRightZ < SEA_LEVEL ? (z - neighborRightZ) * ELEVATION_STEP : 0;

  if (leftTotal > waterStartOffset) {
    const subHeight = leftTotal - waterStartOffset;
    ctx.fillStyle = palette.leftBody;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 8 + i + waterStartOffset, 2, subHeight);
    }
    if (z > backLeftZ) {
      ctx.fillStyle = palette.cornerEdge;
      ctx.fillRect(baseX - 16, baseY + 8 + waterStartOffset, 1, subHeight);
    }
  }

  if (rightTotal > waterStartOffset) {
    const subHeight = rightTotal - waterStartOffset;
    ctx.fillStyle = palette.rightBody;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX + i * 2, baseY + 15 - i + waterStartOffset, 2, subHeight);
    }
    if (z > backRightZ) {
      ctx.fillStyle = palette.cornerEdge;
      ctx.fillRect(baseX + 15, baseY + 8 + waterStartOffset, 1, subHeight);
    }
  }

  const sharedSub = Math.min(leftTotal, rightTotal) - waterStartOffset;
  if (sharedSub > 0) {
    ctx.fillStyle = palette.cliffCrease;
    ctx.fillRect(baseX, baseY + 15 + waterStartOffset, 1, sharedSub);
  }
}

/**
 * Draws subtle stepped edge contrast and vertical extension walls (for 2+ block
 * underwater drops) on underwater-tile.png blocks so multi-layer depth reads clearly.
 */
function drawUnderwaterStepDetails(
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  z: Elevation,
  neighborLeftZ: Elevation,
  neighborRightZ: Elevation,
  backLeftZ: Elevation,
  backRightZ: Elevation,
  underwaterSide: BiomeSidePalette
): void {
  const baseX = Math.round(sx);
  const baseY = Math.round(sy);
  const depth = Math.abs(z);
  const darkAlpha =
    UNDERWATER_DEPTH_OVERLAYS[
      Math.min(UNDERWATER_DEPTH_OVERLAYS.length - 1, Math.max(0, depth - 1))
    ];

  // Extend side walls downward if underwater drop exceeds a single 16px block
  const leftDrop = Math.max(0, z - neighborLeftZ) * ELEVATION_STEP;
  if (leftDrop > ELEVATION_STEP) {
    const extraH = leftDrop - ELEVATION_STEP;
    ctx.fillStyle = underwaterSide.leftBody;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 24 + i, 2, extraH);
    }
    if (darkAlpha > 0) {
      ctx.fillStyle = `rgba(8, 35, 62, ${darkAlpha.toFixed(2)})`;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX - 16 + i * 2, baseY + 24 + i, 2, extraH);
      }
    }
  }

  const rightDrop = Math.max(0, z - neighborRightZ) * ELEVATION_STEP;
  if (rightDrop > ELEVATION_STEP) {
    const extraH = rightDrop - ELEVATION_STEP;
    ctx.fillStyle = underwaterSide.rightBody;
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX + i * 2, baseY + 31 - i, 2, extraH);
    }
    if (darkAlpha > 0) {
      ctx.fillStyle = `rgba(8, 35, 62, ${darkAlpha.toFixed(2)})`;
      for (let i = 0; i < 8; i++) {
        ctx.fillRect(baseX + i * 2, baseY + 31 - i, 2, extraH);
      }
    }
  }

  // Subtle stepped edge highlight along exposed underwater shelf ledges
  if (z > neighborLeftZ) {
    ctx.fillStyle = 'rgba(176, 232, 238, 0.24)';
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 8 + i, 2, 1);
    }
  }
  if (z > neighborRightZ) {
    ctx.fillStyle = 'rgba(130, 198, 210, 0.18)';
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX + i * 2, baseY + 15 - i, 2, 1);
    }
  }
  if (z > backLeftZ) {
    ctx.fillStyle = 'rgba(176, 232, 238, 0.16)';
    for (let i = 0; i < 8; i++) {
      ctx.fillRect(baseX - 16 + i * 2, baseY + 7 - i, 2, 1);
    }
  }
  if (z > backRightZ) {
    ctx.fillStyle = 'rgba(130, 198, 210, 0.14)';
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
  const isWater = target.z < SEA_LEVEL;
  const surfaceZ = Math.max(SEA_LEVEL, target.z);
  const top = worldToScreen(target.x, target.y, surfaceZ);
  const cx = Math.round(top.x);
  const cy = Math.round(top.y) + 8 + (isWater ? WATER_SURFACE_Y_OFFSET : 0);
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

/**
 * Draws a crisp animated pixel-art water ripple ring around the swimming character.
 */
function drawSwimWaterRipples(
  ctx: CanvasRenderingContext2D,
  cx: number,
  waterlineY: number,
  timeSeconds: number,
  isMoving: boolean
): void {
  const speed = isMoving ? 5.2 : 2.6;
  const pulse = Math.sin(timeSeconds * speed);
  const outerHalfW = pulse > 0 ? 6 : 5;
  const innerHalfW = pulse > 0 ? 4 : 3;

  ctx.fillStyle = 'rgba(176, 248, 252, 0.72)';
  ctx.fillRect(cx - outerHalfW, waterlineY, outerHalfW * 2, 1);
  ctx.fillRect(cx - outerHalfW + 1, waterlineY + 1, (outerHalfW - 1) * 2, 1);
  ctx.fillRect(cx - outerHalfW + 1, waterlineY - 1, (outerHalfW - 1) * 2, 1);

  ctx.fillStyle = 'rgba(235, 254, 255, 0.88)';
  ctx.fillRect(cx - innerHalfW - 1, waterlineY, 2, 1);
  ctx.fillRect(cx + innerHalfW - 1, waterlineY, 2, 1);

  if (isMoving) {
    const wakeOffset = pulse > 0 ? 1 : 2;
    ctx.fillStyle = 'rgba(130, 236, 242, 0.52)';
    ctx.fillRect(cx - innerHalfW - wakeOffset, waterlineY + 1, 2, 1);
    ctx.fillRect(cx + innerHalfW + wakeOffset - 2, waterlineY + 1, 2, 1);
  }
}

function drawCharacter(
  ctx: CanvasRenderingContext2D,
  char: CharacterRenderPayload,
  timeSeconds: number
): void {
  const visualZ = char.isSwimming
    ? SEA_LEVEL
    : (char.renderZ ?? Math.max(SEA_LEVEL, char.worldZ));
  const pos = worldToScreen(char.worldX, char.worldY, visualZ);
  const footX = pos.x;
  const footY = pos.y + TILE_HEIGHT * 0.5;

  if (char.isSwimming) {
    const bob = Math.round(Math.sin(timeSeconds * (char.isMoving ? 6.2 : 2.8)));
    const swimShiftX = char.isMoving ? Math.round(Math.cos(timeSeconds * 5.0)) : 0;
    const waterSurfaceCenterY = footY + WATER_SURFACE_Y_OFFSET;
    const waterlineY = Math.round(waterSurfaceCenterY);
    const drawX = Math.round(footX - char.sprite.width * 0.5 + swimShiftX);
    // Keep head, scarf, shoulders, and swimming arms (rows 0..8) cleanly above waterlineY,
    // submerging only the lower legs (rows 9..12) beneath the water surface.
    const drawY = waterlineY - 9 + bob;

    // Submerged lower legs subtly visible beneath the water surface
    const lowerHeight = drawY + char.sprite.height - waterlineY;
    if (lowerHeight > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(drawX - 1, waterlineY, char.sprite.width + 2, lowerHeight + 1);
      ctx.clip();
      ctx.globalAlpha = 0.25;
      ctx.drawImage(char.sprite, drawX, drawY);
      ctx.restore();
    }

    // Upper body (head, shoulders, swimming arms) cleanly above waterline
    const upperHeight = waterlineY - drawY;
    if (upperHeight > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(drawX - 1, drawY - 1, char.sprite.width + 2, upperHeight + 1);
      ctx.clip();
      ctx.drawImage(char.sprite, drawX, drawY);
      ctx.restore();
    }

    drawSwimWaterRipples(
      ctx,
      Math.round(footX + swimShiftX),
      waterlineY,
      timeSeconds,
      Boolean(char.isMoving)
    );
    return;
  }

  // Land character shadow + sprite
  ctx.fillStyle = 'rgba(14, 22, 30, 0.24)';
  ctx.fillRect(Math.round(footX - 3), Math.round(footY - 1), 6, 2);

  const drawX = Math.round(footX - char.sprite.width * 0.5);
  const drawY = Math.round(footY - char.sprite.height + 1);
  ctx.drawImage(char.sprite, drawX, drawY);
}

/**
 * Draws a subtle dark translucent pixel ground shadow beneath tree trunks and cactus bases.
 */
function drawVegetationGroundShadow(
  ctx: CanvasRenderingContext2D,
  screenX: number,
  screenY: number
): void {
  const cx = Math.round(screenX);
  const cy = Math.round(screenY);
  ctx.fillStyle = 'rgba(12, 18, 26, 0.16)';
  ctx.fillRect(cx - 5, cy - 1, 10, 3);
  ctx.fillRect(cx - 3, cy - 2, 6, 5);
  ctx.fillStyle = 'rgba(12, 18, 26, 0.18)';
  ctx.fillRect(cx - 3, cy, 6, 2);
}

/**
 * Finds and redraws any land tiles in front of an upright entity that sit visually
 * higher (tz > entity.groundZ, or tz >= 0 in front of a recessed swimming character).
 */
function applyRaisedTerrainOcclusion(
  ctx: CanvasRenderingContext2D,
  entity: UprightEntity,
  chunkManager: ChunkManager,
  assets: TerrainAssets,
  tileOpacities?: Map<string, number>
): void {
  const isSwimmer = Boolean(entity.character?.isSwimming);
  const minD = Math.floor(entity.depth) + 1;
  const maxD = Math.ceil(entity.depth) + 6;
  const baseU = Math.round(entity.screenX / (TILE_WIDTH * 0.5));
  const minU = baseU - 2;
  const maxU = baseU + 2;

  const cliffOccluders: Array<{ wx: number; wy: number; z: Elevation; d: number }> = [];
  const shoreLevelOccluders: Array<{ wx: number; wy: number; z: Elevation; d: number }> = [];

  for (let d = minD; d <= maxD; d++) {
    if (d <= entity.depth + 1e-4) continue;
    for (let u = minU; u <= maxU; u++) {
      if (((d + u) & 1) !== 0) continue;
      const wx = (d + u) >> 1;
      const wy = (d - u) >> 1;
      if (entity.skipTile && entity.skipTile.x === wx && entity.skipTile.y === wy) {
        continue;
      }

      const tz = chunkManager.getElevationAt(wx, wy, false);
      if (tz < SEA_LEVEL) continue;
      if (!isSwimmer && tz <= entity.groundZ + 0.02) continue;

      const tPos = worldToScreen(wx, wy, tz);
      const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1, false);
      const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy, false);
      const leftWallPx =
        neighborLeftZ < SEA_LEVEL
          ? tz * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
          : Math.max(0, tz - neighborLeftZ) * ELEVATION_STEP;
      const rightWallPx =
        neighborRightZ < SEA_LEVEL
          ? tz * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
          : Math.max(0, tz - neighborRightZ) * ELEVATION_STEP;
      const maxWall = Math.max(leftWallPx, rightWallPx);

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

      if (tz > entity.groundZ + 0.02) {
        cliffOccluders.push({ wx, wy, z: tz, d });
      } else if (isSwimmer) {
        // z === 0 foreground shore banks only mask submerged lower pixels/ripple,
        // never overlapping the swimmer's head, shoulders, or arms above water.
        shoreLevelOccluders.push({ wx, wy, z: tz, d });
      }
    }
  }

  const drawOccluderList = (
    occluders: Array<{ wx: number; wy: number; z: Elevation; d: number }>,
    clipTop: number
  ) => {
    if (occluders.length === 0) return;
    const clipBottom = entity.bbox.bottom;
    if (clipBottom <= clipTop) return;

    ctx.save();
    ctx.beginPath();
    ctx.rect(
      entity.bbox.left,
      clipTop,
      entity.bbox.right - entity.bbox.left,
      clipBottom - clipTop
    );
    ctx.clip();

    for (const occ of occluders) {
      const { wx, wy, z } = occ;
      const biome = chunkManager.getBiomeAt(wx, wy, false);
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

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pos.x, pos.y);
      ctx.lineTo(pos.x + TILE_WIDTH * 0.5, pos.y + TILE_HEIGHT * 0.5);
      ctx.lineTo(pos.x, pos.y + TILE_HEIGHT);
      ctx.lineTo(pos.x - TILE_WIDTH * 0.5, pos.y + TILE_HEIGHT * 0.5);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(topImg, drawX, drawY);
      drawElevationShading(ctx, drawX, drawY, z);
      ctx.restore();

      const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1, false);
      const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy, false);
      const backLeftZ = chunkManager.getElevationAt(wx - 1, wy, false);
      const backRightZ = chunkManager.getElevationAt(wx, wy - 1, false);
      const waterContactLeft = neighborLeftZ < SEA_LEVEL;
      const waterContactRight = neighborRightZ < SEA_LEVEL;
      const sideLeftPx = waterContactLeft
        ? z * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
        : Math.max(0, z - neighborLeftZ) * ELEVATION_STEP;
      const sideRightPx = waterContactRight
        ? z * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
        : Math.max(0, z - neighborRightZ) * ELEVATION_STEP;

      if (sideLeftPx > 0 || sideRightPx > 0) {
        drawProceduralSides(
          ctx,
          pos.x,
          pos.y,
          sideLeftPx,
          sideRightPx,
          sideLeftPx > 0 && z > backLeftZ,
          sideRightPx > 0 && z > backRightZ,
          sidePalette,
          waterContactLeft,
          waterContactRight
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
  };

  drawOccluderList(shoreLevelOccluders, Math.round(entity.screenY - 1));
  drawOccluderList(cliffOccluders, entity.bbox.top);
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
  const isSwimmer = Boolean(entity.character?.isSwimming);
  const minD = Math.floor(entity.depth) + 1;
  const maxD = Math.ceil(entity.depth) + 6;
  const baseU = Math.round(entity.screenX / (TILE_WIDTH * 0.5));
  const minU = baseU - 2;
  const maxU = baseU + 2;

  for (let d = minD; d <= maxD; d++) {
    if (d <= entity.depth + 1e-4) continue;
    for (let u = minU; u <= maxU; u++) {
      if (((d + u) & 1) !== 0) continue;
      const wx = (d + u) >> 1;
      const wy = (d - u) >> 1;
      if (entity.skipTile && entity.skipTile.x === wx && entity.skipTile.y === wy) {
        continue;
      }

      const tz = chunkManager.getElevationAt(wx, wy, false);
      if (tz < SEA_LEVEL) continue;
      if (!isSwimmer && tz <= entity.groundZ + 0.02) continue;
      if (isSwimmer && tz <= entity.groundZ + 0.02 && logicalY < entity.screenY - 1) {
        continue;
      }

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
      const neighborZ =
        relX < 0
          ? chunkManager.getElevationAt(wx, wy + 1, false)
          : chunkManager.getElevationAt(wx + 1, wy, false);
      const wallHeightPx =
        neighborZ < SEA_LEVEL
          ? tz * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
          : (tz - neighborZ) * ELEVATION_STEP;

      if (
        wallHeightPx > 0 &&
        logicalY >= edgeY &&
        logicalY <= edgeY + wallHeightPx
      ) {
        return true;
      }
    }
  }

  return false;
}

function createCharacterEntity(character: CharacterRenderPayload): UprightEntity {
  const isSwim = Boolean(character.isSwimming);
  const visualZ = isSwim
    ? SEA_LEVEL
    : (character.renderZ ?? Math.max(SEA_LEVEL, character.worldZ));
  const charPos = worldToScreen(character.worldX, character.worldY, visualZ);
  const footX = charPos.x;
  const footY =
    charPos.y + TILE_HEIGHT * 0.5 + (isSwim ? WATER_SURFACE_Y_OFFSET : 0);
  const charDrawX = Math.round(footX - character.sprite.width * 0.5);
  const charDrawY = isSwim
    ? Math.round(footY - 9)
    : Math.round(footY - character.sprite.height + 1);
  const charDepth = character.depthOrder ?? character.worldX + character.worldY;

  return {
    kind: 'character',
    worldX: character.worldX,
    worldY: character.worldY,
    groundZ: isSwim ? SEA_LEVEL : (character.occlusionZ ?? visualZ),
    depth: charDepth,
    screenX: footX,
    screenY: footY,
    bbox: {
      left: Math.min(charDrawX - 1, Math.round(footX - 6)),
      top: charDrawY - 2,
      right: Math.max(charDrawX + character.sprite.width + 1, Math.round(footX + 6)),
      bottom: Math.max(charDrawY + character.sprite.height + 1, Math.round(footY + 4)),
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
 * Hit-tests logical screen coordinates against visible trees/cacti (sprite pixels first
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
  chunkManager.ensureChunksForBounds(
    bounds.minX - 1,
    bounds.maxX + 1,
    bounds.minY - 1,
    bounds.maxY + 1
  );

  const minD = bounds.minX + bounds.minY;
  const maxD = bounds.maxX + bounds.maxY;

  const uprightEntities: UprightEntity[] = [];

  for (let d = minD; d <= maxD; d++) {
    const startX = Math.max(bounds.minX, d - bounds.maxY);
    const endX = Math.min(bounds.maxX, d - bounds.minY);

    for (let wx = startX; wx <= endX; wx++) {
      const wy = d - wx;
      const z = chunkManager.getElevationAt(wx, wy, false);
      if (z < SEA_LEVEL) continue;

      const vegVariant = chunkManager.getVegetationAt(wx, wy, false);
      if (vegVariant === 0) continue;

      const biome = chunkManager.getBiomeAt(wx, wy, false);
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

  const pickedTile = pickTileAtScreen(logicalX, logicalY, (tx, ty) =>
    chunkManager.getElevationAt(tx, ty, true)
  );
  if (
    chunkManager.getElevationAt(pickedTile.x, pickedTile.y, true) >= SEA_LEVEL &&
    chunkManager.getVegetationAt(pickedTile.x, pickedTile.y, true) !== 0
  ) {
    return { x: pickedTile.x, y: pickedTile.y };
  }

  return null;
}

/**
 * Renders the isometric world from cached chunks strictly within active camera bounds:
 * - Pass 1A: Recessed (-7 px) seamless water layer — smooth solid shallow-to-deep seabed fills
 *   and a single unified water-tile.png surface sheet composited at 0.72 alpha (zero grid lines).
 * - Pass 1B: Land terrain tiles (z >= 0) with +3% per-step elevation shading, visible shoreline
 *   bank walls dropping 7 px into the lowered water with 1px dark-teal contact shadows, and
 *   crisp 1px top-front rim highlights.
 * - Pass 2: Depth-sorted upright entities (trees, cacti, and walking/swimming character).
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

  const totalScale = camera.zoom * dpr;
  const offsetX = Math.round(pixelW * 0.5 - camera.x * totalScale);
  const offsetY = Math.round(pixelH * 0.5 - camera.y * totalScale);
  ctx.setTransform(totalScale, 0, 0, totalScale, offsetX, offsetY);
  ctx.imageSmoothingEnabled = false;

  const logicalW = pixelW / dpr;
  const logicalH = pixelH / dpr;
  const bounds = computeVisibleWorldBounds(camera, logicalW, logicalH);

  // Guarantee all visible chunks (plus 1-tile neighbor margin) are cached once before drawing
  chunkManager.ensureChunksForBounds(
    bounds.minX - 1,
    bounds.maxX + 1,
    bounds.minY - 1,
    bounds.maxY + 1
  );

  const minD = bounds.minX + bounds.minY;
  const maxD = bounds.maxX + bounds.maxY;

  // Pass 1A: Multi-layer stacked underwater-tile.png blocks + submerged shore banks,
  // topped by the seamless 0.58 translucent #30BFC5 water surface at +5 px.
  const waterSheet = getWaterSheetCanvas(pixelW, pixelH);
  const waterSheetCtx = waterSheet ? waterSheet.getContext('2d') : null;
  if (waterSheetCtx) {
    waterSheetCtx.setTransform(1, 0, 0, 1, 0, 0);
    waterSheetCtx.clearRect(0, 0, pixelW, pixelH);
    waterSheetCtx.setTransform(totalScale, 0, 0, totalScale, offsetX, offsetY);
    waterSheetCtx.imageSmoothingEnabled = false;
  }
  const underwaterDepthSprites = getUnderwaterDepthSprites(assets.underwaterImage);
  let hasVisibleWater = false;

  for (let d = minD; d <= maxD; d++) {
    const startX = Math.max(bounds.minX, d - bounds.maxY);
    const endX = Math.min(bounds.maxX, d - bounds.minY);

    for (let wx = startX; wx <= endX; wx++) {
      const wy = d - wx;
      const z = chunkManager.getElevationAt(wx, wy, false);

      if (z < SEA_LEVEL) {
        hasVisibleWater = true;
        const depthIdx = Math.min(
          underwaterDepthSprites.length - 1,
          Math.max(0, Math.abs(z) - 1)
        );
        const uPos = worldToScreen(wx, wy, z);
        const uDrawX = Math.round(uPos.x - TILE_WIDTH * 0.5);
        const uDrawY = Math.round(uPos.y);

        // Render underwater-tile.png block stacked at its true negative depth
        ctx.drawImage(underwaterDepthSprites[depthIdx], uDrawX, uDrawY);

        const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1, false);
        const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy, false);
        const backLeftZ = chunkManager.getElevationAt(wx - 1, wy, false);
        const backRightZ = chunkManager.getElevationAt(wx, wy - 1, false);

        if (
          z > neighborLeftZ ||
          z > neighborRightZ ||
          z > backLeftZ ||
          z > backRightZ
        ) {
          drawUnderwaterStepDetails(
            ctx,
            uPos.x,
            uPos.y,
            z,
            neighborLeftZ,
            neighborRightZ,
            backLeftZ,
            backRightZ,
            assets.underwaterSide
          );
        }

        // Compose flat 32x16 #30BFC5 water surface at +5px onto offscreen waterSheet
        if (waterSheetCtx) {
          const wPos = worldToScreen(wx, wy, SEA_LEVEL);
          waterSheetCtx.drawImage(
            assets.waterImage,
            Math.round(wPos.x - TILE_WIDTH * 0.5),
            Math.round(wPos.y + WATER_SURFACE_Y_OFFSET)
          );
        }
      } else {
        // Draw submerged lower bank walls of shore tiles beneath the translucent water
        const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1, false);
        const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy, false);
        if (neighborLeftZ < SEA_LEVEL || neighborRightZ < SEA_LEVEL) {
          const biome = chunkManager.getBiomeAt(wx, wy, false);
          const sidePalette = getBiomeSidePalette(assets, biome);
          const backLeftZ = chunkManager.getElevationAt(wx - 1, wy, false);
          const backRightZ = chunkManager.getElevationAt(wx, wy - 1, false);
          const pos = worldToScreen(wx, wy, z);
          drawSubmergedShoreWalls(
            ctx,
            pos.x,
            pos.y,
            z,
            neighborLeftZ,
            neighborRightZ,
            backLeftZ,
            backRightZ,
            sidePalette
          );
        }
      }
    }
  }

  if (hasVisibleWater) {
    if (waterSheet) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = 0.58;
      ctx.drawImage(waterSheet, 0, 0);
      ctx.globalAlpha = 1.0;
      ctx.restore();
    } else {
      ctx.globalAlpha = 0.58;
      for (let d = minD; d <= maxD; d++) {
        const startX = Math.max(bounds.minX, d - bounds.maxY);
        const endX = Math.min(bounds.maxX, d - bounds.minY);
        for (let wx = startX; wx <= endX; wx++) {
          const wy = d - wx;
          const z = chunkManager.getElevationAt(wx, wy, false);
          if (z >= SEA_LEVEL) continue;
          const wPos = worldToScreen(wx, wy, SEA_LEVEL);
          ctx.drawImage(
            assets.waterImage,
            Math.round(wPos.x - TILE_WIDTH * 0.5),
            Math.round(wPos.y + WATER_SURFACE_Y_OFFSET)
          );
        }
      }
      ctx.globalAlpha = 1.0;
    }

    if (targetHighlight && targetHighlight.z < SEA_LEVEL) {
      drawTargetMarker(ctx, targetHighlight, timeSeconds);
    }
  }

  const uprightEntities: UprightEntity[] = [];

  // Pass 1B: Land terrain tiles (z >= 0) with exposed 7px shoreline banks & cliffs
  for (let d = minD; d <= maxD; d++) {
    const startX = Math.max(bounds.minX, d - bounds.maxY);
    const endX = Math.min(bounds.maxX, d - bounds.minY);

    for (let wx = startX; wx <= endX; wx++) {
      const wy = d - wx;
      const z = chunkManager.getElevationAt(wx, wy, false);
      if (z < SEA_LEVEL) continue;

      const biome = chunkManager.getBiomeAt(wx, wy, false);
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

      ctx.drawImage(topImg, drawX, drawY);
      drawElevationShading(ctx, drawX, drawY, z);

      const neighborLeftZ = chunkManager.getElevationAt(wx, wy + 1, false);
      const neighborRightZ = chunkManager.getElevationAt(wx + 1, wy, false);
      const backLeftZ = chunkManager.getElevationAt(wx - 1, wy, false);
      const backRightZ = chunkManager.getElevationAt(wx, wy - 1, false);
      const waterContactLeft = neighborLeftZ < SEA_LEVEL;
      const waterContactRight = neighborRightZ < SEA_LEVEL;
      const sideLeftPx = waterContactLeft
        ? z * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
        : Math.max(0, z - neighborLeftZ) * ELEVATION_STEP;
      const sideRightPx = waterContactRight
        ? z * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
        : Math.max(0, z - neighborRightZ) * ELEVATION_STEP;

      if (sideLeftPx > 0 || sideRightPx > 0) {
        drawProceduralSides(
          ctx,
          pos.x,
          pos.y,
          sideLeftPx,
          sideRightPx,
          sideLeftPx > 0 && z > backLeftZ,
          sideRightPx > 0 && z > backRightZ,
          sidePalette,
          waterContactLeft,
          waterContactRight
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

      const vegVariant = chunkManager.getVegetationAt(wx, wy, false);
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

  // Pass 2: Depth-sort all upright entities (trees, cacti, and character)
  if (character) {
    uprightEntities.push(createCharacterEntity(character));
  }

  sortUprightEntities(uprightEntities);

  for (const entity of uprightEntities) {
    if (entity.kind === 'character' && entity.character) {
      drawCharacter(ctx, entity.character, timeSeconds);
    } else if (entity.kind === 'tree' && entity.treeImg) {
      drawVegetationGroundShadow(ctx, entity.screenX, entity.screenY);
      ctx.drawImage(entity.treeImg, entity.treeDrawX!, entity.treeDrawY!);
    }

    applyRaisedTerrainOcclusion(ctx, entity, chunkManager, assets, tileOpacities);
  }

  ctx.restore();
}
