import { useEffect, useState } from 'react';

interface OpeningSequenceProps {
  onComplete: () => void;
}

interface PixelParticle {
  id: number;
  leftPct: number;
  topPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  color: string;
}

const PARTICLES: PixelParticle[] = [
  { id: 1, leftPct: 12, topPct: 72, sizePx: 4, durationSec: 4.2, delaySec: 0, color: '#4d7c47' },
  { id: 2, leftPct: 24, topPct: 38, sizePx: 2, durationSec: 5.0, delaySec: 0.4, color: '#6b9e63' },
  { id: 3, leftPct: 37, topPct: 81, sizePx: 4, durationSec: 4.6, delaySec: 0.8, color: '#3b5e3a' },
  { id: 4, leftPct: 48, topPct: 26, sizePx: 2, durationSec: 3.9, delaySec: 0.2, color: '#83b87a' },
  { id: 5, leftPct: 61, topPct: 68, sizePx: 4, durationSec: 4.8, delaySec: 0.6, color: '#4d7c47' },
  { id: 6, leftPct: 74, topPct: 44, sizePx: 2, durationSec: 4.3, delaySec: 0.1, color: '#6b9e63' },
  { id: 7, leftPct: 86, topPct: 77, sizePx: 4, durationSec: 5.1, delaySec: 0.5, color: '#3b5e3a' },
  { id: 8, leftPct: 18, topPct: 56, sizePx: 2, durationSec: 4.1, delaySec: 1.0, color: '#9ac78f' },
  { id: 9, leftPct: 55, topPct: 84, sizePx: 2, durationSec: 4.5, delaySec: 0.3, color: '#6b9e63' },
  { id: 10, leftPct: 82, topPct: 30, sizePx: 4, durationSec: 4.7, delaySec: 0.7, color: '#4d7c47' },
];

type SplashStage = 'title' | 'studio';

export function OpeningSequence({ onComplete }: OpeningSequenceProps) {
  const [stage, setStage] = useState<SplashStage>('title');
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    // Stage 1 ("Iso life"): hold ~1.6s, then fade briefly into Stage 2
    const fadeTitleTimer = window.setTimeout(() => {
      setFadingOut(true);
    }, 1550);

    const switchToStudioTimer = window.setTimeout(() => {
      setStage('studio');
      setFadingOut(false);
    }, 1800);

    // Stage 2 ("Eight"): hold ~1.6s, then fade briefly into Stage 3
    const fadeStudioTimer = window.setTimeout(() => {
      setFadingOut(true);
    }, 3350);

    const finishTimer = window.setTimeout(() => {
      onComplete();
    }, 3600);

    return () => {
      window.clearTimeout(fadeTitleTimer);
      window.clearTimeout(switchToStudioTimer);
      window.clearTimeout(fadeStudioTimer);
      window.clearTimeout(finishTimer);
    };
  }, [onComplete]);

  if (stage === 'title') {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden pixel-dither-bg select-none"
        aria-label="Iso life title screen"
      >
        {/* Faint drifting pixel particles */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          {PARTICLES.map((p) => (
            <span
              key={p.id}
              className="pixel-particle absolute block"
              style={{
                left: `${p.leftPct}%`,
                top: `${p.topPct}%`,
                width: `${p.sizePx}px`,
                height: `${p.sizePx}px`,
                backgroundColor: p.color,
                animationDuration: `${p.durationSec}s`,
                animationDelay: `${p.delaySec}s`,
              }}
            />
          ))}
        </div>

        <div
          className={`relative px-6 text-center transition-opacity duration-200 ${
            fadingOut ? 'opacity-0' : 'opacity-100'
          }`}
        >
          <h1
            className="font-pixel-title text-3xl sm:text-5xl text-[#f2f6ee] tracking-wider"
            style={{
              textShadow: '4px 4px 0 #080b0e, 0 4px 0 #080b0e, 4px 0 0 #080b0e',
            }}
          >
            Iso life
          </h1>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-[#F4F1EA] select-none"
      aria-label="Eight studio splash"
    >
      {/* Subtle stepped pixel corner frame accents */}
      <div className="pointer-events-none absolute inset-5 sm:inset-8" aria-hidden="true">
        {/* Top-left corner */}
        <div className="absolute top-0 left-0 h-1 w-6 bg-[#141A1E]/25" />
        <div className="absolute top-0 left-0 h-6 w-1 bg-[#141A1E]/25" />
        <div className="absolute top-2 left-2 h-1 w-1 bg-[#141A1E]/20" />
        {/* Top-right corner */}
        <div className="absolute top-0 right-0 h-1 w-6 bg-[#141A1E]/25" />
        <div className="absolute top-0 right-0 h-6 w-1 bg-[#141A1E]/25" />
        <div className="absolute top-2 right-2 h-1 w-1 bg-[#141A1E]/20" />
        {/* Bottom-left corner */}
        <div className="absolute bottom-0 left-0 h-1 w-6 bg-[#141A1E]/25" />
        <div className="absolute bottom-0 left-0 h-6 w-1 bg-[#141A1E]/25" />
        <div className="absolute bottom-2 left-2 h-1 w-1 bg-[#141A1E]/20" />
        {/* Bottom-right corner */}
        <div className="absolute bottom-0 right-0 h-1 w-6 bg-[#141A1E]/25" />
        <div className="absolute bottom-0 right-0 h-6 w-1 bg-[#141A1E]/25" />
        <div className="absolute bottom-2 right-2 h-1 w-1 bg-[#141A1E]/20" />
      </div>

      <div
        className={`relative px-6 text-center transition-opacity duration-200 ${
          fadingOut ? 'opacity-0' : 'opacity-100'
        }`}
      >
        <p
          className="font-pixel-title text-2xl sm:text-4xl text-[#141A1E] tracking-widest"
          style={{
            textShadow: '3px 3px 0 #dbd4c4',
          }}
        >
          Eight
        </p>
      </div>
    </div>
  );
}
