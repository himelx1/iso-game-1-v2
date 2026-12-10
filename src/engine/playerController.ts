import { Direction8, Elevation, GridPoint, SEA_LEVEL } from '../types/world';
import { CharacterMotion } from './characterSprite';
import { ChunkManager } from './chunkManager';
import { findElevationPath } from './pathfinding';

const WALK_SPEED_TILES_PER_SEC = 3.6;
const CLIMB_SPEED_MULTIPLIER = 0.78;
const SWIM_SPEED_MULTIPLIER = 0.74;

interface ActiveFade {
  x: number;
  y: number;
  elapsed: number;
  duration: number;
}

/**
 * Maps a world grid movement delta (dx, dy) to the corresponding
 * screen-space compass Direction8 in isometric projection.
 */
export function directionFromWorldDelta(dx: number, dy: number): Direction8 {
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);

  if (sx === -1 && sy === -1) return Direction8.N;
  if (sx === 0 && sy === -1) return Direction8.NE;
  if (sx === 1 && sy === -1) return Direction8.E;
  if (sx === 1 && sy === 0) return Direction8.SE;
  if (sx === 1 && sy === 1) return Direction8.S;
  if (sx === 0 && sy === 1) return Direction8.SW;
  if (sx === -1 && sy === 1) return Direction8.W;
  if (sx === -1 && sy === 0) return Direction8.NW;

  return Direction8.S;
}

export class PlayerController {
  worldX: number;
  worldY: number;
  worldZ: number;
  direction: Direction8 = Direction8.S;
  isWalking = false;
  isSwimming = false;
  animTime = 0;

  private path: GridPoint[] = [];
  private segmentStart: GridPoint | null = null;
  private segmentStartZ = 0;
  private segmentEnd: GridPoint | null = null;
  private segmentEndZ = 0;
  private segmentProgress = 0;
  private segmentLength = 1;
  private destination: GridPoint | null = null;
  private lastMoveDirX = 0;
  private lastMoveDirY = 0;
  private fades: ActiveFade[] = [];

  constructor(initialX: number, initialY: number, initialZ: Elevation) {
    this.worldX = initialX;
    this.worldY = initialY;
    this.worldZ = initialZ;
    this.isSwimming = initialZ < SEA_LEVEL;
  }

  get moveDirX(): number {
    return this.lastMoveDirX;
  }

  get moveDirY(): number {
    return this.lastMoveDirY;
  }

  get currentDestination(): GridPoint | null {
    return this.destination;
  }

  /**
   * Visual surface elevation: floats cleanly at Sea Level (0) while swimming
   * or transitioning through water, and follows land groundHeight otherwise.
   */
  get renderZ(): number {
    return Math.max(SEA_LEVEL, this.worldZ);
  }

  get motionState(): CharacterMotion {
    if (this.isSwimming) {
      return this.isWalking ? 'swimMove' : 'swimIdle';
    }
    if (!this.isWalking) return 'idle';
    if (this.segmentEndZ > this.segmentStartZ) return 'climbUp';
    if (this.segmentEndZ < this.segmentStartZ) return 'climbDown';
    return 'walk';
  }

  get activeClimbTarget(): GridPoint | null {
    if (
      this.isSwimming ||
      !this.isWalking ||
      !this.segmentEnd ||
      this.segmentEndZ <= this.segmentStartZ
    ) {
      return null;
    }
    return this.segmentEnd;
  }

  get occlusionZ(): number {
    const baseZ = this.renderZ;
    if (!this.isSwimming && this.isWalking && this.segmentEndZ > this.segmentStartZ) {
      return Math.max(baseZ, this.segmentEndZ);
    }
    return baseZ;
  }

  /**
   * Computes depth-sorting key (worldX + worldY) that keeps the character
   * cleanly layered in front of exposed cliffs during climbs and descents.
   */
  get depthOrder(): number {
    if (!this.isWalking || !this.segmentStart || !this.segmentEnd) {
      return this.worldX + this.worldY;
    }

    const startD = this.segmentStart.x + this.segmentStart.y;
    const endD = this.segmentEnd.x + this.segmentEnd.y;
    const p = this.segmentProgress;

    if (!this.isSwimming && this.segmentEndZ > this.segmentStartZ) {
      if (endD >= startD) {
        return endD;
      }
      return p >= 0.58 ? endD : startD;
    }

    if (!this.isSwimming && this.segmentEndZ < this.segmentStartZ) {
      if (endD > startD) {
        return endD;
      }
      return p >= 0.45 ? endD : startD;
    }

    return this.worldX + this.worldY;
  }

  /**
   * Returns a temporary opacity map for previous tiles involved in recent
   * land elevation transitions, smoothly dipping and restoring back to 1.0.
   */
  getTileOpacities(): Map<string, number> {
    const map = new Map<string, number>();
    for (const fade of this.fades) {
      const t = Math.min(1, fade.elapsed / fade.duration);
      const alpha =
        t < 0.25
          ? 1 - 0.45 * (t / 0.25)
          : 0.55 + 0.45 * (1 - Math.pow(1 - (t - 0.25) / 0.75, 2));
      map.set(`${fade.x},${fade.y}`, alpha);
    }
    return map;
  }

  private triggerElevationFade(x: number, y: number): void {
    const existing = this.fades.find((f) => f.x === x && f.y === y);
    if (existing) {
      existing.elapsed = 0;
      return;
    }
    this.fades.push({ x, y, elapsed: 0, duration: 0.7 });
    if (this.fades.length > 6) {
      this.fades.shift();
    }
  }

  /**
   * Immediately replaces the current route from the player's current logical position
   * without teleporting or resetting mid-step motion.
   */
  setDestination(goalX: number, goalY: number, chunkManager: ChunkManager): void {
    const startX = this.segmentEnd ? this.segmentEnd.x : Math.round(this.worldX);
    const startY = this.segmentEnd ? this.segmentEnd.y : Math.round(this.worldY);

    const newPath = findElevationPath(chunkManager, startX, startY, goalX, goalY);

    if (this.segmentEnd) {
      if (newPath.length > 0 || (startX === goalX && startY === goalY)) {
        this.path = newPath;
        this.destination =
          newPath.length > 0 ? newPath[newPath.length - 1] : { x: startX, y: startY };
        this.isWalking = true;
      } else {
        this.path = [];
        this.destination = { x: startX, y: startY };
      }
      return;
    }

    if (newPath.length === 0) {
      this.path = [];
      this.destination = null;
      this.isWalking = false;
      const dx = goalX - Math.round(this.worldX);
      const dy = goalY - Math.round(this.worldY);
      if (dx !== 0 || dy !== 0) {
        this.direction = directionFromWorldDelta(dx, dy);
      }
      return;
    }

    this.path = newPath;
    this.destination = newPath[newPath.length - 1];
    this.isWalking = true;
    this.advanceSegment(chunkManager);
  }

  private syncSwimmingState(chunkManager: ChunkManager): void {
    const tileZ = chunkManager.getElevationAt(
      Math.round(this.worldX),
      Math.round(this.worldY)
    );
    this.isSwimming = tileZ < SEA_LEVEL;
  }

  private advanceSegment(chunkManager: ChunkManager): boolean {
    const next = this.path.shift();
    if (!next) {
      this.segmentStart = null;
      this.segmentEnd = null;
      this.isWalking = false;
      this.destination = null;
      this.lastMoveDirX = 0;
      this.lastMoveDirY = 0;
      const snappedX = Math.round(this.worldX);
      const snappedY = Math.round(this.worldY);
      this.worldX = snappedX;
      this.worldY = snappedY;
      this.worldZ = chunkManager.getElevationAt(snappedX, snappedY);
      this.isSwimming = this.worldZ < SEA_LEVEL;
      return false;
    }

    const currX = Math.round(this.worldX);
    const currY = Math.round(this.worldY);
    const dx = next.x - currX;
    const dy = next.y - currY;

    this.segmentStart = { x: currX, y: currY };
    this.segmentStartZ = chunkManager.getElevationAt(currX, currY);
    this.segmentEnd = next;
    this.segmentEndZ = chunkManager.getElevationAt(next.x, next.y);
    this.segmentProgress = 0;
    this.segmentLength = Math.hypot(dx, dy) || 1;
    this.direction = directionFromWorldDelta(dx, dy);
    this.lastMoveDirX = dx;
    this.lastMoveDirY = dy;
    this.isWalking = true;
    this.syncSwimmingState(chunkManager);

    if (
      this.segmentStartZ >= SEA_LEVEL &&
      this.segmentEndZ >= SEA_LEVEL &&
      this.segmentEndZ !== this.segmentStartZ
    ) {
      this.triggerElevationFade(currX, currY);
    }

    return true;
  }

  private computeInterpolatedZ(p: number): number {
    const dz = this.segmentEndZ - this.segmentStartZ;
    if (dz === 0) {
      return this.segmentStartZ;
    }
    if (this.segmentStartZ < SEA_LEVEL || this.segmentEndZ < SEA_LEVEL) {
      return this.segmentStartZ + dz * p;
    }
    if (dz > 0) {
      const ease = 1 - Math.pow(1 - p, 2.1);
      const arc = Math.sin(p * Math.PI) * 0.12;
      return this.segmentStartZ + dz * ease + arc;
    }
    const ease =
      p < 0.25
        ? 0.12 * (p / 0.25)
        : 0.12 + 0.88 * Math.pow((p - 0.25) / 0.75, 1.35);
    return this.segmentStartZ + dz * ease;
  }

  /**
   * Advances character movement smoothly along active path.
   * Returns true if a tile step was just completed.
   */
  update(dtSeconds: number, chunkManager: ChunkManager): boolean {
    const dt = Math.min(dtSeconds, 0.05);
    this.animTime += dt;

    if (this.fades.length > 0) {
      for (const fade of this.fades) {
        fade.elapsed += dt;
      }
      this.fades = this.fades.filter((f) => f.elapsed < f.duration);
    }

    if (!this.isWalking || !this.segmentStart || !this.segmentEnd) {
      this.syncSwimmingState(chunkManager);
      return false;
    }

    const isClimbing =
      !this.isSwimming && this.segmentEndZ !== this.segmentStartZ;
    const speed = this.isSwimming
      ? WALK_SPEED_TILES_PER_SEC * SWIM_SPEED_MULTIPLIER
      : isClimbing
      ? WALK_SPEED_TILES_PER_SEC * CLIMB_SPEED_MULTIPLIER
      : WALK_SPEED_TILES_PER_SEC;
    let remainingDist = speed * dt;
    let completedStep = false;

    while (remainingDist > 0 && this.segmentStart && this.segmentEnd) {
      const distLeft = (1 - this.segmentProgress) * this.segmentLength;
      if (remainingDist < distLeft) {
        this.segmentProgress += remainingDist / this.segmentLength;
        remainingDist = 0;
        this.worldX =
          this.segmentStart.x +
          (this.segmentEnd.x - this.segmentStart.x) * this.segmentProgress;
        this.worldY =
          this.segmentStart.y +
          (this.segmentEnd.y - this.segmentStart.y) * this.segmentProgress;
        this.worldZ = this.computeInterpolatedZ(this.segmentProgress);
        this.syncSwimmingState(chunkManager);
      } else {
        remainingDist -= distLeft;
        this.worldX = this.segmentEnd.x;
        this.worldY = this.segmentEnd.y;
        this.worldZ = this.segmentEndZ;
        completedStep = true;

        if (!this.advanceSegment(chunkManager)) {
          break;
        }
      }
    }

    return completedStep;
  }
}
