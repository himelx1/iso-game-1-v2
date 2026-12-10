export const CHUNK_SIZE = 32;
export const CHUNK_LOAD_RADIUS = 2;

export const TILE_WIDTH = 32;
export const TILE_HEIGHT = 16;
export const ELEVATION_STEP = 16;

export const TREE_WIDTH = 31;
export const TREE_HEIGHT = 43;

export const DESERT_CACTUS_WIDTH = 32;
export const DESERT_CACTUS_HEIGHT = 36;

export const SEA_LEVEL = 0;
export const WATER_SURFACE_Y_OFFSET = 5;
export const MIN_ELEVATION = -6;
export const MAX_ELEVATION = 6;

export enum Biome {
  Grass = 0,
  Snow = 1,
  Desert = 2,
}

export type WorldGenVersion = 1 | 2;

export const LEGACY_WORLD_GEN_VERSION: WorldGenVersion = 1;
export const CURRENT_WORLD_GEN_VERSION: WorldGenVersion = 2;

export enum TreeType {
  None = 0,
  Green = 1,
  Yellow = 2,
  Red = 3,
}

export enum DesertVegetationType {
  None = 0,
  Cactus = 1,
}

export type Elevation = number;

export enum Direction8 {
  N = 0,
  NE = 1,
  E = 2,
  SE = 3,
  S = 4,
  SW = 5,
  W = 6,
  NW = 7,
}

export interface GridPoint {
  x: number;
  y: number;
}

export interface TileCoord extends GridPoint {
  z: Elevation;
}

export interface WorldRecord {
  id: string;
  name: string;
  seed: number;
  worldGenVersion?: WorldGenVersion;
  createdAt: number;
  lastPlayedAt: number;
  playerX: number;
  playerY: number;
  playerZ: Elevation;
}

export interface ChunkData {
  key: string;
  chunkX: number;
  chunkY: number;
  biomes: Uint8Array;
  elevations: Int8Array;
  trees: Uint8Array;
  lastAccessedFrame: number;
}
