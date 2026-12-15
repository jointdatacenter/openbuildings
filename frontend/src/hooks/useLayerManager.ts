import { useState, useCallback } from 'react';
import type { AppLayer, BasemapProvider, OvertureLayer, UserFileLayer } from '../types/layers';
import type { BuildingMetadata } from '../types';

const INITIAL_LAYERS: AppLayer[] = [
  {
    id: 'basemap',
    type: 'basemap',
    name: 'Satellite',
    visible: true,
    opacity: 1,
    provider: 'esri-world',
  },
  {
    id: 'overture',
    type: 'overture-buildings',
    name: 'Overture Buildings',
    visible: true,
    opacity: 0.6,
    color: [255, 120, 0],
    metadata: null,
    tileUrl: null,
  },
];

// Helper to check if a layer is a UNHCR layer by name pattern
function isUNHCRLayer(layer: AppLayer): boolean {
  return layer.type === 'user-file' && layer.name.startsWith('UNHCR –');
}

export function useLayerManager() {
  const [layers, setLayers] = useState<AppLayer[]>(INITIAL_LAYERS);

  const updateLayer = useCallback(<T extends AppLayer>(id: string, patch: Partial<T>) => {
    setLayers(prev =>
      prev.map(l => (l.id === id ? { ...l, ...patch } : l))
    );
  }, []);

  const setBasemap = useCallback((provider: BasemapProvider) => {
    setLayers(prev =>
      prev.map(l =>
        l.type === 'basemap'
          ? { ...l, provider, name: provider === 'google' ? 'Google Satellite' : 'ESRI' }
          : l
      )
    );
  }, []);

  const setOvertureTiles = useCallback(
    (metadata: BuildingMetadata, tileUrl: string, source: string = 'overture') => {
      const name = source === 'obm' ? 'OBM Buildings' : 'Overture Buildings';
      setLayers(prev =>
        prev.map(l =>
          l.type === 'overture-buildings'
            ? ({ ...l, metadata, tileUrl, name } as OvertureLayer)
            : l
        )
      );
    },
    []
  );

  const setCampTiles = useCallback(
    (metadata: BuildingMetadata, pmtilesUrl: string, source: string = 'overture') => {
      const name = source === 'obm' ? 'OBM Buildings' : 'Overture Buildings';
      setLayers(prev =>
        prev.map(l =>
          l.type === 'overture-buildings'
            ? ({ ...l, metadata, tileUrl: pmtilesUrl, name } as OvertureLayer)
            : l
        )
      );
    },
    []
  );

  const addUserFileLayer = useCallback((file: File, data: GeoJSON.FeatureCollection) => {
    setLayers(prev => {
      const newLayer: UserFileLayer = {
        id: `user-${Date.now()}`,
        type: 'user-file',
        name: file.name.replace(/\.(geojson|json)$/i, ''),
        visible: true,
        opacity: 0.8,
        data,
        fileName: file.name,
      };
      return [...prev, newLayer];
    });
  }, []);

  const addNamedLayer = useCallback((name: string, data: GeoJSON.FeatureCollection) => {
    setLayers(prev => {
      // Check if the new layer is a UNHCR layer
      const isNewLayerUNHCR = name.startsWith('UNHCR –');

      // If adding a UNHCR layer, remove ALL existing UNHCR layers
      let filtered = prev;
      if (isNewLayerUNHCR) {
        filtered = prev.filter(l => !isUNHCRLayer(l));
      } else {
        // For non-UNHCR layers, replace existing layer with the same name (original behavior)
        const existing = prev.find(l => l.type === 'user-file' && l.name === name);
        if (existing) {
          return prev.map(l =>
            l.id === existing.id ? { ...l, data } as UserFileLayer : l
          );
        }
      }

      // Add the new layer
      const newLayer: UserFileLayer = {
        id: `user-${Date.now()}`,
        type: 'user-file',
        name,
        visible: true,
        opacity: 0.8,
        data,
        fileName: name,
      };
      return [...filtered, newLayer];
    });
  }, []);

  const removeLayer = useCallback((id: string) => {
    setLayers(prev => prev.filter(l => l.id !== id));
  }, []);

  const basemap = layers.find(l => l.type === 'basemap') as AppLayer & { provider: BasemapProvider } | undefined;
  const overtureLayer = layers.find(l => l.type === 'overture-buildings') as OvertureLayer | undefined;

  return {
    layers,
    updateLayer,
    setBasemap,
    setOvertureTiles,
    setCampTiles,
    addUserFileLayer,
    addNamedLayer,
    removeLayer,
    activeProvider: basemap?.provider ?? 'esri-world',
    overtureMetadata: overtureLayer?.metadata ?? null,
    overtureOpacity: overtureLayer?.opacity ?? 0.6,
    overtureVisible: overtureLayer?.visible ?? true,
    overtureTileUrl: overtureLayer?.tileUrl ?? null,
  };
}
