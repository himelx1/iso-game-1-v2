import { useEffect, useState } from 'react';
import { Pencil, Play, Plus, Shuffle, Trash2, Check, X } from 'lucide-react';
import { TerrainAssets } from '../engine/assets';
import { generateRandomSeed, normalizeSeed } from '../engine/seed';
import {
  createWorld,
  deleteSavedWorld,
  listSavedWorlds,
  renameSavedWorld,
} from '../storage/worldStore';
import { WorldRecord } from '../types/world';
import { WorldPreviewCanvas } from './WorldPreviewCanvas';

interface WorldHubProps {
  assets: TerrainAssets | null;
  assetError: string | null;
  onOpenWorld: (world: WorldRecord) => void;
}

function formatDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

export function WorldHub({ assets, assetError, onOpenWorld }: WorldHubProps) {
  const [worlds, setWorlds] = useState<WorldRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);

  // World creation state
  const [worldName, setWorldName] = useState('');
  const [seedInput, setSeedInput] = useState(() => String(generateRandomSeed()));
  const [creating, setCreating] = useState(false);

  // Inline rename & delete state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const previewSeed = normalizeSeed(seedInput || '0');

  useEffect(() => {
    let active = true;
    listSavedWorlds()
      .then((list) => {
        if (active) {
          setWorlds(list);
          setLoadingList(false);
        }
      })
      .catch((err) => {
        if (active) {
          setStorageError(err instanceof Error ? err.message : 'Unable to read saved worlds.');
          setLoadingList(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleRandomSeed = () => {
    setSeedInput(String(generateRandomSeed()));
  };

  const handleSeedInputChange = (value: string) => {
    // Allow digits and optional leading minus during typing
    const cleaned = value.replace(/[^\d-]/g, '');
    setSeedInput(cleaned);
  };

  const handleCreateWorld = async (e: React.FormEvent) => {
    e.preventDefault();
    setStorageError(null);

    const finalName = worldName.trim() || `World ${previewSeed}`;
    setCreating(true);
    try {
      const record = await createWorld(finalName, previewSeed);
      setWorlds((prev) => [record, ...prev]);
      setWorldName('');
      onOpenWorld(record);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'Failed to save new world.');
    } finally {
      setCreating(false);
    }
  };

  const startRename = (world: WorldRecord) => {
    setConfirmDeleteId(null);
    setRenamingId(world.id);
    setRenameDraft(world.name);
  };

  const submitRename = async (id: string) => {
    setStorageError(null);
    try {
      const updated = await renameSavedWorld(id, renameDraft);
      setWorlds((prev) => prev.map((w) => (w.id === id ? updated : w)));
      setRenamingId(null);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'Failed to rename world.');
    }
  };

  const confirmDelete = async (id: string) => {
    setStorageError(null);
    try {
      await deleteSavedWorld(id);
      setWorlds((prev) => prev.filter((w) => w.id !== id));
      setConfirmDeleteId(null);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'Failed to delete world.');
    }
  };

  return (
    <div className="min-h-dvh bg-[#111921] text-slate-100 px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-col gap-1 border-b border-slate-800 pb-4 sm:flex-row sm:items-baseline sm:justify-between">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            IsoTerra
          </h1>
          <p className="text-sm text-slate-400">
            Infinite procedural isometric pixel-art worlds
          </p>
        </header>

        {(assetError || storageError) && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/40 bg-red-950/50 px-4 py-3 text-sm text-red-200"
          >
            {assetError || storageError}
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Left Column: Animated Procedural Preview + World Creator */}
          <section
            aria-label="Create World"
            className="lg:col-span-6 rounded-2xl border border-slate-800 bg-[#16202a] p-4 sm:p-6 space-y-5"
          >
            <div className="space-y-1">
              <h2 className="font-display text-lg font-semibold text-white">
                Create New World
              </h2>
              <p className="text-sm text-slate-400">
                Choose a numeric seed to preview and generate a persistent world.
              </p>
            </div>

            <WorldPreviewCanvas seed={previewSeed} assets={assets} />

            <form onSubmit={handleCreateWorld} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="world-name-input"
                  className="block text-sm font-medium text-slate-200"
                >
                  World Name
                </label>
                <input
                  id="world-name-input"
                  type="text"
                  maxLength={48}
                  value={worldName}
                  onChange={(e) => setWorldName(e.target.value)}
                  placeholder="Northern Reach"
                  className="w-full min-h-[44px] rounded-xl border border-slate-700 bg-[#0f161d] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-[#65c74f] focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="world-seed-input"
                  className="block text-sm font-medium text-slate-200"
                >
                  Numeric Seed
                </label>
                <div className="flex items-stretch gap-2">
                  <input
                    id="world-seed-input"
                    type="text"
                    inputMode="numeric"
                    value={seedInput}
                    onChange={(e) => handleSeedInputChange(e.target.value)}
                    placeholder="48291012"
                    className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-700 bg-[#0f161d] px-3.5 py-2.5 font-mono text-sm text-white placeholder:text-slate-500 focus:border-[#65c74f] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleRandomSeed}
                    className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#1d2a36] px-4 py-2 text-sm font-medium text-slate-100 hover:bg-[#253544] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Shuffle className="h-4 w-4" aria-hidden="true" />
                    <span>Random</span>
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={creating || !assets}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#65c74f] px-5 py-3 text-sm font-semibold text-[#0b190d] hover:bg-[#73d45d] disabled:opacity-50 active:scale-[0.99] transition-all whitespace-nowrap cursor-pointer"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{creating ? 'Generating...' : 'Generate World'}</span>
              </button>
            </form>
          </section>

          {/* Right Column: Saved Worlds */}
          <section
            aria-label="Saved Worlds"
            className="lg:col-span-6 rounded-2xl border border-slate-800 bg-[#16202a] p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-baseline justify-between">
              <h2 className="font-display text-lg font-semibold text-white">
                Saved Worlds
              </h2>
              <span className="font-mono text-xs text-slate-400">
                {worlds.length} {worlds.length === 1 ? 'world' : 'worlds'}
              </span>
            </div>

            {loadingList ? (
              <div className="py-10 text-center text-sm text-slate-400">
                Loading saved worlds...
              </div>
            ) : worlds.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700/80 bg-[#111921]/60 px-4 py-10 text-center space-y-1">
                <p className="text-sm font-medium text-slate-200">No saved worlds yet</p>
                <p className="text-xs text-slate-400">
                  Enter a seed and tap Generate World to start exploring.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-800/90">
                {worlds.map((world) => {
                  const isRenaming = renamingId === world.id;
                  const isConfirmingDelete = confirmDeleteId === world.id;

                  return (
                    <li key={world.id} className="py-3.5 first:pt-1 last:pb-1 space-y-2.5">
                      {isRenaming ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            maxLength={48}
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            aria-label="Rename world"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') submitRename(world.id);
                              if (e.key === 'Escape') setRenamingId(null);
                            }}
                            className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-600 bg-[#0f161d] px-3 py-2 text-sm text-white focus:border-[#65c74f] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => submitRename(world.id)}
                            aria-label="Save name"
                            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl bg-[#65c74f] text-[#0b190d] hover:bg-[#73d45d] cursor-pointer"
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            aria-label="Cancel rename"
                            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-700 bg-[#1d2a36] text-slate-300 hover:text-white cursor-pointer"
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0 space-y-1">
                            <h3 className="font-medium text-base text-white truncate">
                              {world.name}
                            </h3>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400 font-mono">
                              <span>Seed {world.seed}</span>
                              <span aria-hidden="true">·</span>
                              <span>
                                Pos {Math.round(world.playerX)}, {Math.round(world.playerY)} (Z {world.playerZ})
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-sans">{formatDate(world.lastPlayedAt)}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {isConfirmingDelete ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => confirmDelete(world.id)}
                                  className="min-h-[44px] inline-flex items-center justify-center rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-500 whitespace-nowrap cursor-pointer"
                                >
                                  Confirm Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="min-h-[44px] inline-flex items-center justify-center rounded-xl border border-slate-700 bg-[#1d2a36] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-[#253544] whitespace-nowrap cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onOpenWorld(world)}
                                  disabled={!assets}
                                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#223342] border border-slate-700 px-4 py-2 text-xs font-semibold text-white hover:bg-[#2b4052] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                                >
                                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Load</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => startRename(world)}
                                  aria-label={`Rename ${world.name}`}
                                  title="Rename world"
                                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-700/80 bg-[#1a2632] text-slate-300 hover:text-white hover:bg-[#223242] cursor-pointer"
                                >
                                  <Pencil className="h-4 w-4" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRenamingId(null);
                                    setConfirmDeleteId(world.id);
                                  }}
                                  aria-label={`Delete ${world.name}`}
                                  title="Delete world"
                                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-700/80 bg-[#1a2632] text-slate-300 hover:text-red-300 hover:border-red-500/40 hover:bg-red-950/30 cursor-pointer"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
