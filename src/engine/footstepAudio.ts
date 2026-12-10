import { Biome } from '../types/world';
import {
  FootstepAudioAsset,
  getBiomeFootstepAsset,
  TerrainAssets,
} from './assets';

const WALK_STEP_INTERVAL_SEC = 0.42;
const CLIMB_STEP_INTERVAL_SEC = 0.48;
const PITCH_MIN = 0.94;
const PITCH_MAX = 1.06;
const VOLUME_MIN = 0.88;
const VOLUME_MAX = 1.0;
const MASTER_VOLUME = 0.85;
const OVERLAP_FADE_OUT_SEC = 0.03;

interface ActiveWebAudioVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window &
    typeof globalThis & { webkitAudioContext?: typeof AudioContext };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function randomInRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/**
 * Manages biome-aware walking footstep playback with mobile/browser audio unlock,
 * steady walk-synced cadence, subtle pitch/volume variation, and overlap fade-out
 * so 0.6s footstep clips never clip or muddy when stepping continuously.
 */
export class FootstepAudioPlayer {
  private assets: TerrainAssets;
  private ctx: AudioContext | null = null;
  private unlockedSilentPulse = false;
  private readonly decodedBuffers = new Map<string, AudioBuffer>();
  private readonly decodingPromises = new Map<string, Promise<AudioBuffer | null>>();
  private activeVoice: ActiveWebAudioVoice | null = null;
  private fallbackAudioMap = new Map<string, HTMLAudioElement>();
  private activeFallback: HTMLAudioElement | null = null;

  private wasWalking = false;
  private stepTimer = 0;
  private disposed = false;

  constructor(assets: TerrainAssets) {
    this.assets = assets;
  }

  updateAssets(assets: TerrainAssets): void {
    this.assets = assets;
    if (this.ctx) {
      this.preloadDecodedBuffers();
    }
  }

  /**
   * Unlocks Web Audio / HTML5 audio on user gesture (pointerdown, touchstart, keydown)
   * and triggers background decoding of loaded footstep WAV buffers.
   */
  unlock(): void {
    if (this.disposed) return;

    const AudioCtx = getAudioContextConstructor();
    if (AudioCtx) {
      if (!this.ctx) {
        try {
          this.ctx = new AudioCtx();
        } catch {
          this.ctx = null;
        }
      }

      const ctx = this.ctx;
      if (ctx) {
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        if (!this.unlockedSilentPulse) {
          this.unlockedSilentPulse = true;
          try {
            const silent = ctx.createBuffer(1, 1, 22050);
            const src = ctx.createBufferSource();
            src.buffer = silent;
            src.connect(ctx.destination);
            src.start(0);
          } catch {
            // Ignore silent unlock errors on restricted contexts
          }
        }
        this.preloadDecodedBuffers();
        return;
      }
    }

    // HTML5 Audio fallback unlock
    for (const asset of Object.values(this.assets.footsteps)) {
      this.getOrCreateFallbackAudio(asset.url);
    }
  }

  private preloadDecodedBuffers(): void {
    const seen = new Set<string>();
    for (const asset of Object.values(this.assets.footsteps)) {
      if (seen.has(asset.url)) continue;
      seen.add(asset.url);
      void this.ensureDecodedBuffer(asset);
    }
  }

  private async ensureDecodedBuffer(
    asset: FootstepAudioAsset
  ): Promise<AudioBuffer | null> {
    const existing = this.decodedBuffers.get(asset.url);
    if (existing) return existing;

    const inflight = this.decodingPromises.get(asset.url);
    if (inflight) return inflight;

    const ctx = this.ctx;
    if (!ctx) return null;

    const promise = (async (): Promise<AudioBuffer | null> => {
      try {
        let rawBytes = asset.data;
        if (!rawBytes) {
          const res = await fetch(asset.url);
          if (!res.ok) return null;
          rawBytes = await res.arrayBuffer();
          asset.data = rawBytes;
        }
        // Slice before decodeAudioData because Web Audio detaches the transferred ArrayBuffer
        const decoded = await ctx.decodeAudioData(rawBytes.slice(0));
        if (!this.disposed) {
          this.decodedBuffers.set(asset.url, decoded);
        }
        return decoded;
      } catch {
        return null;
      } finally {
        this.decodingPromises.delete(asset.url);
      }
    })();

    this.decodingPromises.set(asset.url, promise);
    return promise;
  }

  private getOrCreateFallbackAudio(url: string): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null;
    let audio = this.fallbackAudioMap.get(url);
    if (!audio) {
      audio = new Audio(url);
      audio.preload = 'auto';
      audio.crossOrigin = 'anonymous';
      this.fallbackAudioMap.set(url, audio);
    }
    return audio;
  }

  private fadeOutActiveVoice(ctx: AudioContext): void {
    const prev = this.activeVoice;
    if (!prev) return;
    this.activeVoice = null;

    try {
      const now = ctx.currentTime;
      const g = prev.gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + OVERLAP_FADE_OUT_SEC);
      prev.source.stop(now + OVERLAP_FADE_OUT_SEC + 0.005);
    } catch {
      // Ignore if source already finished
    }
  }

  private playBuffer(ctx: AudioContext, buffer: AudioBuffer): void {
    if (this.disposed || ctx.state !== 'running') return;

    this.fadeOutActiveVoice(ctx);

    const pitch = randomInRange(PITCH_MIN, PITCH_MAX);
    const volume = randomInRange(VOLUME_MIN, VOLUME_MAX) * MASTER_VOLUME;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pitch;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(volume, now);

    source.connect(gain);
    gain.connect(ctx.destination);

    const voice: ActiveWebAudioVoice = { source, gain };
    this.activeVoice = voice;
    source.onended = () => {
      if (this.activeVoice === voice) {
        this.activeVoice = null;
      }
      source.disconnect();
      gain.disconnect();
    };

    source.start(now);
  }

  private playFallback(url: string): void {
    const audio = this.getOrCreateFallbackAudio(url);
    if (!audio) return;

    if (this.activeFallback && this.activeFallback !== audio) {
      this.activeFallback.pause();
      this.activeFallback.currentTime = 0;
    }

    const pitch = randomInRange(PITCH_MIN, PITCH_MAX);
    const volume = randomInRange(VOLUME_MIN, VOLUME_MAX) * MASTER_VOLUME;

    audio.pause();
    audio.currentTime = 0;
    audio.volume = volume;
    audio.playbackRate = pitch;
    const pitchedAudio = audio as HTMLAudioElement & {
      preservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ('preservesPitch' in pitchedAudio) pitchedAudio.preservesPitch = false;
    if ('webkitPreservesPitch' in pitchedAudio) {
      pitchedAudio.webkitPreservesPitch = false;
    }

    this.activeFallback = audio;
    void audio.play().catch(() => {});
  }

  private triggerFootstep(biome: Biome): void {
    if (this.disposed) return;

    const asset = getBiomeFootstepAsset(this.assets, biome);
    const ctx = this.ctx;

    if (ctx) {
      const cached = this.decodedBuffers.get(asset.url);
      if (cached) {
        if (ctx.state === 'suspended') {
          void ctx
            .resume()
            .then(() => {
              if (!this.disposed && this.wasWalking) {
                this.playBuffer(ctx, cached);
              }
            })
            .catch(() => {});
        } else {
          this.playBuffer(ctx, cached);
        }
        return;
      }

      void this.ensureDecodedBuffer(asset).then((decoded) => {
        if (!decoded || this.disposed || !this.wasWalking) return;
        if (ctx.state === 'suspended') {
          void ctx
            .resume()
            .then(() => {
              if (!this.disposed && this.wasWalking) {
                this.playBuffer(ctx, decoded);
              }
            })
            .catch(() => {});
        } else {
          this.playBuffer(ctx, decoded);
        }
      });
      return;
    }

    this.playFallback(asset.url);
  }

  /**
   * Advances footstep timing in sync with character movement.
   * Fires only while isWalking is true; stops triggering immediately when idle.
   */
  update(
    dtSeconds: number,
    isWalking: boolean,
    biome: Biome,
    isClimbing = false
  ): void {
    if (this.disposed) return;

    if (!isWalking) {
      this.wasWalking = false;
      this.stepTimer = 0;
      return;
    }

    const interval = isClimbing
      ? CLIMB_STEP_INTERVAL_SEC
      : WALK_STEP_INTERVAL_SEC;

    if (!this.wasWalking) {
      this.wasWalking = true;
      this.stepTimer = 0;
      this.triggerFootstep(biome);
      return;
    }

    this.stepTimer += dtSeconds;
    if (this.stepTimer >= interval) {
      this.stepTimer %= interval;
      this.triggerFootstep(biome);
    }
  }

  stop(): void {
    this.wasWalking = false;
    this.stepTimer = 0;
    if (this.ctx) {
      this.fadeOutActiveVoice(this.ctx);
    }
    if (this.activeFallback) {
      this.activeFallback.pause();
      this.activeFallback.currentTime = 0;
      this.activeFallback = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.decodedBuffers.clear();
    this.decodingPromises.clear();
    this.fallbackAudioMap.clear();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
