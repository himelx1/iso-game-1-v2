import { worldToTileCenterScreen } from './projection';

export const MIN_ZOOM = 1.0;
export const MAX_ZOOM = 5.0;

export function computeInitialZoom(viewportWidth: number, viewportHeight: number): number {
  const minDim = Math.min(viewportWidth, viewportHeight);
  // Frame enough isometric tiles across both 390px mobile and 1440px desktop
  // so broad plateaus and elevation cliffs are clearly visible on screen
  const raw = minDim / 360;
  return Math.max(1.5, Math.min(2.75, Math.round(raw * 4) / 4));
}

/**
 * Smoothly tracks the character's projected isometric position (including elevation)
 * while maintaining stable screen centering during pinch-to-zoom.
 */
export class IsometricCamera {
  x = 0;
  y = 0;
  zoom = 2.0;
  private initialized = false;

  resetToTarget(worldX: number, worldY: number, worldZ: number, viewportW: number, viewportH: number): void {
    const center = worldToTileCenterScreen(worldX, worldY, worldZ);
    this.x = center.x;
    this.y = center.y;
    this.zoom = computeInitialZoom(viewportW, viewportH);
    this.initialized = true;
  }

  follow(worldX: number, worldY: number, worldZ: number, dtSeconds: number): void {
    const target = worldToTileCenterScreen(worldX, worldY, worldZ);
    if (!this.initialized) {
      this.x = target.x;
      this.y = target.y;
      this.initialized = true;
      return;
    }
    // Frame-rate independent exponential smoothing
    const smoothing = 1 - Math.exp(-8.5 * Math.min(dtSeconds, 0.1));
    this.x += (target.x - this.x) * smoothing;
    this.y += (target.y - this.y) * smoothing;
  }

  setZoom(nextZoom: number): void {
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
  }

  /**
   * Converts CSS-pixel viewport point (px, py) to logical unscaled isometric coordinates.
   */
  viewportToLogical(
    px: number,
    py: number,
    viewportW: number,
    viewportH: number
  ): { x: number; y: number } {
    return {
      x: (px - viewportW * 0.5) / this.zoom + this.x,
      y: (py - viewportH * 0.5) / this.zoom + this.y,
    };
  }
}
