import {
  Biome,
  CHUNK_SIZE,
  DesertVegetationType,
  TREE_HEIGHT,
  TREE_WIDTH,
  TreeType,
} from '../types/world';
import { getTreeSprite, getTreeVariantSprite, TerrainAssets } from './assets';
import { BiomeGenerator } from './biomeGenerator';
import {
  DEFAULT_DESERT_VEGETATION_CONFIG,
  DESERT_VEGETATION_VARIANTS,
  DesertVegetationGenerator,
  WeightedDesertVariant,
} from './desertVegetationGenerator';
import { ElevationGenerator } from './elevationGenerator';
import {
  DEFAULT_GRASS_TREE_VARIANTS,
  DEFAULT_TREE_CONFIG,
  SNOW_TREE_VARIANTS,
  TreeGenerator,
} from './treeGenerator';

/**
 * Exact trunk/root ground-contact pixel inside the 31x43 grass tree sprite.
 * Highlighted 33x45 sprites add a 1px outline border on all 4 sides, so their
 * anchor shifts by (+1, +1) to keep every tree pixel locked in the exact same position.
 */
export const GRASS_TREE_ANCHOR_X = TREE_WIDTH / 2;
export const GRASS_TREE_ANCHOR_Y = 41;
export const TREE_HIGHLIGHT_BORDER_PX = 1;
export const TREE_HIGHLIGHTED_WIDTH = TREE_WIDTH + TREE_HIGHLIGHT_BORDER_PX * 2;
export const TREE_HIGHLIGHTED_HEIGHT = TREE_HEIGHT + TREE_HIGHLIGHT_BORDER_PX * 2;

const DESERT_VARIANT_MAP = new Map<number, WeightedDesertVariant>(
  DESERT_VEGETATION_VARIANTS.map((v) => [v.variantId, v])
);

export interface VegetationSpriteSpec {
  image: HTMLImageElement;
  width: number;
  height: number;
  anchorX: number;
  anchorY: number;
  blocksMovement: boolean;
}

export interface BiomeVegetationGenerator {
  generateChunkVegetation(
    chunkX: number,
    chunkY: number,
    chunkBiomes?: Uint8Array
  ): Uint8Array;
  getVegetationAt(worldX: number, worldY: number): number;
}

export interface BiomeVegetationConfig {
  biome: Biome;
  id: string;
  blocksMovement: (variantId: number) => boolean;
  getSpriteSpec: (
    assets: TerrainAssets,
    variantId: number,
    highlighted?: boolean
  ) => VegetationSpriteSpec | null;
  createGenerator: (
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator
  ) => BiomeVegetationGenerator;
}

/**
 * Biome-keyed vegetation registration system.
 * Each biome independently registers (or omits) its own vegetation generator,
 * assets, anchor geometry, and collision rules. Unregistered biomes produce no
 * vegetation by default.
 */
export class VegetationRegistry {
  private readonly configs = new Map<Biome, BiomeVegetationConfig>();

  register(config: BiomeVegetationConfig): this {
    this.configs.set(config.biome, config);
    return this;
  }

  unregister(biome: Biome): this {
    this.configs.delete(biome);
    return this;
  }

  getConfig(biome: Biome): BiomeVegetationConfig | undefined {
    return this.configs.get(biome);
  }

  isRegistered(biome: Biome): boolean {
    return this.configs.has(biome);
  }

  getRegisteredBiomes(): Biome[] {
    return Array.from(this.configs.keys());
  }

  getSpriteSpec(
    assets: TerrainAssets,
    biome: Biome,
    variantId: number,
    highlighted = false
  ): VegetationSpriteSpec | null {
    if (variantId === 0) return null;
    const config = this.configs.get(biome);
    if (!config) return null;
    return config.getSpriteSpec(assets, variantId, highlighted);
  }

  blocksMovement(biome: Biome, variantId: number): boolean {
    if (variantId === 0) return false;
    const config = this.configs.get(biome);
    if (!config) return false;
    return config.blocksMovement(variantId);
  }
}

export const GRASS_VEGETATION_CONFIG: BiomeVegetationConfig = {
  biome: Biome.Grass,
  id: 'grass-trees',
  blocksMovement: (variantId: number) => variantId !== TreeType.None,
  getSpriteSpec: (assets: TerrainAssets, variantId: number, highlighted = false) => {
    const image = getTreeSprite(
      assets,
      'tree1',
      Biome.Grass,
      variantId as TreeType,
      highlighted
    );
    if (!image) return null;
    if (highlighted) {
      return {
        image,
        width: TREE_HIGHLIGHTED_WIDTH,
        height: TREE_HIGHLIGHTED_HEIGHT,
        anchorX: GRASS_TREE_ANCHOR_X + TREE_HIGHLIGHT_BORDER_PX,
        anchorY: GRASS_TREE_ANCHOR_Y + TREE_HIGHLIGHT_BORDER_PX,
        blocksMovement: true,
      };
    }
    return {
      image,
      width: TREE_WIDTH,
      height: TREE_HEIGHT,
      anchorX: GRASS_TREE_ANCHOR_X,
      anchorY: GRASS_TREE_ANCHOR_Y,
      blocksMovement: true,
    };
  },
  createGenerator: (
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator
  ) =>
    new TreeGenerator(
      worldSeed,
      biomeGen,
      elevationGen,
      DEFAULT_TREE_CONFIG,
      Biome.Grass,
      DEFAULT_GRASS_TREE_VARIANTS
    ),
};

export const DESERT_VEGETATION_CONFIG: BiomeVegetationConfig = {
  biome: Biome.Desert,
  id: 'desert-cacti',
  blocksMovement: (variantId: number) => {
    if (variantId === DesertVegetationType.None) return false;
    return DESERT_VARIANT_MAP.get(variantId)?.blocksMovement ?? true;
  },
  getSpriteSpec: (assets: TerrainAssets, variantId: number, highlighted = false) => {
    const spec = DESERT_VARIANT_MAP.get(variantId);
    if (!spec) return null;
    const image = getTreeVariantSprite(
      assets,
      spec.model,
      Biome.Desert,
      spec.variantKey,
      highlighted
    );
    if (!image) return null;
    if (highlighted) {
      return {
        image,
        width: spec.width + TREE_HIGHLIGHT_BORDER_PX * 2,
        height: spec.height + TREE_HIGHLIGHT_BORDER_PX * 2,
        anchorX: spec.anchorX + TREE_HIGHLIGHT_BORDER_PX,
        anchorY: spec.anchorY + TREE_HIGHLIGHT_BORDER_PX,
        blocksMovement: spec.blocksMovement,
      };
    }
    return {
      image,
      width: spec.width,
      height: spec.height,
      anchorX: spec.anchorX,
      anchorY: spec.anchorY,
      blocksMovement: spec.blocksMovement,
    };
  },
  createGenerator: (
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator
  ) =>
    new DesertVegetationGenerator(
      worldSeed,
      biomeGen,
      elevationGen,
      DEFAULT_DESERT_VEGETATION_CONFIG,
      DESERT_VEGETATION_VARIANTS
    ),
};

export const SNOW_VEGETATION_CONFIG: BiomeVegetationConfig = {
  biome: Biome.Snow,
  id: 'snow-trees',
  blocksMovement: (variantId: number) => variantId !== 0,
  getSpriteSpec: (assets: TerrainAssets, variantId: number, highlighted = false) => {
    // Ready to populate automatically once snow-biome tree sprites are added
    const image = getTreeSprite(
      assets,
      'tree1',
      Biome.Snow,
      variantId as TreeType,
      highlighted
    );
    if (!image) return null;
    if (highlighted) {
      return {
        image,
        width: TREE_HIGHLIGHTED_WIDTH,
        height: TREE_HIGHLIGHTED_HEIGHT,
        anchorX: GRASS_TREE_ANCHOR_X + TREE_HIGHLIGHT_BORDER_PX,
        anchorY: GRASS_TREE_ANCHOR_Y + TREE_HIGHLIGHT_BORDER_PX,
        blocksMovement: true,
      };
    }
    return {
      image,
      width: TREE_WIDTH,
      height: TREE_HEIGHT,
      anchorX: GRASS_TREE_ANCHOR_X,
      anchorY: GRASS_TREE_ANCHOR_Y,
      blocksMovement: true,
    };
  },
  createGenerator: (
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator
  ) =>
    new TreeGenerator(
      worldSeed,
      biomeGen,
      elevationGen,
      DEFAULT_TREE_CONFIG,
      Biome.Snow,
      SNOW_TREE_VARIANTS
    ),
};

/**
 * Default world vegetation registry:
 * - Grass: shared dynamic grove vegetation (85% Green, 10% Yellow, 5% Red).
 * - Snow: shared dynamic grove vegetation wired to empty snow-tree asset list ([]).
 * - Desert: dedicated multi-layer regional cactus vegetation (100% cactus weighted variant).
 */
export const DEFAULT_VEGETATION_REGISTRY = new VegetationRegistry()
  .register(GRASS_VEGETATION_CONFIG)
  .register(SNOW_VEGETATION_CONFIG)
  .register(DESERT_VEGETATION_CONFIG);

/**
 * Coordinates per-biome vegetation generation for a specific world instance,
 * ensuring each registered vegetation module only populates tiles belonging to
 * its own biome and unregistered biomes produce zero vegetation.
 */
export class BiomeVegetationCoordinator {
  readonly registry: VegetationRegistry;
  private readonly biomeGen: BiomeGenerator;
  private readonly generators = new Map<Biome, BiomeVegetationGenerator>();

  constructor(
    worldSeed: number,
    biomeGen: BiomeGenerator,
    elevationGen: ElevationGenerator,
    registry: VegetationRegistry = DEFAULT_VEGETATION_REGISTRY
  ) {
    this.registry = registry;
    this.biomeGen = biomeGen;

    for (const biome of registry.getRegisteredBiomes()) {
      const config = registry.getConfig(biome);
      if (config) {
        this.generators.set(
          biome,
          config.createGenerator(worldSeed, biomeGen, elevationGen)
        );
      }
    }
  }

  generateChunkVegetation(
    chunkX: number,
    chunkY: number,
    chunkBiomes: Uint8Array,
    chunkElevations?: Int8Array
  ): Uint8Array {
    const result = new Uint8Array(CHUNK_SIZE * CHUNK_SIZE);
    if (this.generators.size === 0) {
      return result;
    }

    // Track which registered biomes appear on dry land (z >= 0) in this chunk
    const presentRegistered = new Set<Biome>();
    for (let i = 0; i < chunkBiomes.length; i++) {
      if (chunkElevations && chunkElevations[i] < 0) continue;
      const b = chunkBiomes[i] as Biome;
      if (this.generators.has(b)) {
        presentRegistered.add(b);
      }
    }

    if (presentRegistered.size === 0) {
      return result;
    }

    for (const biome of presentRegistered) {
      const generator = this.generators.get(biome);
      if (!generator) continue;
      const biomeVeg = generator.generateChunkVegetation(
        chunkX,
        chunkY,
        chunkBiomes
      );
      for (let i = 0; i < result.length; i++) {
        if (chunkElevations && chunkElevations[i] < 0) continue;
        if (chunkBiomes[i] === biome && biomeVeg[i] !== 0) {
          result[i] = biomeVeg[i];
        }
      }
    }

    return result;
  }

  getVegetationAt(worldX: number, worldY: number): number {
    const biome = this.biomeGen.getBiomeAt(worldX, worldY);
    const generator = this.generators.get(biome);
    if (!generator) {
      return 0;
    }
    return generator.getVegetationAt(worldX, worldY);
  }

  isBlocked(biome: Biome, variantId: number): boolean {
    return this.registry.blocksMovement(biome, variantId);
  }
}
