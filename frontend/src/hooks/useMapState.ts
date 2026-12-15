import { useState } from 'react';
import type { MapViewState } from '../types';

const DEFAULT_VIEW: MapViewState = {
  longitude: 0,
  latitude: 20,
  zoom: 2,
  pitch: 0,
  bearing: 0,
};

export function useMapState(initial?: Partial<MapViewState>) {
  const [viewState, setViewState] = useState<MapViewState>({
    ...DEFAULT_VIEW,
    ...initial,
  });

  return { viewState, setViewState };
}
