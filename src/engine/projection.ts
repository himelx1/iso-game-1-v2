import {
  ELEVATION_STEP,
  Elevation,
  MAX_ELEVATION,
  SEA_LEVEL,
  TILE_HEIGHT,
  TILE_WIDTH,
  TileCoord,
  WATER_SURFACE_Y_OFFSET,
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
 * (where character feet or floating water position anchor).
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
 * of tile (tx, ty, tz) with an optional screen Y offset (e.g. recessed water).
 */
export function isPointInTileDiamond(
  screenX: number,
  screenY: number,
  tx: number,
  ty: number,
  tz: Elevation,
  yOffset = 0
): boolean {
  const center = worldToTileCenterScreen(tx, ty, tz);
  const dx = Math.abs(screenX - center.x) / (TILE_WIDTH / 2);
  const dy = Math.abs(screenY - (center.y + yOffset)) / (TILE_HEIGHT / 2);
  return dx + dy <= 1.03;
}

/**
 * Elevation-aware isometric picking: checks land top diamonds (MAX_ELEVATION down to 0),
 * recessed water surface diamonds (sitting WATER_SURFACE_Y_OFFSET lower than z = 0),
 * and exposed land cliff/shoreline bank walls.
 */
export function pickTileAtScreen(
  screenX: number,
  screenY: number,
  getElevation: (x: number, y: number) => Elevation
): TileCoord {
  // 1. Check land top diamonds from highest elevation down to 0
  for (let z = MAX_ELEVATION; z >= SEA_LEVEL; z--) {
    const plane = screenToWorldPlane(screenX, screenY, z);
    const cx = Math.round(plane.x);
    const cy = Math.round(plane.y);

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

  // 2. Check exposed vertical cliff walls and 7px shoreline banks in front-to-back order
  for (let z = MAX_ELEVATION; z >= SEA_LEVEL; z--) {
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
      const neighborZ =
        relX < 0 ? getElevation(c.x, c.y + 1) : getElevation(c.x + 1, c.y);
      const wallHeightPx =
        neighborZ < SEA_LEVEL
          ? tileZ * ELEVATION_STEP + WATER_SURFACE_Y_OFFSET
          : (tileZ - neighborZ) * ELEVATION_STEP;
      if (
        wallHeightPx > 0 &&
        screenY >= edgeY &&
        screenY <= edgeY + wallHeightPx
      ) {
        return { x: c.x, y: c.y, z: tileZ };
      }
    }
  }

  // 3. Check recessed water surface diamonds (groundHeight < 0 rendered at z=0 + WATER_SURFACE_Y_OFFSET)
  {
    const waterPlane = screenToWorldPlane(
      screenX,
      screenY - WATER_SURFACE_Y_OFFSET,
      SEA_LEVEL
    );
    const cx = Math.round(waterPlane.x);
    const cy = Math.round(waterPlane.y);

    const candidates: Array<{ x: number; y: number }> = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        candidates.push({ x: cx + dx, y: cy + dy });
      }
    }
    candidates.sort((a, b) => b.x + b.y - (a.x + a.y));

    for (const c of candidates) {
      const tileZ = getElevation(c.x, c.y);
      if (
        tileZ < SEA_LEVEL &&
        isPointInTileDiamond(
          screenX,
          screenY,
          c.x,
          c.y,
          SEA_LEVEL,
          WATER_SURFACE_Y_OFFSET
        )
      ) {
        return { x: c.x, y: c.y, z: tileZ };
      }
    }
  }

  // 4. Fallback: nearest tile center (respecting recessed water offset)
  const basePlane = screenToWorldPlane(screenX, screenY, SEA_LEVEL);
  const bx = Math.round(basePlane.x);
  const by = Math.round(basePlane.y);
  let bestTile: TileCoord = { x: bx, y: by, z: getElevation(bx, by) };
  let bestDist = Infinity;

  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      const tx = bx + dx;
      const ty = by + dy;
      const tz = getElevation(tx, ty);
      const visualZ = Math.max(SEA_LEVEL, tz);
      const yOff = tz < SEA_LEVEL ? WATER_SURFACE_Y_OFFSET : 0;
      const center = worldToTileCenterScreen(tx, ty, visualZ);
      const dist = Math.hypot(screenX - center.x, screenY - (center.y + yOff));
      if (dist < bestDist) {
        bestDist = dist;
        bestTile = { x: tx, y: ty, z: tz };
      }
    }
  }

  return bestTile;
}
