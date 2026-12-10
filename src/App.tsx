/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { WorldHub } from './components/WorldHub';
import { WorldViewport } from './components/WorldViewport';
import { loadTerrainAssets, TerrainAssets } from './engine/assets';
import { WorldRecord } from './types/world';

export default function App() {
  const [assets, setAssets] = useState<TerrainAssets | null>(null);
  const [assetError, setAssetError] = useState<string | null>(null);
  const [activeWorld, setActiveWorld] = useState<WorldRecord | null>(null);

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
            'Failed to load required terrain tile images. Please check your connection and reload.'
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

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
      onOpenWorld={(world) => setActiveWorld(world)}
    />
  );
}
