import { useEffect, useRef } from 'react';
import { TerrainAssets } from '../engine/assets';
import { IsometricCamera } from '../engine/camera';
import { ChunkManager } from '../engine/chunkManager';
import { worldToTileCenterScreen } from '../engine/projection';
import { renderIsometricWorld } from '../engine/renderer';
import { createPrng, deriveStreamSeed } from '../engine/seed';
import { CURRENT_WORLD_GEN_VERSION } from '../types/world';

interface WorldPreviewCanvasProps {
  seed: number;
  assets: TerrainAssets | null;
}

export function WorldPreviewCanvas({ seed, assets }: WorldPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chunkManagerRef = useRef<ChunkManager | null>(null);
  const originRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  useEffect(() => {
    const rng = createPrng(deriveStreamSeed(seed, 0x3a91c7d5));
    const startX = Math.round((rng() - 0.5) * 400);
    const startY = Math.round((rng() - 0.5) * 400);
    originRef.current = { x: startX, y: startY };

    const manager = new ChunkManager(seed, CURRENT_WORLD_GEN_VERSION);
    manager.preloadAround(startX, startY, 1);
    chunkManagerRef.current = manager;
  }, [seed]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !assets) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const camera = new IsometricCamera();
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    const startTime = performance.now();

    const resizeAndRender = (now: number) => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pixelW = Math.max(1, Math.round(rect.width * dpr));
      const pixelH = Math.max(1, Math.round(rect.height * dpr));

      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }

      const manager = chunkManagerRef.current;
      if (manager) {
        const elapsed = prefersReducedMotion ? 0 : (now - startTime) * 0.001;
        const { x: ox, y: oy } = originRef.current;
        const focusX = ox + elapsed * 2.1;
        const focusY = oy + elapsed * 1.15 + Math.sin(elapsed * 0.07) * 24;

        manager.updateAroundPlayer(focusX, focusY, 1, 0.5, 2);
        const target = worldToTileCenterScreen(focusX, focusY, 1);
        camera.x = target.x;
        camera.y = target.y;
        camera.setZoom(rect.width < 480 ? 1.5 : 1.75);

        renderIsometricWorld(
          ctx,
          pixelW,
          pixelH,
          camera,
          manager,
          assets,
          null,
          null,
          elapsed,
          undefined,
          dpr
        );
      }

      rafId = requestAnimationFrame(resizeAndRender);
    };

    rafId = requestAnimationFrame(resizeAndRender);
    return () => cancelAnimationFrame(rafId);
  }, [assets, seed]);

  return (
    <div
      className="fixed inset-0 z-0 overflow-hidden bg-[#141A1E] pointer-events-none select-none"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="block w-full h-full pixelated" />
      <div className="absolute inset-0 bg-[#0d1317]/25" />
    </div>
  );
}
