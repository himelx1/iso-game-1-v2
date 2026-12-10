import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Minus, Plus } from 'lucide-react';
import { TerrainAssets } from '../engine/assets';
import { IsometricCamera } from '../engine/camera';
import { CharacterSpriteSheet } from '../engine/characterSprite';
import { ChunkManager } from '../engine/chunkManager';
import { FootstepAudioPlayer } from '../engine/footstepAudio';
import { PlayerController } from '../engine/playerController';
import { pickTileAtScreen } from '../engine/projection';
import {
  pickTreeAtScreen,
  renderIsometricWorld,
  TargetHighlight,
} from '../engine/renderer';
import { saveWorldProgress } from '../storage/worldStore';
import {
  GridPoint,
  LEGACY_WORLD_GEN_VERSION,
  WorldRecord,
} from '../types/world';

interface WorldViewportProps {
  world: WorldRecord;
  assets: TerrainAssets;
  preloadedManager?: ChunkManager | null;
  preloadedSprites?: CharacterSpriteSheet | null;
  onFirstFrameRendered?: () => void;
  onExit: () => void;
}

export function WorldViewport({
  world,
  assets,
  preloadedManager = null,
  preloadedSprites = null,
  onFirstFrameRendered,
  onExit,
}: WorldViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [exiting, setExiting] = useState(false);

  // Mutable engine refs for 60fps animation loop without React re-render overhead
  const chunkManagerRef = useRef<ChunkManager | null>(null);
  const playerRef = useRef<PlayerController | null>(null);
  const cameraRef = useRef<IsometricCamera | null>(null);
  const spritesRef = useRef<CharacterSpriteSheet | null>(preloadedSprites);
  const footstepAudioRef = useRef<FootstepAudioPlayer | null>(null);
  const assetsRef = useRef<TerrainAssets>(assets);
  assetsRef.current = assets;
  const onFirstFrameRenderedRef = useRef(onFirstFrameRendered);
  onFirstFrameRenderedRef.current = onFirstFrameRendered;
  const firstFrameSentRef = useRef(false);
  const highlightedTreeRef = useRef<GridPoint | null>(null);
  const lastSavedPosRef = useRef<{ x: number; y: number; z: number }>({
    x: world.playerX,
    y: world.playerY,
    z: world.playerZ,
  });

  const persistProgress = useCallback(async () => {
    const player = playerRef.current;
    const manager = chunkManagerRef.current;
    if (!player || !manager) return;

    const px = Math.round(player.worldX * 100) / 100;
    const py = Math.round(player.worldY * 100) / 100;
    const pz = manager.getElevationAt(Math.round(player.worldX), Math.round(player.worldY));

    const prev = lastSavedPosRef.current;
    if (
      Math.abs(px - prev.x) < 0.01 &&
      Math.abs(py - prev.y) < 0.01 &&
      pz === prev.z
    ) {
      return;
    }

    try {
      await saveWorldProgress(world.id, px, py, pz);
      lastSavedPosRef.current = { x: px, y: py, z: pz };
      setSaveError(null);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save world progress.');
    }
  }, [world.id]);

  // Initialize deterministic world, chunk cache, player, and camera
  useEffect(() => {
    firstFrameSentRef.current = false;
    const expectedVersion = world.worldGenVersion ?? LEGACY_WORLD_GEN_VERSION;
    const canReuseManager =
      preloadedManager !== null &&
      preloadedManager.seed === world.seed &&
      preloadedManager.worldGenVersion === expectedVersion;
    const manager = canReuseManager
      ? preloadedManager
      : new ChunkManager(world.seed, expectedVersion);
    manager.preloadAround(world.playerX, world.playerY);
    const roundedX = Math.round(world.playerX);
    const roundedY = Math.round(world.playerY);
    const safeTile = manager.isTreeBlocked(roundedX, roundedY, true)
      ? manager.findNearestOpenTile(roundedX, roundedY)
      : { x: world.playerX, y: world.playerY };
    const actualZ = manager.getElevationAt(
      Math.round(safeTile.x),
      Math.round(safeTile.y)
    );

    const player = new PlayerController(safeTile.x, safeTile.y, actualZ);
    const camera = new IsometricCamera();
    const w = window.innerWidth || 390;
    const h = window.innerHeight || 844;
    camera.resetToTarget(player.worldX, player.worldY, player.renderZ, w, h);

    if (!spritesRef.current) {
      spritesRef.current = preloadedSprites ?? new CharacterSpriteSheet();
    }

    chunkManagerRef.current = manager;
    playerRef.current = player;
    cameraRef.current = camera;
    highlightedTreeRef.current = null;
    lastSavedPosRef.current = { x: safeTile.x, y: safeTile.y, z: actualZ };
  }, [world, preloadedManager, preloadedSprites]);

  // Footstep audio player lifecycle and mobile browser gesture unlock
  useEffect(() => {
    const audio = new FootstepAudioPlayer(assets);
    footstepAudioRef.current = audio;

    const handleUnlock = () => {
      audio.unlock();
    };
    window.addEventListener('pointerdown', handleUnlock, { passive: true });
    window.addEventListener('touchstart', handleUnlock, { passive: true });
    window.addEventListener('keydown', handleUnlock, { passive: true });

    return () => {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('touchstart', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
      audio.dispose();
      if (footstepAudioRef.current === audio) {
        footstepAudioRef.current = null;
      }
    };
  }, [assets]);

  // Render loop + periodic/lifecycle autosave
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTime = performance.now();
    let timeSinceSave = 0;

    const frame = (now: number) => {
      const dt = Math.max(0.001, (now - lastTime) * 0.001);
      lastTime = now;

      const manager = chunkManagerRef.current;
      const player = playerRef.current;
      const camera = cameraRef.current;
      const sprites = spritesRef.current;

      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pixelW = Math.max(1, Math.round(rect.width * dpr));
      const pixelH = Math.max(1, Math.round(rect.height * dpr));

      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }

      if (manager && player && camera && sprites) {
        const wasWalking = player.isWalking;
        player.update(dt, manager);
        const footstepBiome = manager.getBiomeAt(
          Math.round(player.worldX),
          Math.round(player.worldY)
        );
        const isClimbing =
          !player.isSwimming &&
          (player.motionState === 'climbUp' || player.motionState === 'climbDown');
        footstepAudioRef.current?.update(
          dt,
          player.isWalking && !player.isSwimming,
          footstepBiome,
          isClimbing
        );
        manager.updateAroundPlayer(
          player.worldX,
          player.worldY,
          player.moveDirX,
          player.moveDirY,
          2
        );
        camera.follow(player.worldX, player.worldY, player.renderZ, dt);

        timeSinceSave += dt;
        const finishedWalk = wasWalking && !player.isWalking;
        if (finishedWalk || (player.isWalking && timeSinceSave >= 3.5)) {
          timeSinceSave = 0;
          void persistProgress();
        }

        const sprite = sprites.getSprite(
          player.direction,
          player.motionState,
          player.animTime
        );

        let targetHighlight: TargetHighlight | null = null;
        if (player.currentDestination) {
          targetHighlight = {
            x: player.currentDestination.x,
            y: player.currentDestination.y,
            z: manager.getElevationAt(
              player.currentDestination.x,
              player.currentDestination.y
            ),
          };
        }

        const tileOpacities = player.getTileOpacities();

        renderIsometricWorld(
          ctx,
          pixelW,
          pixelH,
          camera,
          manager,
          assets,
          {
            worldX: player.worldX,
            worldY: player.worldY,
            worldZ: player.worldZ,
            renderZ: player.renderZ,
            isSwimming: player.isSwimming,
            isMoving: player.isWalking,
            sprite,
            depthOrder: player.depthOrder,
            occlusionZ: player.occlusionZ,
            activeClimbTarget: player.activeClimbTarget,
          },
          targetHighlight,
          player.animTime,
          tileOpacities.size > 0 ? tileOpacities : undefined,
          dpr,
          highlightedTreeRef.current
        );

        if (!firstFrameSentRef.current) {
          firstFrameSentRef.current = true;
          onFirstFrameRenderedRef.current?.();
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        footstepAudioRef.current?.stop();
        void persistProgress();
      }
    };
    const handlePageHide = () => {
      footstepAudioRef.current?.stop();
      void persistProgress();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [assets, persistProgress]);

  // Multi-touch pinch-to-zoom + touch-to-move pointer handling
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const pointers = new Map<
      number,
      { x: number; y: number; startX: number; startY: number }
    >();
    let isPinching = false;
    let pinchStartDist = 0;
    let pinchStartZoom = 2.0;

    const getPinchDistance = (): number => {
      const pts = Array.from(pointers.values());
      if (pts.length < 2) return 0;
      return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    };

    const handlePointerDown = (e: PointerEvent) => {
      e.preventDefault();
      footstepAudioRef.current?.unlock();
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture unsupported
      }

      pointers.set(e.pointerId, {
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
      });

      if (pointers.size >= 2) {
        isPinching = true;
        pinchStartDist = Math.max(1, getPinchDistance());
        pinchStartZoom = cameraRef.current?.zoom ?? 2.0;
      } else {
        isPinching = false;
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      const entry = pointers.get(e.pointerId);
      if (!entry) return;
      entry.x = e.clientX;
      entry.y = e.clientY;

      if (pointers.size >= 2 && isPinching && cameraRef.current) {
        const dist = getPinchDistance();
        if (pinchStartDist > 0) {
          cameraRef.current.setZoom(pinchStartZoom * (dist / pinchStartDist));
        }
      }
    };

    const handlePointerUpOrCancel = (e: PointerEvent) => {
      const entry = pointers.get(e.pointerId);
      pointers.delete(e.pointerId);

      if (e.type === 'pointerup' && entry && !isPinching && pointers.size === 0) {
        const moved = Math.hypot(e.clientX - entry.startX, e.clientY - entry.startY);
        if (moved <= 16) {
          const camera = cameraRef.current;
          const manager = chunkManagerRef.current;
          const player = playerRef.current;
          if (camera && manager && player) {
            const rect = canvas.getBoundingClientRect();
            const logical = camera.viewportToLogical(
              e.clientX - rect.left,
              e.clientY - rect.top,
              rect.width,
              rect.height
            );
            const sprites = spritesRef.current;
            const charPayload = sprites
              ? {
                  worldX: player.worldX,
                  worldY: player.worldY,
                  worldZ: player.worldZ,
                  renderZ: player.renderZ,
                  isSwimming: player.isSwimming,
                  isMoving: player.isWalking,
                  sprite: sprites.getSprite(
                    player.direction,
                    player.motionState,
                    player.animTime
                  ),
                  depthOrder: player.depthOrder,
                  occlusionZ: player.occlusionZ,
                  activeClimbTarget: player.activeClimbTarget,
                }
              : null;

            const hitTree = pickTreeAtScreen(
              logical.x,
              logical.y,
              camera,
              rect.width,
              rect.height,
              manager,
              assetsRef.current,
              charPayload,
              highlightedTreeRef.current
            );

            if (hitTree) {
              highlightedTreeRef.current = hitTree;
              player.setDestination(hitTree.x, hitTree.y, manager);
            } else {
              highlightedTreeRef.current = null;
              const picked = pickTileAtScreen(logical.x, logical.y, (tx, ty) =>
                manager.getElevationAt(tx, ty, true)
              );
              player.setDestination(picked.x, picked.y, manager);
            }
          }
        }
      }

      if (pointers.size < 2) {
        isPinching = false;
      }
    };

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const camera = cameraRef.current;
      if (!camera) return;
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      camera.setZoom(camera.zoom * factor);
    };

    const preventTouchGesture = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };

    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerUpOrCancel);
    canvas.addEventListener('pointercancel', handlePointerUpOrCancel);
    canvas.addEventListener('wheel', handleWheel, { passive: false });
    canvas.addEventListener('touchstart', preventTouchGesture, { passive: false });
    canvas.addEventListener('touchmove', preventTouchGesture, { passive: false });

    return () => {
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUpOrCancel);
      canvas.removeEventListener('pointercancel', handlePointerUpOrCancel);
      canvas.removeEventListener('wheel', handleWheel);
      canvas.removeEventListener('touchstart', preventTouchGesture);
      canvas.removeEventListener('touchmove', preventTouchGesture);
    };
  }, []);

  const handleBack = async () => {
    setExiting(true);
    await persistProgress();
    setExiting(false);
    onExit();
  };

  const adjustZoom = (factor: number) => {
    const camera = cameraRef.current;
    if (camera) {
      camera.setZoom(camera.zoom * factor);
    }
  };

  return (
    <div className="relative w-full h-dvh overflow-hidden bg-[#111921] select-none">
      <canvas
        ref={canvasRef}
        className="block w-full h-full touch-none pixelated"
        aria-label={`Isometric world ${world.name}`}
      />

      {/* Minimal Top Bar (< 15% mobile viewport height) */}
      <header className="pointer-events-none fixed top-0 left-0 right-0 z-20 flex items-center justify-between gap-3 px-3 py-2.5 sm:px-5 sm:py-3">
        <div className="pointer-events-auto flex items-center gap-3 min-w-0 rounded-xl bg-[#0e151c]/85 backdrop-blur-md border border-slate-700/60 pr-3.5 pl-1.5 py-1">
          <button
            type="button"
            onClick={handleBack}
            disabled={exiting}
            className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#1a2632] px-3 py-1.5 text-xs font-semibold text-slate-100 hover:bg-[#233342] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Worlds</span>
          </button>

          <div className="flex items-baseline gap-2 min-w-0 text-xs">
            <span className="font-medium text-white truncate max-w-[140px] sm:max-w-[240px]">
              {world.name}
            </span>
            <span aria-hidden="true" className="text-slate-500">
              ·
            </span>
            <span className="font-mono text-slate-300 whitespace-nowrap shrink-0">
              Seed {world.seed}
            </span>
          </div>
        </div>
      </header>

      {saveError && (
        <div
          role="alert"
          className="fixed top-16 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-sm z-20 rounded-xl border border-red-500/40 bg-red-950/85 backdrop-blur-md px-3.5 py-2 text-xs text-red-200"
        >
          {saveError}
        </div>
      )}

      {/* Discrete Corner Zoom Controls (supplementing two-finger pinch-to-zoom) */}
      <div className="fixed bottom-4 right-4 z-20 flex flex-col gap-1.5 rounded-xl bg-[#0e151c]/80 backdrop-blur-md border border-slate-700/60 p-1">
        <button
          type="button"
          onClick={() => adjustZoom(1.22)}
          aria-label="Zoom in"
          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-200 hover:bg-[#1e2c39] active:scale-95 transition-all cursor-pointer"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => adjustZoom(0.82)}
          aria-label="Zoom out"
          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-200 hover:bg-[#1e2c39] active:scale-95 transition-all cursor-pointer"
        >
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
