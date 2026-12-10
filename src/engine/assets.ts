import { Biome, TreeType } from '../types/world';

export const GRASS_TILE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/grassbiometile.png';
export const SNOW_TILE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/snowbiometile.png';
export const DESERT_TILE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/tiledesertbiome.png';

export const UNDERWATER_TILE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/underwater-tile.png';
export const WATER_TILE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/water-tile.png';

export const RED_TREE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/tree1normalbiomeredcolour.png';
export const GREEN_TREE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/tree1normalbiomegreencolour.png';
export const YELLOW_TREE_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/tree1mormalbiomeyellowcolour.png';

export const GREEN_TREE_HIGHLIGHTED_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/Tree/tree1-gressbiome-highlighet-greentree.png';
export const YELLOW_TREE_HIGHLIGHTED_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/Tree/tree1-gressbiome-highlighet-yellowtree.png';
export const RED_TREE_HIGHLIGHTED_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/Tree/tree1-gressbiome-highlighet-redtree.png';

export const DESERT_CACTUS_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/Tree/tree1-desertbiome-cactus-maintree.png';
export const DESERT_CACTUS_HIGHLIGHTED_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/Tree/tree1-desertbiome-cactus-highlight.png';

export const WALKING_DESERT_SFX_URL =
  'https://raw.githubusercontent.com/mh1703876-creator/Assets/main/iso/walking-desertbiome.wav';

export type TreeModelId = 'tree1' | (string & {});
export type TreeBiomeId = 'grass' | 'snow' | 'desert' | (string & {});
export type FootstepBiomeId = 'grass' | 'desert' | 'snow';
export type TreeColorId = 'green' | 'yellow' | 'red' | 'cactus' | (string & {});

export interface FootstepAudioAsset {
  url: string;
  data: ArrayBuffer | null;
}

export type BiomeFootstepAudioMap = Record<FootstepBiomeId, FootstepAudioAsset>;

export interface TreeVariantSpritePair {
  normal: HTMLImageElement;
  highlighted: HTMLImageElement;
}

export type TreeAssetRegistry = Record<
  TreeModelId,
  Partial<Record<TreeBiomeId, Partial<Record<TreeColorId, TreeVariantSpritePair>>>>
>;

export interface BiomeSidePalette {
  leftLip: string;
  rightLip: string;
  leftBody: string;
  rightBody: string;
  rimHighlight: string;
  rimShade: string;
  cliffCrease: string;
  cornerEdge: string;
}

export interface TerrainAssets {
  grassImage: HTMLImageElement;
  snowImage: HTMLImageElement;
  desertImage: HTMLImageElement;
  underwaterImage: HTMLImageElement;
  waterImage: HTMLImageElement;
  greenTreeImage: HTMLImageElement;
  yellowTreeImage: HTMLImageElement;
  redTreeImage: HTMLImageElement;
  greenTreeHighlightedImage: HTMLImageElement;
  yellowTreeHighlightedImage: HTMLImageElement;
  redTreeHighlightedImage: HTMLImageElement;
  desertCactusImage: HTMLImageElement;
  desertCactusHighlightedImage: HTMLImageElement;
  trees: TreeAssetRegistry;
  footsteps: BiomeFootstepAudioMap;
  grassSide: BiomeSidePalette;
  snowSide: BiomeSidePalette;
  desertSide: BiomeSidePalette;
  underwaterSide: BiomeSidePalette;
  loaded: boolean;
}

const DEFAULT_GRASS_SIDE: BiomeSidePalette = {
  leftLip: '#348d4a',
  rightLip: '#275942',
  leftBody: '#874d44',
  rightBody: '#623934',
  rimHighlight: '#85df6d',
  rimShade: '#2c7640',
  cliffCrease: 'rgba(24, 30, 34, 0.36)',
  cornerEdge: '#3d2427',
};

const DEFAULT_SNOW_SIDE: BiomeSidePalette = {
  leftLip: '#d2e3eb',
  rightLip: '#aabfd5',
  leftBody: '#845340',
  rightBody: '#623b33',
  rimHighlight: '#ffffff',
  rimShade: '#97b0c8',
  cliffCrease: 'rgba(28, 38, 52, 0.34)',
  cornerEdge: '#3d2527',
};

const DEFAULT_DESERT_SIDE: BiomeSidePalette = {
  leftLip: '#eec484',
  rightLip: '#bf8e73',
  leftBody: '#8a5046',
  rightBody: '#683b36',
  rimHighlight: '#fce9b3',
  rimShade: '#cca871',
  cliffCrease: 'rgba(34, 24, 20, 0.34)',
  cornerEdge: '#452827',
};

const DEFAULT_UNDERWATER_SIDE: BiomeSidePalette = {
  leftLip: '#426a75',
  rightLip: '#31525c',
  leftBody: '#2b4752',
  rightBody: '#1e333c',
  rimHighlight: '#67939c',
  rimShade: '#355661',
  cliffCrease: 'rgba(8, 22, 34, 0.42)',
  cornerEdge: '#15252d',
};

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function shadeHex(r: number, g: number, b: number, factor: number): string {
  return rgbToHex(r * factor, g * factor, b * factor);
}

function liftHex(r: number, g: number, b: number, amount: number): string {
  return rgbToHex(
    r + (255 - r) * amount,
    g + (255 - g) * amount,
    b + (255 - b) * amount
  );
}

/**
 * Samples pixel colors directly from the unmodified loaded tile image using
 * an offscreen read-only canvas without altering the original image asset.
 */
function sampleSidePaletteFromImage(
  img: HTMLImageElement,
  fallback: BiomeSidePalette
): BiomeSidePalette {
  try {
    const w = img.naturalWidth || 32;
    const h = img.naturalHeight || 32;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return fallback;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;

    const getPixel = (x: number, y: number): [number, number, number, number] => {
      const idx = (y * w + x) * 4;
      return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    };

    const [topR, topG, topB, topA] = getPixel(Math.floor(w * 0.48), Math.floor(h * 0.25));
    if (topA === 0) return fallback;

    const [leftLipR, leftLipG, leftLipB, leftLipA] = getPixel(8, Math.min(h - 1, 15));
    const [rightLipR, rightLipG, rightLipB, rightLipA] = getPixel(23, Math.min(h - 1, 15));
    const [leftBodyR, leftBodyG, leftBodyB, leftBodyA] = getPixel(8, Math.min(h - 1, 24));
    const [rightBodyR, rightBodyG, rightBodyB, rightBodyA] = getPixel(23, Math.min(h - 1, 24));
    const [edgeR, edgeG, edgeB, edgeA] = getPixel(0, Math.min(h - 1, 18));

    const leftLip =
      leftLipA > 200
        ? rgbToHex(leftLipR, leftLipG, leftLipB)
        : shadeHex(topR, topG, topB, 0.72);
    const rightLip =
      rightLipA > 200
        ? rgbToHex(rightLipR, rightLipG, rightLipB)
        : shadeHex(topR, topG, topB, 0.52);

    const leftBody =
      leftBodyA > 200
        ? rgbToHex(leftBodyR, leftBodyG, leftBodyB)
        : shadeHex(topR, topG, topB, 0.56);
    const rightBody =
      rightBodyA > 200
        ? rgbToHex(rightBodyR, rightBodyG, rightBodyB)
        : shadeHex(topR, topG, topB, 0.42);
    const cornerEdge =
      edgeA > 200 ? rgbToHex(edgeR, edgeG, edgeB) : fallback.cornerEdge;

    return {
      leftLip,
      rightLip,
      leftBody,
      rightBody,
      rimHighlight: liftHex(topR, topG, topB, 0.22),
      rimShade:
        leftLipA > 200
          ? shadeHex(leftLipR, leftLipG, leftLipB, 0.86)
          : shadeHex(topR, topG, topB, 0.65),
      cliffCrease: fallback.cliffCrease,
      cornerEdge,
    };
  } catch {
    return fallback;
  }
}

function loadSingleImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

function loadAudioBufferBytes(url: string): Promise<ArrayBuffer | null> {
  return fetch(url)
    .then((res) => (res.ok ? res.arrayBuffer() : null))
    .catch(() => null);
}

let cachedPromise: Promise<TerrainAssets> | null = null;
let cachedAssets: TerrainAssets | null = null;

/**
 * Loads all supplied biome terrain, water, vegetation, and audio assets once and caches them for reuse.
 */
export function loadTerrainAssets(): Promise<TerrainAssets> {
  if (cachedAssets) {
    return Promise.resolve(cachedAssets);
  }
  if (!cachedPromise) {
    cachedPromise = Promise.all([
      loadSingleImage(GRASS_TILE_URL),
      loadSingleImage(SNOW_TILE_URL),
      loadSingleImage(DESERT_TILE_URL),
      loadSingleImage(UNDERWATER_TILE_URL),
      loadSingleImage(WATER_TILE_URL),
      loadSingleImage(GREEN_TREE_URL),
      loadSingleImage(YELLOW_TREE_URL),
      loadSingleImage(RED_TREE_URL),
      loadSingleImage(GREEN_TREE_HIGHLIGHTED_URL),
      loadSingleImage(YELLOW_TREE_HIGHLIGHTED_URL),
      loadSingleImage(RED_TREE_HIGHLIGHTED_URL),
      loadSingleImage(DESERT_CACTUS_URL),
      loadSingleImage(DESERT_CACTUS_HIGHLIGHTED_URL),
      loadAudioBufferBytes(WALKING_DESERT_SFX_URL),
    ]).then(
      ([
        grassImage,
        snowImage,
        desertImage,
        underwaterImage,
        waterImage,
        greenTreeImage,
        yellowTreeImage,
        redTreeImage,
        greenTreeHighlightedImage,
        yellowTreeHighlightedImage,
        redTreeHighlightedImage,
        desertCactusImage,
        desertCactusHighlightedImage,
        walkingDesertBytes,
      ]) => {
        const trees: TreeAssetRegistry = {
          tree1: {
            grass: {
              green: {
                normal: greenTreeImage,
                highlighted: greenTreeHighlightedImage,
              },
              yellow: {
                normal: yellowTreeImage,
                highlighted: yellowTreeHighlightedImage,
              },
              red: {
                normal: redTreeImage,
                highlighted: redTreeHighlightedImage,
              },
            },
            desert: {
              cactus: {
                normal: desertCactusImage,
                highlighted: desertCactusHighlightedImage,
              },
            },
          },
        };

        const desertWalkAsset: FootstepAudioAsset = {
          url: WALKING_DESERT_SFX_URL,
          data: walkingDesertBytes,
        };
        const footsteps: BiomeFootstepAudioMap = {
          grass: desertWalkAsset,
          desert: desertWalkAsset,
          snow: desertWalkAsset,
        };

        cachedAssets = {
          grassImage,
          snowImage,
          desertImage,
          underwaterImage,
          waterImage,
          greenTreeImage,
          yellowTreeImage,
          redTreeImage,
          greenTreeHighlightedImage,
          yellowTreeHighlightedImage,
          redTreeHighlightedImage,
          desertCactusImage,
          desertCactusHighlightedImage,
          trees,
          footsteps,
          grassSide: sampleSidePaletteFromImage(grassImage, DEFAULT_GRASS_SIDE),
          snowSide: sampleSidePaletteFromImage(snowImage, DEFAULT_SNOW_SIDE),
          desertSide: sampleSidePaletteFromImage(desertImage, DEFAULT_DESERT_SIDE),
          underwaterSide: sampleSidePaletteFromImage(
            underwaterImage,
            DEFAULT_UNDERWATER_SIDE
          ),
          loaded: true,
        };
        return cachedAssets;
      }
    );
  }
  return cachedPromise;
}

export function getBiomeTileImage(
  assets: TerrainAssets,
  biome: Biome
): HTMLImageElement {
  switch (biome) {
    case Biome.Snow:
      return assets.snowImage;
    case Biome.Desert:
      return assets.desertImage;
    case Biome.Grass:
    default:
      return assets.grassImage;
  }
}

export function getBiomeSidePalette(
  assets: TerrainAssets,
  biome: Biome
): BiomeSidePalette {
  switch (biome) {
    case Biome.Snow:
      return assets.snowSide;
    case Biome.Desert:
      return assets.desertSide;
    case Biome.Grass:
    default:
      return assets.grassSide;
  }
}

export function biomeToTreeBiomeId(biome: Biome): TreeBiomeId {
  switch (biome) {
    case Biome.Snow:
      return 'snow';
    case Biome.Desert:
      return 'desert';
    case Biome.Grass:
    default:
      return 'grass';
  }
}

export function biomeToFootstepId(biome: Biome): FootstepBiomeId {
  switch (biome) {
    case Biome.Snow:
      return 'snow';
    case Biome.Desert:
      return 'desert';
    case Biome.Grass:
    default:
      return 'grass';
  }
}

export function getBiomeFootstepAsset(
  assets: TerrainAssets,
  biome: Biome
): FootstepAudioAsset {
  return assets.footsteps[biomeToFootstepId(biome)];
}

export function treeTypeToColorId(treeType: TreeType): TreeColorId | null {
  if (treeType === TreeType.Green) return 'green';
  if (treeType === TreeType.Yellow) return 'yellow';
  if (treeType === TreeType.Red) return 'red';
  return null;
}

export function getTreeVariantSprite(
  assets: TerrainAssets,
  model: TreeModelId,
  biome: Biome,
  variantKey: TreeColorId,
  highlighted = false
): HTMLImageElement | null {
  const biomeId = biomeToTreeBiomeId(biome);
  const pair = assets.trees[model]?.[biomeId]?.[variantKey];
  if (!pair) return null;
  return highlighted ? pair.highlighted : pair.normal;
}

export function getTreeSprite(
  assets: TerrainAssets,
  model: TreeModelId,
  biome: Biome,
  treeType: TreeType,
  highlighted = false
): HTMLImageElement | null {
  const colorId = treeTypeToColorId(treeType);
  if (!colorId) return null;
  return getTreeVariantSprite(assets, model, biome, colorId, highlighted);
}

export function getTreeImage(
  assets: TerrainAssets,
  treeType: TreeType,
  highlighted = false
): HTMLImageElement | null {
  return getTreeSprite(assets, 'tree1', Biome.Grass, treeType, highlighted);
}
