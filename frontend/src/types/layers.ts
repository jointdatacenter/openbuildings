import type { BuildingMetadata } from './index';

export type BasemapProvider = 'esri-world' | 'google';

interface BaseLayer {
  id: string;
  name: string;
  visible: boolean;
  opacity: number;
}

export interface BasemapLayer extends BaseLayer {
  type: 'basemap';
  provider: BasemapProvider;
}

export interface OvertureLayer extends BaseLayer {
  type: 'overture-buildings';
  color: [number, number, number];
  metadata: BuildingMetadata | null;
  tileUrl: string | null;
}

export interface UserFileLayer extends BaseLayer {
  type: 'user-file';
  data: GeoJSON.FeatureCollection;
  fileName: string;
}

export type AppLayer = BasemapLayer | OvertureLayer | UserFileLayer;

export const BASEMAPS: Record<BasemapProvider, { label: string; tileUrl: string; isSatellite: boolean }> = {
  'esri-world': {
    label: 'ESRI',
    tileUrl: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    isSatellite: true,
  },
  'google': {
    label: 'Google Satellite',
    tileUrl: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    isSatellite: true,
  },
};
