import { useMemo, useEffect, useRef, useState, useCallback, type RefObject } from 'react';
import { Map, useControl, AttributionControl, ScaleControl } from 'react-map-gl/maplibre';
import type { MapLayerMouseEvent, MapRef, ViewStateChangeEvent } from 'react-map-gl/maplibre';
import { MapboxOverlay } from '@deck.gl/mapbox';
import type { DeckProps, Layer } from '@deck.gl/core';
import type { MapGeoJSONFeature } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { BASEMAPS, type BasemapProvider } from '../types/layers';
import { SOURCE_COLOR_EXPR } from '../constants/sourcePalette';

interface MapViewProps {
  layers: Layer[];
  basemapProvider: BasemapProvider;
  waybackTileUrl?: string | null;
  viewState: { longitude: number; latitude: number; zoom: number; pitch: number; bearing: number };
  onViewStateChange: (vs: any) => void;
  mapRef?: RefObject<MapRef | null>;
  tileUrl?: string | null;
  buildingColor?: [number, number, number];
  buildingOpacity?: number;
  buildingVisible?: boolean;
  onBuildingHover?: (feature: MapGeoJSONFeature | null, x: number, y: number) => void;
  onTilesLoaded?: () => void;
}

function DeckGLOverlay(props: DeckProps) {
  const overlay = useControl<MapboxOverlay>(() => new MapboxOverlay(props));
  overlay.setProps(props);
  return null;
}

function buildMapStyle(provider: BasemapProvider, waybackTileUrl?: string | null) {
  const tileUrl = waybackTileUrl ?? BASEMAPS[provider].tileUrl;
  return {
    version: 8 as const,
    sources: {
      basemap: {
        type: 'raster' as const,
        tiles: [tileUrl],
        tileSize: 256,
      },
    },
    layers: [{ id: 'basemap', type: 'raster' as const, source: 'basemap' }],
  };
}

const SOURCE_ID = 'overture-tiles';
const FILL_LAYER_ID = 'overture-fill';
const LINE_LAYER_ID = 'overture-line';
const CONTEXT_MENU_WIDTH = 200;
const CONTEXT_MENU_HEIGHT = 288;

interface CoordinateContextMenu {
  coordinates: string;
  lat: number;
  lng: number;
  zoom: number;
  x: number;
  y: number;
}

const COPERNICUS_VISUALIZATION_URL = 'U2FsdGVkX19KMNe4Nktzw%2FnAEwk44peIhpp2n8na5J1Hstjw0gWaLSV94mAl%2FWaAibGJR2wOmGK%2B%2BHXE28GMrszv3yBZmAjKU1jimstaeer0eeWQ01k%2F1WlgO79KrqUP';

function clampZoom(zoom: number, min = 1, max = 22) {
  return Math.max(min, Math.min(max, zoom));
}

function roundedZoom(zoom: number, min?: number, max?: number) {
  return Math.round(clampZoom(zoom, min, max));
}

function buildObmUrl(lat: number, lng: number, zoom: number) {
  return `https://www.openbuildingmap.org/map.html#${clampZoom(zoom).toFixed(2)}/${lat.toFixed(5)}/${lng.toFixed(5)}`;
}

function buildOsmUrl(lat: number, lng: number, zoom: number) {
  return `https://www.openstreetmap.org/#map=${roundedZoom(zoom, 0, 19)}/${lat.toFixed(5)}/${lng.toFixed(5)}`;
}

function buildGoogleMapsUrl(lat: number, lng: number, zoom: number) {
  return `https://www.google.com/maps/@${lat.toFixed(5)},${lng.toFixed(5)},${roundedZoom(zoom)}z`;
}

function buildGoogleOpenBuildingsUrl(lat: number, lng: number, zoom: number) {
  const scriptPath = 'Examples:Datasets/GOOGLE/GOOGLE_Research_open-buildings_v3_polygons_FeatureView';
  return 'https://code.earthengine.google.com/'
    + `?scriptPath=${encodeURIComponent(scriptPath)}`
    + `#lat=${lat.toFixed(5)};lng=${lng.toFixed(5)};zoom=${roundedZoom(zoom)};`;
}

function buildBingMapsUrl(lat: number, lng: number, zoom: number) {
  return `https://www.bing.com/maps?cp=${lat.toFixed(5)}~${lng.toFixed(5)}&lvl=${roundedZoom(zoom)}&style=h`;
}

function buildCopernicusBrowserUrl(lat: number, lng: number, zoom: number) {
  return 'https://browser.dataspace.copernicus.eu/'
    + `?zoom=${roundedZoom(zoom)}`
    + `&lat=${lat.toFixed(5)}`
    + `&lng=${lng.toFixed(5)}`
    + '&themeId=DEFAULT-THEME'
    + `&visualizationUrl=${COPERNICUS_VISUALIZATION_URL}`
    + '&datasetId=S2_L2A_CDAS'
    + '&demSource3D=%22MAPZEN%22'
    + '&cloudCoverage=30'
    + '&dateMode=SINGLE';
}

async function copyTextToClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

export function MapView({
  layers,
  basemapProvider,
  waybackTileUrl,
  viewState,
  onViewStateChange,
  mapRef,
  tileUrl,
  buildingColor = [255, 120, 0],
  buildingOpacity = 0.6,
  buildingVisible = true,
  onBuildingHover,
  onTilesLoaded,
}: MapViewProps) {
  const mapStyle = useMemo(() => buildMapStyle(basemapProvider, waybackTileUrl), [basemapProvider, waybackTileUrl]);
  const internalRef = useRef<MapRef | null>(null);
  const ref = mapRef ?? internalRef;
  const [webglLost, setWebglLost] = useState(false);
  const [copiedCoordinates, setCopiedCoordinates] = useState<string | null>(null);
  const [coordinateMenu, setCoordinateMenu] = useState<CoordinateContextMenu | null>(null);
  const copiedTimeoutRef = useRef<number | null>(null);

  // Handle WebGL context loss — show recovery message
  useEffect(() => {
    const mapInstance = ref.current;
    if (!mapInstance) return;
    const canvas = mapInstance.getMap().getCanvas();
    const onLost = (e: Event) => {
      e.preventDefault();
      console.warn('WebGL context lost');
      setWebglLost(true);
    };
    const onRestored = () => {
      console.info('WebGL context restored');
      setWebglLost(false);
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
    };
  }, [ref]);

  const onHoverRef = useRef(onBuildingHover);
  const colorRef = useRef(buildingColor);
  const opacityRef = useRef(buildingOpacity);
  const visibleRef = useRef(buildingVisible);
  const onTilesLoadedRef = useRef(onTilesLoaded);
  onHoverRef.current = onBuildingHover;
  colorRef.current = buildingColor;
  opacityRef.current = buildingOpacity;
  visibleRef.current = buildingVisible;
  onTilesLoadedRef.current = onTilesLoaded;

  const showCopiedToast = useCallback((coordinates: string) => {
    setCopiedCoordinates(coordinates);
    if (copiedTimeoutRef.current !== null) {
      window.clearTimeout(copiedTimeoutRef.current);
    }
    copiedTimeoutRef.current = window.setTimeout(() => {
      setCopiedCoordinates(null);
      copiedTimeoutRef.current = null;
    }, 1800);
  }, []);

  const copyCoordinates = useCallback((coordinates: string) => {
    copyTextToClipboard(coordinates)
      .then(() => {
        showCopiedToast(coordinates);
      })
      .catch(error => {
        console.warn('Failed to copy coordinates:', error);
      });
  }, [showCopiedToast]);

  const handleContextMenu = useCallback((event: MapLayerMouseEvent) => {
    event.preventDefault();

    const lat = event.lngLat.lat;
    const lng = event.lngLat.lng;
    const coordinates = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    const x = Math.min(event.point.x, window.innerWidth - CONTEXT_MENU_WIDTH - 8);
    const y = Math.min(event.point.y, window.innerHeight - CONTEXT_MENU_HEIGHT - 8);

    setCoordinateMenu({
      coordinates,
      lat,
      lng,
      zoom: viewState.zoom,
      x: Math.max(8, x),
      y: Math.max(8, y),
    });
  }, [viewState.zoom]);

  const handleCopyCoordinates = useCallback(() => {
    if (!coordinateMenu) return;
    copyCoordinates(coordinateMenu.coordinates);
    setCoordinateMenu(null);
  }, [coordinateMenu, copyCoordinates]);

  const handleOpenInObm = useCallback(() => {
    if (!coordinateMenu) return;
    window.open(buildObmUrl(coordinateMenu.lat, coordinateMenu.lng, coordinateMenu.zoom), '_blank', 'noopener,noreferrer');
    setCoordinateMenu(null);
  }, [coordinateMenu]);

  const handleOpenInOsm = useCallback(() => {
    if (!coordinateMenu) return;
    window.open(buildOsmUrl(coordinateMenu.lat, coordinateMenu.lng, coordinateMenu.zoom), '_blank', 'noopener,noreferrer');
    setCoordinateMenu(null);
  }, [coordinateMenu]);

  const handleOpenInGoogleMaps = useCallback(() => {
    if (!coordinateMenu) return;
    window.open(buildGoogleMapsUrl(coordinateMenu.lat, coordinateMenu.lng, coordinateMenu.zoom), '_blank', 'noopener,noreferrer');
    setCoordinateMenu(null);
  }, [coordinateMenu]);

  const handleOpenInGoogleOpenBuildings = useCallback(() => {
    if (!coordinateMenu) return;
    window.open(buildGoogleOpenBuildingsUrl(coordinateMenu.lat, coordinateMenu.lng, coordinateMenu.zoom), '_blank', 'noopener,noreferrer');
    setCoordinateMenu(null);
  }, [coordinateMenu]);

  const handleOpenInBingMaps = useCallback(() => {
    if (!coordinateMenu) return;
    window.open(buildBingMapsUrl(coordinateMenu.lat, coordinateMenu.lng, coordinateMenu.zoom), '_blank', 'noopener,noreferrer');
    setCoordinateMenu(null);
  }, [coordinateMenu]);

  const handleOpenInCopernicusBrowser = useCallback(() => {
    if (!coordinateMenu) return;
    window.open(buildCopernicusBrowserUrl(coordinateMenu.lat, coordinateMenu.lng, coordinateMenu.zoom), '_blank', 'noopener,noreferrer');
    setCoordinateMenu(null);
  }, [coordinateMenu]);

  const handleMove = useCallback((evt: ViewStateChangeEvent) => {
    setCoordinateMenu(null);
    onViewStateChange(evt.viewState);
  }, [onViewStateChange]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCoordinateMenu(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (copiedTimeoutRef.current !== null) {
        window.clearTimeout(copiedTimeoutRef.current);
      }
    };
  }, []);

  // Add/remove vector tile source and layers — only when tileUrl changes
  useEffect(() => {
    const mapInstance = ref.current;
    if (!mapInstance || !tileUrl) return;
    const m = mapInstance.getMap();
    let adding = false;

    const addLayers = () => {
      if (adding) return;
      adding = true;
      try {
        if (m.getLayer(FILL_LAYER_ID)) m.removeLayer(FILL_LAYER_ID);
        if (m.getLayer(LINE_LAYER_ID)) m.removeLayer(LINE_LAYER_ID);
        if (m.getSource(SOURCE_ID)) m.removeSource(SOURCE_ID);
      } catch (e) { console.warn('Failed to remove existing building layers:', e); }

      const o = opacityRef.current;
      const v = visibleRef.current;

      try {
        const isPmtiles = tileUrl.startsWith('pmtiles://');
        const sourceSpec: any = isPmtiles
          ? { type: 'vector', url: tileUrl, minzoom: 10, maxzoom: 18 }
          : { type: 'vector', tiles: [tileUrl], minzoom: 10, maxzoom: 18 };
        m.addSource(SOURCE_ID, sourceSpec);

        m.addLayer({
          id: FILL_LAYER_ID,
          type: 'fill',
          source: SOURCE_ID,
          'source-layer': 'buildings',
          paint: {
            'fill-color': SOURCE_COLOR_EXPR,
            'fill-opacity': o * 0.4,
          },
          layout: { visibility: v ? 'visible' : 'none' },
        });

        m.addLayer({
          id: LINE_LAYER_ID,
          type: 'line',
          source: SOURCE_ID,
          'source-layer': 'buildings',
          paint: {
            'line-color': SOURCE_COLOR_EXPR,
            'line-opacity': o,
            'line-width': 1,
          },
          layout: { visibility: v ? 'visible' : 'none' },
        });
      } catch (err) {
        console.warn('Failed to add building tile layers:', err);
      }
      adding = false;
    };

    const handleMouseMove = (e: any) => {
      const features = m.queryRenderedFeatures(e.point, { layers: [FILL_LAYER_ID] });
      if (features.length > 0) {
        m.getCanvas().style.cursor = 'pointer';
        onHoverRef.current?.(features[0], e.point.x, e.point.y);
      } else {
        m.getCanvas().style.cursor = '';
        onHoverRef.current?.(null, 0, 0);
      }
    };

    const handleMouseLeave = () => {
      m.getCanvas().style.cursor = '';
      onHoverRef.current?.(null, 0, 0);
    };

    const onStyleData = () => {
      if (!m.getSource(SOURCE_ID)) {
        addLayers();
      }
    };

    const addLayersAndNotify = () => {
      addLayers();
      m.once('idle', () => onTilesLoadedRef.current?.());
    };

    if (m.isStyleLoaded()) {
      addLayersAndNotify();
    } else {
      m.once('load', addLayersAndNotify);
    }
    m.on('styledata', onStyleData);
    m.on('mousemove', FILL_LAYER_ID, handleMouseMove);
    m.on('mouseleave', FILL_LAYER_ID, handleMouseLeave);

    const onError = (e: { error?: Error; sourceId?: string; tileID?: { canonical: { z: number; x: number; y: number } } }) => {
      if (e.sourceId === SOURCE_ID) {
        const tile = e.tileID?.canonical;
        console.error(`Tile load error [${SOURCE_ID}]${tile ? ` z=${tile.z} x=${tile.x} y=${tile.y}` : ''}:`, e.error?.message ?? e);
      }
    };
    m.on('error', onError);

    return () => {
      try {
        m.off('load', addLayers);
        m.off('styledata', onStyleData);
        m.off('error', onError);
        m.off('mousemove', FILL_LAYER_ID, handleMouseMove);
        m.off('mouseleave', FILL_LAYER_ID, handleMouseLeave);
        if (m.getLayer(FILL_LAYER_ID)) m.removeLayer(FILL_LAYER_ID);
        if (m.getLayer(LINE_LAYER_ID)) m.removeLayer(LINE_LAYER_ID);
        if (m.getSource(SOURCE_ID)) m.removeSource(SOURCE_ID);
      } catch (e) { console.warn('Failed to clean up building layers:', e); }
    };
  }, [ref, tileUrl]); // stable deps only — no color/opacity/visible

  // Update paint/layout properties reactively without tearing down layers
  useEffect(() => {
    const mapInstance = ref.current;
    if (!mapInstance || !tileUrl) return;
    const m = mapInstance.getMap();
    try {
      if (m.getLayer(FILL_LAYER_ID)) {
        m.setPaintProperty(FILL_LAYER_ID, 'fill-color', SOURCE_COLOR_EXPR);
        m.setPaintProperty(FILL_LAYER_ID, 'fill-opacity', buildingOpacity * 0.4);
        m.setLayoutProperty(FILL_LAYER_ID, 'visibility', buildingVisible ? 'visible' : 'none');
      }
      if (m.getLayer(LINE_LAYER_ID)) {
        m.setPaintProperty(LINE_LAYER_ID, 'line-color', SOURCE_COLOR_EXPR);
        m.setPaintProperty(LINE_LAYER_ID, 'line-opacity', buildingOpacity);
        m.setLayoutProperty(LINE_LAYER_ID, 'visibility', buildingVisible ? 'visible' : 'none');
      }
    } catch (e) { console.warn('Failed to update building layer properties:', e); }
  }, [ref, tileUrl, buildingColor, buildingOpacity, buildingVisible]);

  return (
    <>
      <Map
        ref={ref}
        {...viewState}
        onMove={handleMove}
        onClick={() => setCoordinateMenu(null)}
        onContextMenu={handleContextMenu}
        mapStyle={mapStyle}
        style={{ width: '100%', height: '100%' }}
        attributionControl={false}
        dragRotate={false}
        pitchWithRotate={false}
        touchPitch={false}
      >
        <AttributionControl position="bottom-left" compact />
        <ScaleControl position="bottom-left" unit="metric" />
        <DeckGLOverlay layers={layers} />
      </Map>
      {webglLost && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70 z-50">
          <div className="bg-gray-900 text-white px-6 py-4 rounded-lg text-center max-w-sm">
            <p className="font-semibold mb-2">Map rendering lost</p>
            <p className="text-sm text-gray-300 mb-3">The GPU context was lost due to memory pressure. Reload the page to recover.</p>
            <button
              onClick={() => window.location.reload()}
              className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded text-sm"
            >
              Reload page
            </button>
          </div>
        </div>
      )}
      {copiedCoordinates && (
        <div className="absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded bg-black/75 px-3 py-2 text-xs font-medium text-white shadow-lg backdrop-blur-sm">
          Copied {copiedCoordinates}
        </div>
      )}
      {coordinateMenu && (
        <div
          className="absolute z-30 w-[200px] overflow-hidden rounded-md border border-gray-200 bg-white/95 py-1 text-sm text-gray-800 shadow-xl backdrop-blur-sm"
          style={{ left: coordinateMenu.x, top: coordinateMenu.y }}
          role="menu"
          aria-label="Coordinate actions"
        >
          <button
            type="button"
            className="block w-full px-3 py-2 text-left hover:bg-gray-100"
            onClick={handleCopyCoordinates}
            role="menuitem"
          >
            Copy lat, long
          </button>
          <button
            type="button"
            className="block w-full px-3 py-2 text-left hover:bg-gray-100"
            onClick={handleOpenInObm}
            role="menuitem"
          >
            Open in OBM
          </button>
          <button
            type="button"
            className="block w-full px-3 py-2 text-left hover:bg-gray-100"
            onClick={handleOpenInOsm}
            role="menuitem"
          >
            Open in OpenStreetMap
          </button>
          <button
            type="button"
            className="block w-full px-3 py-2 text-left hover:bg-gray-100"
            onClick={handleOpenInGoogleMaps}
            role="menuitem"
          >
            Open in Google Maps
          </button>
          <button
            type="button"
            className="block w-full px-3 py-2 text-left hover:bg-gray-100"
            onClick={handleOpenInGoogleOpenBuildings}
            role="menuitem"
          >
            Open in Google Open Buildings
          </button>
          <button
            type="button"
            className="block w-full px-3 py-2 text-left hover:bg-gray-100"
            onClick={handleOpenInBingMaps}
            role="menuitem"
          >
            Open in Bing Maps
          </button>
          <button
            type="button"
            className="block w-full px-3 py-2 text-left hover:bg-gray-100"
            onClick={handleOpenInCopernicusBrowser}
            role="menuitem"
          >
            Open in Copernicus Browser
          </button>
        </div>
      )}
    </>
  );
}
