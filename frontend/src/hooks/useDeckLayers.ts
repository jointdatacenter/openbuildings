import { useMemo } from 'react';
import { GeoJsonLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { PickingInfo } from '@deck.gl/core';
import type { AppLayer } from '../types/layers';

const UNHCR_POLYGON_LINE: [number, number, number] = [0, 114, 188];
const UNHCR_POLYGON_HIGHLIGHT: [number, number, number] = [102, 178, 224];
const UNHCR_MARKER_FILL: [number, number, number] = [69, 182, 212];
const UNHCR_MARKER_LINE: [number, number, number] = [233, 248, 255];

interface UseDeckLayersOptions {
  layers: AppLayer[];
  areaData: GeoJSON.FeatureCollection | null;
  selections?: Map<string, Set<number>>;
  activeFeature?: { layerId: string; featureIndex: number } | null;
  zoom: number;
  onHover?: (info: PickingInfo) => void;
  onClick?: (info: PickingInfo) => void;
}

function featureKey(layerId: string, featureIndex: number) {
  return `${layerId}:${featureIndex}`;
}

function isUNHCRLayer(layer: AppLayer) {
  return layer.type === 'user-file' && layer.name.startsWith('UNHCR –');
}

function cloneFeatureWithMeta(feature: GeoJSON.Feature, layerId: string, featureIndex: number): GeoJSON.Feature {
  return {
    ...feature,
    properties: {
      ...(feature.properties ?? {}),
      __layerId: layerId,
      __featureIndex: featureIndex,
      __featureKind: 'camp-boundary',
    },
  };
}

function getFeatureState(
  feature: GeoJSON.Feature,
  activeKey: string | null,
  selectedKeys: Set<string>
) {
  const key = featureKey(
    feature.properties?.__layerId as string,
    feature.properties?.__featureIndex as number
  );

  return {
    key,
    isActive: key === activeKey,
    isSelected: selectedKeys.has(key),
    isDimmed: activeKey !== null && key !== activeKey,
  };
}

function getCentroidCoordinate(feature: GeoJSON.Feature): [number, number] | null {
  const geometry = feature.geometry;
  if (!geometry) return null;

  if (geometry.type === 'Point') {
    return geometry.coordinates as [number, number];
  }

  const coords =
    geometry.type === 'Polygon'
      ? geometry.coordinates.flat()
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates.flat(2)
        : null;

  if (!coords || coords.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const [x, y] of coords) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
    return null;
  }

  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

function cloneCentroidFeature(feature: GeoJSON.Feature, layerId: string, featureIndex: number): GeoJSON.Feature | null {
  const coordinates = getCentroidCoordinate(feature);
  if (!coordinates) return null;

  return {
    type: 'Feature',
    geometry: {
      type: 'Point',
      coordinates,
    },
    properties: {
      ...(feature.properties ?? {}),
      __layerId: layerId,
      __featureIndex: featureIndex,
      __featureKind: 'camp-centroid',
    },
  };
}

export function useDeckLayers({ layers, areaData, selections, activeFeature, zoom, onHover, onClick }: UseDeckLayersOptions) {
  return useMemo(() => {
    const result = [];
    const activeKey = activeFeature ? featureKey(activeFeature.layerId, activeFeature.featureIndex) : null;
    const isBroadCampView = zoom < 11;

    // Area selection outline (always on top of data layers, below tooltips)
    if (areaData) {
      result.push(
        new GeoJsonLayer({
          id: 'area-selection',
          data: areaData,
          filled: false,
          stroked: true,
          getLineColor: [51, 136, 255, 200],
          getLineWidth: 2,
          lineWidthUnits: 'pixels' as const,
        })
      );
    }

    // User file layers (rendered in order, below buildings)
    for (const layer of layers) {
      if (layer.type === 'user-file' && layer.visible) {
        const sel = selections?.get(layer.id);
        const isUNHCR = isUNHCRLayer(layer);
        const allFeatures = layer.data.features.map((feature, i) => cloneFeatureWithMeta(feature, layer.id, i));
        const selectedFeatures = sel
          ? allFeatures.filter((_, i) => sel.has(i))
          : allFeatures;

        if (isUNHCR) {
          const selectedKeys = new Set(Array.from(sel ?? []).map(i => featureKey(layer.id, i)));
          const centroidFeatures = allFeatures
            .map((feature, i) => cloneCentroidFeature(feature, layer.id, i))
            .filter((feature): feature is GeoJSON.Feature => feature !== null);

          if (isBroadCampView) {
            result.push(
              new GeoJsonLayer({
                id: `${layer.id}-camp-broad-polygons`,
                data: { type: 'FeatureCollection', features: allFeatures },
                filled: false,
                stroked: true,
                getLineColor: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected, isDimmed } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return [...UNHCR_POLYGON_HIGHLIGHT, 168];
                  if (isSelected) return [...UNHCR_POLYGON_HIGHLIGHT, 132];
                  if (isDimmed) return [...UNHCR_POLYGON_LINE, 52];
                  return [...UNHCR_POLYGON_LINE, 78];
                },
                getLineWidth: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return 2.25;
                  if (isSelected) return 1.75;
                  return 1;
                },
                lineWidthUnits: 'pixels' as const,
                lineWidthMinPixels: 1,
                lineWidthMaxPixels: 3,
                pickable: false,
                updateTriggers: {
                  getLineColor: [activeKey, Array.from(sel ?? []).join(',')],
                  getLineWidth: [activeKey, Array.from(sel ?? []).join(',')],
                },
              })
            );

            result.push(
              new ScatterplotLayer({
                id: `${layer.id}-camp-broad-centroids`,
                data: centroidFeatures,
                filled: true,
                stroked: true,
                radiusUnits: 'pixels' as const,
                radiusScale: 1,
                getPosition: (feature: GeoJSON.Feature) =>
                  (feature.geometry as GeoJSON.Point).coordinates as [number, number],
                getRadius: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected, isDimmed } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return 18;
                  if (isSelected) return 14;
                  if (isDimmed) return 8;
                  return 10;
                },
                getFillColor: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected, isDimmed } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return [...UNHCR_MARKER_FILL, 245];
                  if (isSelected) return [...UNHCR_MARKER_FILL, 220];
                  if (isDimmed) return [...UNHCR_MARKER_FILL, 96];
                  return [...UNHCR_MARKER_FILL, 180];
                },
                getLineColor: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected, isDimmed } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return [...UNHCR_MARKER_LINE, 255];
                  if (isSelected) return [...UNHCR_MARKER_LINE, 235];
                  if (isDimmed) return [...UNHCR_MARKER_LINE, 120];
                  return [...UNHCR_MARKER_LINE, 190];
                },
                getLineWidth: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return 4;
                  if (isSelected) return 3;
                  return 2;
                },
                lineWidthUnits: 'pixels' as const,
                lineWidthMinPixels: 1,
                lineWidthMaxPixels: 5,
                pickable: true,
                autoHighlight: true,
                highlightColor: [186, 230, 253, 90],
                onHover,
                onClick,
                updateTriggers: {
                  getRadius: [activeKey, Array.from(sel ?? []).join(',')],
                  getFillColor: [activeKey, Array.from(sel ?? []).join(',')],
                  getLineColor: [activeKey, Array.from(sel ?? []).join(',')],
                  getLineWidth: [activeKey, Array.from(sel ?? []).join(',')],
                },
              })
            );
          } else {
            result.push(
              new GeoJsonLayer({
                id: `${layer.id}-camp-narrow-polygons`,
                data: { type: 'FeatureCollection', features: selectedFeatures },
                filled: false,
                stroked: true,
                getLineColor: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return [...UNHCR_POLYGON_HIGHLIGHT, 245];
                  if (isSelected) return [...UNHCR_POLYGON_HIGHLIGHT, 220];
                  return [...UNHCR_POLYGON_LINE, 180];
                },
                getLineWidth: (feature: GeoJSON.Feature) => {
                  const { isActive, isSelected } = getFeatureState(feature, activeKey, selectedKeys);
                  if (isActive) return 2.5;
                  if (isSelected) return 2;
                  return 1.25;
                },
                lineWidthUnits: 'pixels' as const,
                lineWidthMinPixels: 1,
                lineWidthMaxPixels: 4,
                pickable: true,
                autoHighlight: true,
                highlightColor: [186, 230, 253, 70],
                onHover,
                onClick,
                updateTriggers: {
                  getLineColor: [activeKey, Array.from(sel ?? []).join(',')],
                  getLineWidth: [activeKey, Array.from(sel ?? []).join(',')],
                },
              })
            );
          }
          continue;
        }

        result.push(
          new GeoJsonLayer({
            id: layer.id,
            data: { type: 'FeatureCollection', features: selectedFeatures },
            filled: false,
            stroked: true,
            getFillColor: [0, 0, 0, 0],
            getLineColor: [0, 200, 255, 220],
            getLineWidth: 1.5,
            lineWidthUnits: 'pixels' as const,
            pickable: true,
            onHover,
            onClick,
          })
        );
      }
    }

    // Overture buildings: rendered via MapLibre vector tiles (see MapView.tsx)

    return result;
  }, [layers, areaData, selections, activeFeature, zoom, onHover, onClick]);
}
