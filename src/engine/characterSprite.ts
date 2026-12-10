import { Direction8 } from '../types/world';

export type CharacterMotion =
  | 'idle'
  | 'walk'
  | 'climbUp'
  | 'climbDown'
  | 'swimIdle'
  | 'swimMove';

const SPRITE_WIDTH = 13;
const SPRITE_HEIGHT = 13;

const PALETTE = {
  outline: '#1c2430',
  hairDark: '#472a1f',
  hairLight: '#6e4230',
  skin: '#f2c6a0',
  skinShade: '#d49a73',
  eye: '#18202b',
  tunic: '#2d6e8e',
  tunicLight: '#4595ba',
  tunicDark: '#1f4e68',
  scarf: '#de7835',
  pack: '#875138',
  pants: '#303b4a',
  pantsDark: '#212935',
  boots: '#824f34',
  bootsDark: '#593422',
};

type PixelSetter = (x: number, y: number, color: string) => void;

function fillRect(
  set: PixelSetter,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string
): void {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      set(px, py, color);
    }
  }
}

/**
 * Generates an original compact 13x13 pixel-art explorer sprite with clear
 * proportions, visible feet, 8-direction facing, climbing poses, and swimming frames.
 */
function paintCharacterFrame(
  dir: Direction8,
  motion: CharacterMotion,
  animStep: number
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = SPRITE_WIDTH;
  canvas.height = SPRITE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const grid: Array<Array<string | null>> = Array.from(
    { length: SPRITE_HEIGHT },
    () => Array<string | null>(SPRITE_WIDTH).fill(null)
  );

  const set: PixelSetter = (x, y, color) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix >= 0 && ix < SPRITE_WIDTH && iy >= 0 && iy < SPRITE_HEIGHT) {
      grid[iy][ix] = color;
    }
  };

  const isSwim = motion === 'swimIdle' || motion === 'swimMove';
  const isWalking = motion !== 'idle' && motion !== 'swimIdle';
  const phase = isWalking ? animStep % 4 : animStep % 2;

  const bobY =
    motion === 'climbUp'
      ? phase === 1 || phase === 3
        ? -1
        : 0
      : motion === 'climbDown'
      ? phase === 1 || phase === 3
        ? 1
        : 0
      : motion === 'walk'
      ? phase === 1 || phase === 3
        ? -1
        : 0
      : 0;

  const isFacingNorth =
    dir === Direction8.N || dir === Direction8.NE || dir === Direction8.NW;
  const isSide = dir === Direction8.E || dir === Direction8.W;
  const isDiagonal =
    dir === Direction8.NE ||
    dir === Direction8.SE ||
    dir === Direction8.SW ||
    dir === Direction8.NW;

  let faceX = 0;
  if (dir === Direction8.E || dir === Direction8.NE || dir === Direction8.SE) {
    faceX = 1;
  } else if (
    dir === Direction8.W ||
    dir === Direction8.NW ||
    dir === Direction8.SW
  ) {
    faceX = -1;
  }

  const cx = 6;
  const headTop = 1 + bobY;
  const torsoTop = 6 + bobY;
  const legTop = 9 + bobY;

  // 1. Legs & boots (or tucked kicking legs for swimming)
  if (isSwim) {
    const kickShift =
      motion === 'swimMove' ? (phase === 0 ? 1 : phase === 2 ? -1 : 0) : 0;
    set(cx - 1 + kickShift, legTop, PALETTE.pants);
    set(cx + 1 - kickShift, legTop, PALETTE.pantsDark);
  } else {
    const leftStepUp =
      motion === 'climbUp'
        ? phase === 0 || phase === 1
          ? 1
          : 0
        : motion === 'walk'
        ? phase === 0
          ? 1
          : 0
        : 0;
    const rightStepUp =
      motion === 'climbUp'
        ? phase === 2 || phase === 3
          ? 1
          : 0
        : motion === 'walk'
        ? phase === 2
          ? 1
          : 0
        : 0;

    if (isSide) {
      const stride = isWalking ? (phase === 0 ? 1 : phase === 2 ? -1 : 0) : 0;
      const backFootX = cx - 1 - stride;
      const frontFootX = cx + stride;
      set(backFootX, legTop, PALETTE.pantsDark);
      fillRect(set, backFootX, legTop + 1 - rightStepUp, 2, 1, PALETTE.bootsDark);
      set(frontFootX, legTop, PALETTE.pants);
      fillRect(
        set,
        frontFootX + (faceX > 0 ? 0 : -1),
        legTop + 1 - leftStepUp,
        2,
        1,
        PALETTE.boots
      );
    } else {
      const legShift = isDiagonal ? faceX : 0;
      const lx = cx - 2 + legShift;
      const rx = cx + 1 + legShift;

      set(lx, legTop, PALETTE.pants);
      fillRect(set, lx, legTop + 1 - leftStepUp, 2, 1, PALETTE.boots);

      set(rx, legTop, PALETTE.pantsDark);
      fillRect(set, rx - 1, legTop + 1 - rightStepUp, 2, 1, PALETTE.bootsDark);
    }
  }

  // 2. Compact Tunic & Scarf
  const torsoW = isSide ? 4 : 5;
  const torsoLeft = cx - Math.floor(torsoW / 2);
  fillRect(set, torsoLeft, torsoTop, torsoW, 3, PALETTE.tunic);
  fillRect(
    set,
    torsoLeft,
    torsoTop,
    Math.ceil(torsoW / 2),
    3,
    PALETTE.tunicLight
  );
  set(torsoLeft + torsoW - 1, torsoTop + 1, PALETTE.tunicDark);
  set(torsoLeft + torsoW - 1, torsoTop + 2, PALETTE.tunicDark);

  // Scarf collar
  fillRect(set, torsoLeft, torsoTop - 1, torsoW, 1, PALETTE.scarf);

  // Backpack when facing North / NE / NW
  if (isFacingNorth) {
    const packX = torsoLeft + 1 - (isDiagonal ? faceX : 0);
    fillRect(set, packX, torsoTop, Math.max(2, torsoW - 2), 2, PALETTE.pack);
  }

  // 3. Arms (wide treading or alternating swimming stroke when in water)
  if (motion === 'swimIdle') {
    const treadY = torsoTop + (phase === 1 ? 0 : 1);
    if (isSide) {
      set(cx + faceX * 2, treadY, PALETTE.tunicLight);
      set(cx + faceX * 2, treadY + 1, PALETTE.skin);
    } else {
      set(torsoLeft - 1, treadY, PALETTE.tunicLight);
      set(torsoLeft - 2, treadY + 1, PALETTE.skin);
      set(torsoLeft + torsoW, treadY, PALETTE.tunicDark);
      set(torsoLeft + torsoW + 1, treadY + 1, PALETTE.skinShade);
    }
  } else if (motion === 'swimMove') {
    // Alternating pixel-art swim stroke
    const leftForward = phase === 0 || phase === 1;
    const rightForward = phase === 2 || phase === 3;
    if (isSide) {
      const strokeOffset = phase === 0 ? 2 : phase === 2 ? -1 : 1;
      const armX = cx + strokeOffset * faceX;
      set(armX, torsoTop, PALETTE.tunicLight);
      set(armX + faceX, torsoTop, PALETTE.skin);
    } else {
      const leftArmY = torsoTop + (leftForward ? -1 : 1);
      const rightArmY = torsoTop + (rightForward ? -1 : 1);
      const leftExtend = leftForward ? 2 : 1;
      const rightExtend = rightForward ? 2 : 1;
      set(torsoLeft - 1, leftArmY, PALETTE.tunicLight);
      set(torsoLeft - leftExtend, leftArmY, PALETTE.skin);
      set(torsoLeft + torsoW, rightArmY, PALETTE.tunicDark);
      set(torsoLeft + torsoW + rightExtend - 1, rightArmY, PALETTE.skinShade);
    }
  } else {
    const armReachY = motion === 'climbUp' ? -1 : 0;
    const armSwing =
      motion === 'walk' || motion === 'climbUp'
        ? phase === 0
          ? 1
          : phase === 2
          ? -1
          : 0
        : 0;

    if (isSide) {
      const armX = cx + armSwing * faceX;
      set(armX, torsoTop + 1 + armReachY, PALETTE.tunicLight);
      set(armX, torsoTop + 2 + armReachY, PALETTE.skin);
    } else {
      const leftArmY = torsoTop + armReachY + (armSwing > 0 ? 1 : 0);
      const rightArmY = torsoTop + armReachY + (armSwing < 0 ? 1 : 0);
      set(torsoLeft - 1, leftArmY, PALETTE.tunicLight);
      set(torsoLeft - 1, leftArmY + 1, PALETTE.skin);
      set(torsoLeft + torsoW, rightArmY, PALETTE.tunicDark);
      set(torsoLeft + torsoW, rightArmY + 1, PALETTE.skinShade);
    }
  }

  // 4. Head & Hair
  const headW = isSide ? 4 : 5;
  const headLeft = cx - Math.floor(headW / 2);

  if (isFacingNorth) {
    fillRect(set, headLeft, headTop, headW, 4, PALETTE.hairDark);
    fillRect(set, headLeft + 1, headTop, headW - 2, 2, PALETTE.hairLight);
    if (isDiagonal) {
      const earX = faceX > 0 ? headLeft + headW - 1 : headLeft;
      set(earX, headTop + 2, PALETTE.skinShade);
    }
  } else {
    fillRect(set, headLeft, headTop + 1, headW, 3, PALETTE.skin);
    set(headLeft + headW - 1, headTop + 2, PALETTE.skinShade);
    fillRect(set, headLeft, headTop, headW, 2, PALETTE.hairDark);
    fillRect(
      set,
      headLeft + 1,
      headTop,
      Math.max(2, headW - 2),
      1,
      PALETTE.hairLight
    );

    if (isSide) {
      const backHairX = faceX > 0 ? headLeft : headLeft + headW - 1;
      set(backHairX, headTop + 2, PALETTE.hairDark);
      const eyeX = faceX > 0 ? headLeft + headW - 1 : headLeft;
      set(eyeX, headTop + 2, PALETTE.eye);
    } else if (isDiagonal) {
      const shift = faceX > 0 ? 1 : 0;
      set(headLeft + 1 + shift, headTop + 2, PALETTE.eye);
      set(headLeft + 3 + (faceX < 0 ? -1 : 0), headTop + 2, PALETTE.eye);
    } else {
      set(headLeft + 1, headTop + 2, PALETTE.eye);
      set(headLeft + 3, headTop + 2, PALETTE.eye);
    }
  }

  // 5. Crisp 1px silhouette outline
  const outlined: Array<Array<string | null>> = Array.from(
    { length: SPRITE_HEIGHT },
    (_, y) => [...grid[y]]
  );
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  for (let y = 0; y < SPRITE_HEIGHT; y++) {
    for (let x = 0; x < SPRITE_WIDTH; x++) {
      if (grid[y][x] !== null) continue;
      let touchesBody = false;
      for (const [dx, dy] of dirs) {
        const nx = x + dx;
        const ny = y + dy;
        if (
          nx >= 0 &&
          nx < SPRITE_WIDTH &&
          ny >= 0 &&
          ny < SPRITE_HEIGHT &&
          grid[ny][nx] !== null
        ) {
          touchesBody = true;
          break;
        }
      }
      if (touchesBody) {
        outlined[y][x] = PALETTE.outline;
      }
    }
  }

  for (let y = 0; y < SPRITE_HEIGHT; y++) {
    for (let x = 0; x < SPRITE_WIDTH; x++) {
      const color = outlined[y][x];
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }

  return canvas;
}

export class CharacterSpriteSheet {
  private readonly cache = new Map<string, HTMLCanvasElement[]>();

  constructor() {
    const motions: CharacterMotion[] = [
      'idle',
      'walk',
      'climbUp',
      'climbDown',
      'swimIdle',
      'swimMove',
    ];
    for (let d = 0; d < 8; d++) {
      const dir = d as Direction8;
      for (const motion of motions) {
        const count = motion === 'idle' || motion === 'swimIdle' ? 2 : 4;
        const frames: HTMLCanvasElement[] = [];
        for (let i = 0; i < count; i++) {
          frames.push(paintCharacterFrame(dir, motion, i));
        }
        this.cache.set(`${dir}:${motion}`, frames);
      }
    }
  }

  getSprite(
    dir: Direction8,
    motion: CharacterMotion,
    animTimeSeconds: number
  ): HTMLCanvasElement {
    const frames = this.cache.get(`${dir}:${motion}`)!;
    if (motion === 'idle') {
      const idx = Math.floor(animTimeSeconds * 1.8) % frames.length;
      return frames[idx];
    }
    if (motion === 'swimIdle') {
      const idx = Math.floor(animTimeSeconds * 2.4) % frames.length;
      return frames[idx];
    }
    if (motion === 'swimMove') {
      const idx = Math.floor(animTimeSeconds * 7.2) % frames.length;
      return frames[idx];
    }
    const fps = motion === 'walk' ? 8 : 9;
    const idx = Math.floor(animTimeSeconds * fps) % frames.length;
    return frames[idx];
  }
}
