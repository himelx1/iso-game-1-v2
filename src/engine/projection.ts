import {
  ELEVATION_STEP,
  Elevation,
  TILE_HEIGHT,
  TILE_WIDTH,
  TileCoord,
} from '../types/world';

export interface ScreenPoint {
  x: number;
  y: number;
}

/**
 * Projects logical world coordinates (worldX, worldY, worldZ) into
 * unscaled logical isometric screen coordinates.
 * (screenX, screenY) corresponds to the top vertex of the 32x16 tile diamond.
 */
export function worldToScreen(
  worldX: number,
  worldY: number,
  worldZ: number
): ScreenPoint {
  return {
    x: (worldX - worldY) * (TILE_WIDTH / 2),
    y: (worldX + worldY) * (TILE_HEIGHT / 2) - worldZ * ELEVATION_STEP,
  };
}

/**
 * Returns the logical screen coordinate of a tile's walkable diamond center
 * (where character feet anchor).
 */
export function worldToTileCenterScreen(
  worldX: number,
  worldY: number,
  worldZ: number
): ScreenPoint {
  const top = worldToScreen(worldX, worldY, worldZ);
  return {
    x: top.x,
    y: top.y + TILE_HEIGHT / 2,
  };
}

/**
 * Converts logical isometric screen coordinates back to fractional world grid
 * coordinates on a given elevation plane z.
 */
export function screenToWorldPlane(
  screenX: number,
  screenY: number,
  z: number
): { x: number; y: number } {
  // Center of tile (0, 0, z) sits at (0, 8 - z * 8)
  const adjY = screenY + z * ELEVATION_STEP - TILE_HEIGHT / 2;
  const u = screenX / (TILE_WIDTH / 2); // worldX - worldY
  const v = adjY / (TILE_HEIGHT / 2); // worldX + worldY
  return {
    x: (u + v) * 0.5,
    y: (v - u) * 0.5,
  };
}

/**
 * Tests whether a logical screen coordinate lies within the 32x16 top diamond
 * of tile (tx, ty, tz).
 */
export function isPointInTileDiamond(
  screenX: number,
  screenY: number,
  tx: number,
  ty: number,
  tz: Elevation
): boolean {
  const center = worldToTileCenterScreen(tx, ty, tz);
  const dx = Math.abs(screenX - center.x) / (TILE_WIDTH / 2);
  const dy = Math.abs(screenY - center.y) / (TILE_HEIGHT / 2);
  return dx + dy <= 1.03;
}

/**
 * Elevation-aware isometric picking: tests candidate tiles from highest elevation
 * (z = 2) down to z = 0, then checks exposed side walls as a fallback, so tapping
 * raised plateaus selects the exact elevated tile.
 */
export function pickTileAtScreen(
  screenX: number,
  screenY: number,
  getElevation: (x: number, y: number) => Elevation
): TileCoord {
  // 1. Check top diamonds from highest elevation (2) to lowest (0)
  for (let z = 2 as Elevation; z >= 0; z = (z - 1) as Elevation) {
    const plane = screenToWorldPlane(screenX, screenY, z);
    const cx = Math.round(plane.x);
    const cy = Math.round(plane.y);

    // Check rounded tile and immediate 3x3 neighborhood ordered front-to-back
    const candidates: Array<{ x: number; y: number }> = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        candidates.push({ x: cx + dx, y: cy + dy });
      }
    }
    candidates.sort((a, b) => b.x + b.y - (a.x + a.y));

    for (const c of candidates) {
      const tileZ = getElevation(c.x, c.y);
      if (tileZ === z && isPointInTileDiamond(screenX, screenY, c.x, c.y, tileZ)) {
        return { x: c.x, y: c.y, z: tileZ };
      }
    }
  }

  // 2. Check exposed vertical side walls (up to 32px tall for Z=2) in front-to-back order
  for (let z = 2 as Elevation; z >= 1; z = (z - 1) as Elevation) {
    const plane = screenToWorldPlane(screenX, screenY, z);
    const cx = Math.round(plane.x);
    const cy = Math.round(plane.y);
    const wallCandidates: Array<{ x: number; y: number }> = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        wallCandidates.push({ x: cx + dx, y: cy + dy });
      }
    }
    wallCandidates.sort((a, b) => b.x + b.y - (a.x + a.y));

    for (const c of wallCandidates) {
      const tileZ = getElevation(c.x, c.y);
      if (tileZ !== z) continue;
      const top = worldToScreen(c.x, c.y, tileZ);
      const relX = screenX - top.x;
      if (Math.abs(relX) > TILE_WIDTH * 0.5) continue;
      const edgeY =
        relX < 0
          ? top.y + TILE_HEIGHT * 0.5 + (relX + TILE_WIDTH * 0.5) * 0.5
          : top.y + TILE_HEIGHT - relX * 0.5;
      const sideHeight =
        relX < 0
          ? tileZ - getElevation(c.x, c.y + 1)
          : tileZ - getElevation(c.x + 1, c.y);
      if (sideHeight > 0 && screenY >= edgeY && screenY <= edgeY + sideHeight * ELEVATION_STEP) {
        return { x: c.x, y: c.y, z: tileZ };
      }
    }
  }

  // 3. Fallback: nearest tile center on base plane
  const basePlane = screenToWorldPlane(screenX, screenY, 0);
  const bx = Math.round(basePlane.x);
  const by = Math.round(basePlane.y);
  let bestTile: TileCoord = { x: bx, y: by, z: getElevation(bx, by) };
  let bestDist = Infinity;

  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      const tx = bx + dx;
      const ty = by + dy;
      const tz = getElevation(tx, ty);
      const center = worldToTileCenterScreen(tx, ty, tz);
      const dist = Math.hypot(screenX - center.x, screenY - center.y);
      if (dist < bestDist) {
        bestDist = dist;
        bestTile = { x: tx, y: ty, z: tz };
      }
    }
  }

  return bestTile;
}
