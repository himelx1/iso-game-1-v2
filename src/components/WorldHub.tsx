import { useEffect, useRef, useState } from 'react';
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
  backgroundSeed: number;
  onOpenWorld: (world: WorldRecord) => void;
}

type HubTab = 'new' | 'my';

interface MenuAnchor {
  world: WorldRecord;
  top: number;
  right: number;
  openUpward: boolean;
}

function PixelDotsIcon() {
  return (
    <span className="inline-flex flex-col items-center justify-center gap-[3px]" aria-hidden="true">
      <span className="block h-[3px] w-[3px] bg-current" />
      <span className="block h-[3px] w-[3px] bg-current" />
      <span className="block h-[3px] w-[3px] bg-current" />
    </span>
  );
}

export function WorldHub({
  assets,
  assetError,
  backgroundSeed,
  onOpenWorld,
}: WorldHubProps) {
  const [activeTab, setActiveTab] = useState<HubTab>('new');
  const [worlds, setWorlds] = useState<WorldRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [storageError, setStorageError] = useState<string | null>(null);

  // New World controls
  const [worldName, setWorldName] = useState('');
  const [randomSeed, setRandomSeed] = useState(true);
  const [customSeedInput, setCustomSeedInput] = useState('');
  const [creating, setCreating] = useState(false);

  // My World menu & inline rename state
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);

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
          setStorageError(
            err instanceof Error ? err.message : 'Unable to load worlds.'
          );
          setLoadingList(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // Close floating 3-dot menu on outside tap, Escape, or scroll
  useEffect(() => {
    if (!menuAnchor) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (menuRef.current && target && menuRef.current.contains(target)) {
        return;
      }
      if (target?.closest('[data-world-menu-trigger]')) {
        return;
      }
      setMenuAnchor(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuAnchor(null);
      }
    };

    const handleScrollOrResize = () => {
      setMenuAnchor(null);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleScrollOrResize);
    const listEl = listContainerRef.current;
    listEl?.addEventListener('scroll', handleScrollOrResize);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleScrollOrResize);
      listEl?.removeEventListener('scroll', handleScrollOrResize);
    };
  }, [menuAnchor]);

  const handleSeedInputChange = (value: string) => {
    const cleaned = value.replace(/[^\d-]/g, '');
    setCustomSeedInput(cleaned);
  };

  const handleCreateWorld = async (e: React.FormEvent) => {
    e.preventDefault();
    setStorageError(null);

    const resolvedSeed =
      randomSeed || customSeedInput.trim() === '' || customSeedInput.trim() === '-'
        ? generateRandomSeed()
        : normalizeSeed(customSeedInput);
    const finalName = worldName.trim() || `World ${worlds.length + 1}`;

    setCreating(true);
    try {
      const record = await createWorld(finalName, resolvedSeed);
      setWorlds((prev) => [record, ...prev]);
      setWorldName('');
      onOpenWorld(record);
    } catch (err) {
      setStorageError(
        err instanceof Error ? err.message : 'Failed to create world.'
      );
    } finally {
      setCreating(false);
    }
  };

  const toggleRowMenu = (
    world: WorldRecord,
    buttonEl: HTMLButtonElement
  ) => {
    if (menuAnchor && menuAnchor.world.id === world.id) {
      setMenuAnchor(null);
      return;
    }
    const rect = buttonEl.getBoundingClientRect();
    const viewportH = window.innerHeight || 640;
    const openUpward = rect.bottom + 104 > viewportH;
    setMenuAnchor({
      world,
      top: openUpward ? rect.top - 4 : rect.bottom + 4,
      right: Math.max(8, window.innerWidth - rect.right),
      openUpward,
    });
  };

  const startRename = (world: WorldRecord) => {
    setMenuAnchor(null);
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
      setStorageError(
        err instanceof Error ? err.message : 'Failed to rename world.'
      );
    }
  };

  const handleDeleteWorld = async (id: string) => {
    setMenuAnchor(null);
    setStorageError(null);
    try {
      await deleteSavedWorld(id);
      setWorlds((prev) => prev.filter((w) => w.id !== id));
      if (renamingId === id) {
        setRenamingId(null);
      }
    } catch (err) {
      setStorageError(
        err instanceof Error ? err.message : 'Failed to delete world.'
      );
    }
  };

  return (
    <div className="relative min-h-dvh w-full overflow-hidden select-none flex flex-col items-center justify-between px-4 py-6 sm:py-10">
      {/* Stage 3 Full-Screen Live Random Panning Isometric World */}
      <WorldPreviewCanvas seed={backgroundSeed} assets={assets} />

      {/* Header: Clean Pixel Title */}
      <header className="relative z-10 w-full flex justify-center pt-2 sm:pt-4">
        <h1
          className="font-pixel-title text-2xl sm:text-4xl text-[#f4f7f1] text-center tracking-wider"
          style={{
            textShadow: '3px 3px 0 #090d10, -2px -2px 0 #090d10, 2px -2px 0 #090d10, -2px 2px 0 #090d10',
          }}
        >
          Iso life
        </h1>
      </header>

      {/* Floating Compact Pixel Controls Panel */}
      <main className="relative z-10 w-full max-w-[368px] sm:max-w-[400px] my-auto py-4">
        {(assetError || storageError) && (
          <div
            role="alert"
            className="pixel-panel mb-3 px-3 py-2.5 font-pixel text-xs text-red-200 border-red-900 bg-red-950/90"
          >
            {assetError || storageError}
          </div>
        )}

        <div className="pixel-panel p-3.5 sm:p-4 space-y-3.5">
          {/* 2-Option Sub-Page Switcher */}
          <div
            role="tablist"
            aria-label="World menu"
            className="grid grid-cols-2 gap-2"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'new'}
              onClick={() => {
                setMenuAnchor(null);
                setRenamingId(null);
                setActiveTab('new');
              }}
              className="pixel-tab min-h-[44px] px-2 py-2 font-pixel text-xs uppercase cursor-pointer whitespace-nowrap"
            >
              New World
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'my'}
              onClick={() => {
                setMenuAnchor(null);
                setActiveTab('my');
              }}
              className="pixel-tab min-h-[44px] px-2 py-2 font-pixel text-xs uppercase cursor-pointer whitespace-nowrap"
            >
              My World
            </button>
          </div>

          {/* Sub-View 1: New World */}
          {activeTab === 'new' && (
            <form onSubmit={handleCreateWorld} className="space-y-3.5">
              <div>
                <label htmlFor="world-name-input" className="sr-only">
                  World Name
                </label>
                <input
                  id="world-name-input"
                  type="text"
                  maxLength={48}
                  value={worldName}
                  onChange={(e) => setWorldName(e.target.value)}
                  placeholder="name your world"
                  className="pixel-input w-full min-h-[44px] px-3 py-2 font-pixel text-xs text-white placeholder:text-slate-400"
                />
              </div>

              {/* Random Seed Pixel Toggle */}
              <div className="pixel-subpanel px-3 py-2.5 flex items-center justify-between gap-3">
                <span
                  id="random-seed-label"
                  className="font-pixel text-xs text-slate-100 uppercase"
                >
                  Random Seed
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={randomSeed}
                  aria-labelledby="random-seed-label"
                  onClick={() => setRandomSeed((prev) => !prev)}
                  className={`relative inline-flex h-[28px] w-[52px] shrink-0 items-center border-2 border-[#090d10] p-[2px] cursor-pointer transition-colors duration-100 ${
                    randomSeed ? 'bg-[#4ea93b]' : 'bg-[#212b33]'
                  }`}
                  style={{
                    boxShadow:
                      'inset 2px 2px 0 rgba(0, 0, 0, 0.45), inset -2px -2px 0 rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <span
                    className={`block h-[20px] w-[20px] bg-[#edf2f6] border-2 border-[#090d10] transition-transform duration-100 ${
                      randomSeed ? 'translate-x-[24px]' : 'translate-x-0'
                    }`}
                    style={{
                      boxShadow:
                        'inset 2px 2px 0 #ffffff, inset -2px -2px 0 #9aa6b2',
                    }}
                  />
                </button>
              </div>

              {/* Custom Seed Input (shown cleanly when Random Seed is OFF) */}
              {!randomSeed && (
                <div>
                  <label htmlFor="custom-seed-input" className="sr-only">
                    Custom Seed
                  </label>
                  <input
                    id="custom-seed-input"
                    type="text"
                    inputMode="numeric"
                    value={customSeedInput}
                    onChange={(e) => handleSeedInputChange(e.target.value)}
                    placeholder="enter seed"
                    className="pixel-input w-full min-h-[44px] px-3 py-2 font-pixel text-xs text-white placeholder:text-slate-400"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={creating || !assets}
                className="pixel-btn-primary w-full min-h-[48px] px-4 py-2.5 font-pixel text-sm font-bold uppercase disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {creating ? 'Loading...' : 'Generate'}
              </button>
            </form>
          )}

          {/* Sub-View 2: My World */}
          {activeTab === 'my' && (
            <div
              ref={listContainerRef}
              className="pixel-subpanel max-h-[42dvh] sm:max-h-[290px] overflow-y-auto p-2 space-y-2"
            >
              {loadingList ? (
                <div className="py-8 text-center font-pixel text-xs text-slate-300">
                  Loading...
                </div>
              ) : worlds.length === 0 ? (
                <div className="py-8 text-center font-pixel text-xs text-slate-400">
                  No saved worlds
                </div>
              ) : (
                <ul className="space-y-2">
                  {worlds.map((world) => {
                    const isRenaming = renamingId === world.id;

                    return (
                      <li key={world.id}>
                        {isRenaming ? (
                          <div className="flex items-center gap-1.5">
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
                              className="pixel-input flex-1 min-w-0 min-h-[44px] px-2.5 py-2 font-pixel text-xs text-white"
                            />
                            <button
                              type="button"
                              onClick={() => submitRename(world.id)}
                              aria-label="Save world name"
                              className="pixel-btn-primary min-h-[44px] min-w-[44px] px-2.5 font-pixel text-xs font-bold cursor-pointer shrink-0"
                            >
                              OK
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingId(null)}
                              aria-label="Cancel rename"
                              className="pixel-btn min-h-[44px] min-w-[44px] px-2.5 font-pixel text-xs cursor-pointer shrink-0"
                            >
                              X
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-stretch gap-1.5">
                            <button
                              type="button"
                              disabled={!assets}
                              onClick={() => onOpenWorld(world)}
                              className="pixel-btn flex-1 min-w-0 min-h-[44px] px-3 py-2 text-left font-pixel text-xs text-slate-100 truncate disabled:opacity-50 cursor-pointer"
                            >
                              {world.name}
                            </button>
                            <button
                              type="button"
                              data-world-menu-trigger="true"
                              aria-label={`Options for ${world.name}`}
                              aria-expanded={menuAnchor?.world.id === world.id}
                              onClick={(e) =>
                                toggleRowMenu(world, e.currentTarget)
                              }
                              className="pixel-btn min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-slate-200 cursor-pointer shrink-0"
                            >
                              <PixelDotsIcon />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Bottom spacer for clean visual balance over panning world */}
      <div className="relative z-10 h-4 sm:h-8 pointer-events-none" aria-hidden="true" />

      {/* Compact Pixel Action Menu for Saved World 3-Dot Button */}
      {menuAnchor && (
        <div
          ref={menuRef}
          role="menu"
          className="pixel-menu fixed z-40 w-[132px] p-1 flex flex-col gap-1"
          style={{
            top: `${menuAnchor.top}px`,
            right: `${menuAnchor.right}px`,
            transform: menuAnchor.openUpward ? 'translateY(-100%)' : undefined,
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => startRename(menuAnchor.world)}
            className="pixel-btn w-full min-h-[40px] px-2.5 py-1.5 text-left font-pixel text-xs text-slate-100 cursor-pointer"
          >
            Rename
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => handleDeleteWorld(menuAnchor.world.id)}
            className="pixel-btn w-full min-h-[40px] px-2.5 py-1.5 text-left font-pixel text-xs text-red-300 hover:text-red-200 cursor-pointer"
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}
