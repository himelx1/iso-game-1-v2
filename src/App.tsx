/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { OpeningSequence } from './components/OpeningSequence';
import { WorldHub } from './components/WorldHub';
import { WorldViewport } from './components/WorldViewport';
import { loadTerrainAssets, TerrainAssets } from './engine/assets';
import { generateRandomSeed } from './engine/seed';
import { WorldRecord } from './types/world';

export default function App() {
  const [assets, setAssets] = useState<TerrainAssets | null>(null);
  const [assetError, setAssetError] = useState<string | null>(null);
  const [activeWorld, setActiveWorld] = useState<WorldRecord | null>(null);
  const [introComplete, setIntroComplete] = useState(false);
  const [backgroundSeed] = useState<number>(() => generateRandomSeed());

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
          setAssetError(
            'Failed to load terrain assets.'
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

  const handleIntroComplete = useCallback(() => {
    setIntroComplete(true);
  }, []);

  if (!introComplete) {
    return <OpeningSequence onComplete={handleIntroComplete} />;
  }

  if (activeWorld && assets) {
    return (
      <WorldViewport
        world={activeWorld}
        assets={assets}
        onExit={() => setActiveWorld(null)}
      />
    );
  }

  return (
    <WorldHub
      assets={assets}
      assetError={assetError}
      backgroundSeed={backgroundSeed}
      onOpenWorld={(world) => setActiveWorld(world)}
    />
  );
}
