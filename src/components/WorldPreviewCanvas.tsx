import { useEffect, useRef } from 'react';
import { TerrainAssets } from '../engine/assets';
import { IsometricCamera } from '../engine/camera';
import { ChunkManager } from '../engine/chunkManager';
import { worldToTileCenterScreen } from '../engine/projection';
import { renderIsometricWorld } from '../engine/renderer';

import { CURRENT_WORLD_GEN_VERSION } from '../types/world';

interface WorldPreviewCanvasProps {
  seed: number;
  assets: TerrainAssets | null;
}

export function WorldPreviewCanvas({ seed, assets }: WorldPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chunkManagerRef = useRef<ChunkManager | null>(null);

  useEffect(() => {
    const manager = new ChunkManager(seed, CURRENT_WORLD_GEN_VERSION);
    // Lightweight preview: preload only immediate 3x3 chunks around origin
    manager.preloadAround(0, 0, 1);
    chunkManagerRef.current = manager;
  }, [seed]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !assets) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const camera = new IsometricCamera();
    camera.setZoom(2.5);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let startTime = performance.now();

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
        // Slowly glide camera across broad generated plateaus and biome borders
        const focusX = Math.sin(elapsed * 0.045) * 90;
        const focusY = Math.cos(elapsed * 0.035) * 90;
        manager.updateAroundPlayer(focusX, focusY, 0, 0, 1);
        const z = manager.getElevationAt(Math.round(focusX), Math.round(focusY));
        const target = worldToTileCenterScreen(focusX, focusY, z);
        camera.x = target.x;
        camera.y = target.y;
        camera.setZoom(rect.width < 420 ? 1.25 : 1.5);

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
    <div className="relative w-full h-56 sm:h-64 lg:h-72 overflow-hidden rounded-xl border border-slate-700/60 bg-[#111921]">
      <canvas
        ref={canvasRef}
        className="block w-full h-full pixelated"
        aria-label={`Live procedural isometric terrain preview for seed ${seed}`}
      />
      {!assets && (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-400">
          Loading terrain tiles...
        </div>
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-[#0b1117]/90 via-[#0b1117]/40 to-transparent" />
      <div className="pointer-events-none absolute bottom-3 left-3.5 right-3.5 flex items-center justify-between text-xs text-slate-200">
        <span className="font-medium tracking-wide">Live Procedural Preview</span>
        <span className="font-mono text-slate-300">Seed {seed}</span>
      </div>
    </div>
  );
}
