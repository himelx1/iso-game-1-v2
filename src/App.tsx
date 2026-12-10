/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { OpeningSequence } from './components/OpeningSequence';
import { WorldHub } from './components/WorldHub';
import { WorldLoadingScreen } from './components/WorldLoadingScreen';
import { WorldViewport } from './components/WorldViewport';
import { loadTerrainAssets, TerrainAssets } from './engine/assets';
import { generateRandomSeed } from './engine/seed';
import {
  PreparedWorldSession,
  prepareWorldSessionAsync,
  WorldLoadProgress,
  WorldLoadRequest,
} from './engine/worldLoader';
import { WorldRecord } from './types/world';

export default function App() {
  const [assets, setAssets] = useState<TerrainAssets | null>(null);
  const [assetError, setAssetError] = useState<string | null>(null);
  const [introComplete, setIntroComplete] = useState(false);
  const [backgroundSeed] = useState<number>(() => generateRandomSeed());

  // Async loading & prepared gameplay session state
  const [loadRequest, setLoadRequest] = useState<WorldLoadRequest | null>(null);
  const [loadProgress, setLoadProgress] = useState<WorldLoadProgress>({
    percent: 0,
    message: 'Loading assets...',
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preparedSession, setPreparedSession] =
    useState<PreparedWorldSession | null>(null);
  const [showLoadingOverlay, setShowLoadingOverlay] = useState(false);
  const loadRunIdRef = useRef(0);

  useEffect(() => {
    let active = true;
    loadTerrainAssets()
      .then((loaded) => {
        if (active) {
          setAssets(loaded);
        }
      })
      .catch(() => {
        if (active) {
          setAssetError('Failed to load terrain assets.');
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!loadRequest) return;

    const runId = ++loadRunIdRef.current;
    let cancelled = false;
    const isCancelled = () => cancelled || loadRunIdRef.current !== runId;

    setShowLoadingOverlay(true);
    setPreparedSession(null);
    setLoadError(null);
    setLoadProgress({
      percent: 0,
      message: 'Loading assets...',
    });

    prepareWorldSessionAsync(
      loadRequest,
      (progress) => {
        if (!isCancelled()) {
          setLoadProgress(progress);
        }
      },
      isCancelled
    )
      .then((session) => {
        if (isCancelled() || !session) return;
        setAssets(session.assets);
        setPreparedSession(session);
      })
      .catch((err) => {
        if (isCancelled()) return;
        setLoadError(
          err instanceof Error ? err.message : 'Failed to prepare world.'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [loadRequest]);

  const handleFirstFrameRendered = useCallback(() => {
    const runId = loadRunIdRef.current;
    setLoadProgress({
      percent: 100,
      message: 'Preparing world...',
    });
    requestAnimationFrame(() => {
      if (loadRunIdRef.current !== runId) return;
      setShowLoadingOverlay(false);
    });
  }, []);

  const handleIntroComplete = useCallback(() => {
    setIntroComplete(true);
  }, []);

  const handleCreateWorldRequest = useCallback((name: string, seed: number) => {
    setLoadRequest({ mode: 'create', name, seed });
  }, []);

  const handleOpenWorld = useCallback((world: WorldRecord) => {
    setLoadRequest({ mode: 'open', world });
  }, []);

  const handleExitWorld = useCallback(() => {
    loadRunIdRef.current++;
    setShowLoadingOverlay(false);
    setPreparedSession(null);
    setLoadRequest(null);
    setLoadError(null);
  }, []);

  if (!introComplete) {
    return <OpeningSequence onComplete={handleIntroComplete} />;
  }

  const loadingWorldName = loadRequest
    ? loadRequest.mode === 'create'
      ? loadRequest.name
      : loadRequest.world.name
    : '';

  return (
    <>
      {preparedSession ? (
        <WorldViewport
          world={preparedSession.world}
          assets={preparedSession.assets}
          preloadedManager={preparedSession.manager}
          preloadedSprites={preparedSession.sprites}
          onFirstFrameRendered={handleFirstFrameRendered}
          onExit={handleExitWorld}
        />
      ) : !loadRequest ? (
        <WorldHub
          assets={assets}
          assetError={assetError}
          backgroundSeed={backgroundSeed}
          onCreateWorldRequest={handleCreateWorldRequest}
          onOpenWorld={handleOpenWorld}
        />
      ) : null}

      {showLoadingOverlay && loadRequest && (
        <WorldLoadingScreen
          worldName={loadingWorldName}
          percent={loadProgress.percent}
          message={loadProgress.message}
          error={loadError}
          onCancelError={handleExitWorld}
        />
      )}
    </>
  );
}
