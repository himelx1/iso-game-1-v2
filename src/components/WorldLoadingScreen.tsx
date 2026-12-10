interface WorldLoadingScreenProps {
  worldName: string;
  percent: number;
  message: string;
  error: string | null;
  onCancelError: () => void;
}

const PROGRESS_TICKS = [10, 20, 30, 40, 50, 60, 70, 80, 90];

export function WorldLoadingScreen({
  worldName,
  percent,
  message,
  error,
  onCancelError,
}: WorldLoadingScreenProps) {
  const clampedPercent = Math.max(0, Math.min(100, Math.round(percent)));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden pixel-dither-bg px-5 select-none"
      role="status"
      aria-live="polite"
      aria-label={`Loading ${worldName}`}
    >
      {/* Stepped pixel corner brackets matching the game UI */}
      <div className="pointer-events-none absolute inset-4 sm:inset-8" aria-hidden="true">
        <div className="absolute top-0 left-0 h-1 w-6 bg-[#6b9e63]/40" />
        <div className="absolute top-0 left-0 h-6 w-1 bg-[#6b9e63]/40" />
        <div className="absolute top-0 right-0 h-1 w-6 bg-[#6b9e63]/40" />
        <div className="absolute top-0 right-0 h-6 w-1 bg-[#6b9e63]/40" />
        <div className="absolute bottom-0 left-0 h-1 w-6 bg-[#6b9e63]/40" />
        <div className="absolute bottom-0 left-0 h-6 w-1 bg-[#6b9e63]/40" />
        <div className="absolute bottom-0 right-0 h-1 w-6 bg-[#6b9e63]/40" />
        <div className="absolute bottom-0 right-0 h-6 w-1 bg-[#6b9e63]/40" />
      </div>

      <div className="pixel-panel relative w-full max-w-[384px] p-5 sm:p-6 space-y-4">
        <div className="text-center space-y-1.5">
          <p className="font-pixel text-[11px] uppercase text-[#8bb682] tracking-wider">
            World Loading
          </p>
          <h2
            className="font-pixel-title text-base sm:text-lg text-[#f2f6ee] truncate"
            style={{
              textShadow: '3px 3px 0 #080b0e',
            }}
          >
            {worldName}
          </h2>
        </div>

        {error ? (
          <div className="space-y-3">
            <div
              role="alert"
              className="pixel-subpanel border-red-900 bg-red-950/90 px-3 py-2.5 font-pixel text-xs text-red-200"
            >
              {error}
            </div>
            <button
              type="button"
              onClick={onCancelError}
              className="pixel-btn w-full min-h-[44px] px-4 py-2 font-pixel text-xs uppercase cursor-pointer"
            >
              Back
            </button>
          </div>
        ) : (
          <div className="pixel-subpanel p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="font-pixel text-xs text-[#e5edf2] leading-snug">
                {message}
              </span>
              <span className="font-pixel text-xs font-bold text-[#94ea7f] tabular-nums shrink-0">
                {clampedPercent}%
              </span>
            </div>

            {/* Minecraft-style stepped pixel progress bar */}
            <div
              className="relative h-[24px] w-full bg-[#0a0f13] border-2 border-[#06090c] p-[3px]"
              style={{
                boxShadow:
                  'inset 2px 2px 0 rgba(0, 0, 0, 0.7), inset -2px -2px 0 rgba(255, 255, 255, 0.06)',
              }}
              aria-hidden="true"
            >
              <div
                className="h-full bg-[#5ec148]"
                style={{
                  width: `${clampedPercent}%`,
                  boxShadow:
                    clampedPercent > 0
                      ? 'inset 0 2px 0 #94ea7f, inset 0 -2px 0 #398329'
                      : undefined,
                }}
              />
              {/* Subtle vertical pixel segment notches */}
              {PROGRESS_TICKS.map((tick) => (
                <span
                  key={tick}
                  className="pointer-events-none absolute top-[3px] bottom-[3px] w-[2px] bg-[#0a0f13]/45"
                  style={{ left: `${tick}%` }}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
