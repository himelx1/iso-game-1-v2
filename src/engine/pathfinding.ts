import { GridPoint } from '../types/world';
import { ChunkManager } from './chunkManager';

interface AStarNode {
  x: number;
  y: number;
  g: number;
  f: number;
  h: number;
  parentKey: string | null;
}

const NEIGHBORS: ReadonlyArray<readonly [number, number, number]> = [
  [0, -1, 1],
  [1, 0, 1],
  [0, 1, 1],
  [-1, 0, 1],
  [1, -1, Math.SQRT2],
  [1, 1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

function octileDistance(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  const minD = Math.min(dx, dy);
  const maxD = Math.max(dx, dy);
  return (maxD - minD) + Math.SQRT2 * minD;
}

function keyOf(x: number, y: number): string {
  return `${x},${y}`;
}

class MinHeap {
  private data: AStarNode[] = [];

  get size(): number {
    return this.data.length;
  }

  push(node: AStarNode): void {
    this.data.push(node);
    this.bubbleUp(this.data.length - 1);
  }

  pop(): AStarNode | undefined {
    if (this.data.length === 0) return undefined;
    const top = this.data[0];
    const last = this.data.pop()!;
    if (this.data.length > 0) {
      this.data[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(idx: number): void {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.data[idx].f >= this.data[parent].f) break;
      const tmp = this.data[idx];
      this.data[idx] = this.data[parent];
      this.data[parent] = tmp;
      idx = parent;
    }
  }

  private sinkDown(idx: number): void {
    const len = this.data.length;
    while (true) {
      let smallest = idx;
      const left = idx * 2 + 1;
      const right = idx * 2 + 2;
      if (left < len && this.data[left].f < this.data[smallest].f) smallest = left;
      if (right < len && this.data[right].f < this.data[smallest].f) smallest = right;
      if (smallest === idx) break;
      const tmp = this.data[idx];
      this.data[idx] = this.data[smallest];
      this.data[smallest] = tmp;
      idx = smallest;
    }
  }
}

/**
 * Checks if moving from (cx, cy) to (nx, ny) is permitted under tree collision and elevation rules:
 * - Target tile must not be occupied by a tree
 * - Elevation difference <= 1
 * - Diagonal moves must not cut across tree corners or 2-level vertical corners
 * - Automatically loads/generates missing chunks via ChunkManager when needed
 */
function canStep(
  chunkManager: ChunkManager,
  cx: number,
  cy: number,
  nx: number,
  ny: number
): boolean {
  if (chunkManager.isTreeBlocked(nx, ny, true)) {
    return false;
  }

  const cz = chunkManager.getElevationAt(cx, cy, true);
  const nz = chunkManager.getElevationAt(nx, ny, true);
  if (Math.abs(cz - nz) > 1) {
    return false;
  }

  const dx = nx - cx;
  const dy = ny - cy;
  if (dx !== 0 && dy !== 0) {
    // Prevent diagonal corner-cutting past occupied tree tiles
    if (
      chunkManager.isTreeBlocked(cx + dx, cy, true) ||
      chunkManager.isTreeBlocked(cx, cy + dy, true)
    ) {
      return false;
    }

    const zSideA = chunkManager.getElevationAt(cx + dx, cy, true);
    const zSideB = chunkManager.getElevationAt(cx, cy + dy, true);
    if (
      Math.abs(cz - zSideA) > 1 ||
      Math.abs(nz - zSideA) > 1 ||
      Math.abs(cz - zSideB) > 1 ||
      Math.abs(nz - zSideB) > 1
    ) {
      return false;
    }
  }

  return true;
}

const CARDINAL_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0, -1], // North
  [0, 1],  // South
  [1, 0],  // East
  [-1, 0], // West
];

function minOctileToGoals(
  x: number,
  y: number,
  goals: ReadonlyArray<GridPoint>
): number {
  let best = Infinity;
  for (let i = 0; i < goals.length; i++) {
    const d = octileDistance(x, y, goals[i].x, goals[i].y);
    if (d < best) {
      best = d;
    }
  }
  return best;
}

/**
 * Computes an 8-direction elevation- and collision-aware A* path from start to goal.
 * - If goal is walkable, paths to exact goal (or closest reachable tile if blocked by terrain).
 * - If goal is blocked by an obstacle (such as a tree), inspects only its 4 cardinal
 *   neighbors (N, S, E, W) and paths to the reachable neighbor with the shortest A* path.
 *   If all 4 cardinal neighbors are blocked or unreachable, returns [] (no movement).
 */
export function findElevationPath(
  chunkManager: ChunkManager,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  maxIterations = 5000
): GridPoint[] {
  const sx = Math.round(startX);
  const sy = Math.round(startY);
  const gx = Math.round(goalX);
  const gy = Math.round(goalY);

  if (sx === gx && sy === gy) {
    return [];
  }

  const goalBlocked = chunkManager.isTreeBlocked(gx, gy, true);
  let targetGoals: GridPoint[];
  const targetGoalKeys = new Set<string>();

  if (goalBlocked) {
    targetGoals = [];
    for (const [dx, dy] of CARDINAL_OFFSETS) {
      const nx = gx + dx;
      const ny = gy + dy;
      if (!chunkManager.isTreeBlocked(nx, ny, true)) {
        // Already standing on one of the valid cardinal neighbors: no movement needed
        if (nx === sx && ny === sy) {
          return [];
        }
        targetGoals.push({ x: nx, y: ny });
        targetGoalKeys.add(keyOf(nx, ny));
      }
    }
    if (targetGoals.length === 0) {
      return [];
    }
  } else {
    targetGoals = [{ x: gx, y: gy }];
    targetGoalKeys.add(keyOf(gx, gy));
  }

  const open = new MinHeap();
  const closed = new Set<string>();
  const nodes = new Map<string, AStarNode>();

  const startH = minOctileToGoals(sx, sy, targetGoals);
  const startKey = keyOf(sx, sy);
  const startNode: AStarNode = {
    x: sx,
    y: sy,
    g: 0,
    h: startH,
    f: startH,
    parentKey: null,
  };

  nodes.set(startKey, startNode);
  open.push(startNode);

  let closestNode = startNode;
  let reachedGoal: AStarNode | null = null;
  let iterations = 0;

  while (open.size > 0 && iterations < maxIterations) {
    const current = open.pop()!;
    const cKey = keyOf(current.x, current.y);

    if (closed.has(cKey)) continue;
    closed.add(cKey);
    iterations++;

    if (current.h < closestNode.h) {
      closestNode = current;
    }

    if (targetGoalKeys.has(cKey)) {
      reachedGoal = current;
      break;
    }

    for (const [dx, dy, stepCost] of NEIGHBORS) {
      const nx = current.x + dx;
      const ny = current.y + dy;
      const nKey = keyOf(nx, ny);
      if (closed.has(nKey)) continue;

      if (!canStep(chunkManager, current.x, current.y, nx, ny)) {
        continue;
      }

      const tentativeG = current.g + stepCost;
      const prev = nodes.get(nKey);
      if (prev && tentativeG >= prev.g) {
        continue;
      }

      const h = minOctileToGoals(nx, ny, targetGoals);
      const nextNode: AStarNode = {
        x: nx,
        y: ny,
        g: tentativeG,
        h,
        f: tentativeG + h,
        parentKey: cKey,
      };
      nodes.set(nKey, nextNode);
      open.push(nextNode);
    }
  }

  // When tapping a blocked obstacle, never move unless one of the 4 cardinal neighbors was reached
  const endNode = goalBlocked ? reachedGoal : reachedGoal ?? closestNode;
  if (!endNode) {
    return [];
  }

  // Reconstruct path (excluding start tile)
  const path: GridPoint[] = [];
  let trace: AStarNode | undefined = endNode;
  while (trace && trace.parentKey !== null) {
    path.push({ x: trace.x, y: trace.y });
    trace = nodes.get(trace.parentKey);
  }
  path.reverse();
  return path;
}
