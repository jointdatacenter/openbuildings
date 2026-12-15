import { useState, useCallback, useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import { Protocol } from 'pmtiles';
import { MapView } from './components/MapView';
import { DataSummary } from './components/DataSummary';
import { FetchProgress } from './components/FetchProgress';
import { ImageryDateBadge } from './components/ImageryDateBadge';
import { WaybackSlider } from './components/WaybackSlider';
import { LayerPanel } from './components/LayerPanel';
import { AboutModal } from './components/AboutModal';
import { useMapState } from './hooks/useMapState';
import { useLayerManager } from './hooks/useLayerManager';
import { useDeckLayers } from './hooks/useDeckLayers';
import { useWaybackReleases } from './hooks/useWaybackReleases';
import type { PickingInfo } from '@deck.gl/core';
import type { MapRef } from 'react-map-gl/maplibre';
import type { MapGeoJSONFeature } from 'maplibre-gl';
import { OCCUPANCY_LABELS } from './constants/occupancyCodes';

// Register PMTiles protocol for maplibre-gl
const pmtilesProtocol = new Protocol({ metadata: true });
maplibregl.addProtocol('pmtiles', pmtilesProtocol.tile);

interface CampManifestEntry {
  id: string;
  name: string;
  country: string;
  bbox: [number, number, number, number];
  version_hash: string;
  sources: Record<string, { stats_url: string; pmtiles_url: string }>;
}

interface CampManifest {
  version: string;
  overture_release: string;
  obm_release: string;
  camps: CampManifestEntry[];
}

const BUILDING_COLOR: [number, number, number] = [255, 120, 0];

const FETCH_STEPS = [
  { text: 'Resolving geometry & computing spatial bounds...', delay: 0 },
  { text: 'Querying building statistics...', delay: 200 },
  { text: 'Loading vector tiles...', delay: 1000 },
];

function buildCombinedGeometry(features: GeoJSON.Feature[]): GeoJSON.Geometry {
  if (features.length === 1) return features[0].geometry;
  const polygons: GeoJSON.Position[][][] = [];
  for (const f of features) {
    if (f.geometry.type === 'Polygon') {
      polygons.push((f.geometry as GeoJSON.Polygon).coordinates);
    } else if (f.geometry.type === 'MultiPolygon') {
      polygons.push(...(f.geometry as GeoJSON.MultiPolygon).coordinates);
    }
  }
  if (polygons.length === 0) return features[0].geometry;
  if (polygons.length === 1) return { type: 'Polygon', coordinates: polygons[0] };
  return { type: 'MultiPolygon', coordinates: polygons };
}

function geojsonBbox(fc: GeoJSON.FeatureCollection): [number, number, number, number] | null {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  const visit = (coords: any) => {
    if (typeof coords[0] === 'number') {
      minx = Math.min(minx, coords[0]); maxx = Math.max(maxx, coords[0]);
      miny = Math.min(miny, coords[1]); maxy = Math.max(maxy, coords[1]);
    } else { coords.forEach(visit); }
  };
  fc.features.forEach(f => f.geometry && visit((f.geometry as any).coordinates));
  return isFinite(minx) ? [minx, miny, maxx, maxy] : null;
}

function featureBbox(feature: GeoJSON.Feature): [number, number, number, number] | null {
  if (!feature.geometry) return null;
  return geojsonBbox({ type: 'FeatureCollection', features: [feature] });
}

function fitBoundsWithContext(
  mapRef: React.RefObject<MapRef | null>,
  bbox: [number, number, number, number],
  options: { duration?: number; instant?: boolean } = {}
) {
  mapRef.current?.fitBounds(
    [[bbox[0], bbox[1]], [bbox[2], bbox[3]]],
    {
      padding: { top: 140, right: 180, bottom: 140, left: 360 },
      duration: options.instant ? 0 : options.duration ?? 800,
      maxZoom: 14,
    }
  );
}

function App() {
  const { viewState, setViewState } = useMapState();
  const mapRef = useRef<MapRef>(null);
  const layerManager = useLayerManager();
  const { releases: waybackReleases } = useWaybackReleases();
  const [waybackIndex, setWaybackIndex] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<PickingInfo | null>(null);
  const [tileHover, setTileHover] = useState<{ feature: MapGeoJSONFeature; x: number; y: number } | null>(null);
  const [areaData, setAreaData] = useState<GeoJSON.FeatureCollection | null>(null);
  const [, setDataReady] = useState(false);
  const [completedSteps, setCompletedSteps] = useState<string[]>([]);
  const [activeStep, setActiveStep] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [currentSource, setCurrentSource] = useState<string>('overture');
  const stepTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [campManifest, setCampManifest] = useState<CampManifest | null>(null);
  const [cdnBaseUrl, setCdnBaseUrl] = useState<string>('');
  const [selections, setSelections] = useState<Map<string, Set<number>>>(new Map());
  const [isExporting, setIsExporting] = useState(false);
  const [activeFeature, setActiveFeature] = useState<{ layerId: string; featureIndex: number } | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);

  // Expose viewState for Playwright tests
  useEffect(() => {
    (window as any).__viewState = viewState;
  }, [viewState]);

  // Fly to fit the selected area whenever it changes
  useEffect(() => {
    if (!areaData?.features.length) return;
    const bbox = geojsonBbox(areaData);
    if (!bbox) return;
    fitBoundsWithContext(mapRef, bbox);
  }, [areaData]);

  useEffect(() => {
    const check = async () => {
      try {
        const res = await fetch('/api/health');
        const data = await res.json();
        if (data.data_ready) {
          setDataReady(true);
          return;
        }
        console.warn('Data index not found. Run: uv run python -m backend.scripts.build_index');
      } catch (e) { console.warn('Health check failed (will retry in 5s):', e); }
      setTimeout(check, 5000);
    };
    check();
  }, []);

  // Fetch CDN config and camp manifest
  useEffect(() => {
    (async () => {
      try {
        const configRes = await fetch('/api/config', { cache: 'no-store' });
        if (!configRes.ok) throw new Error(`config ${configRes.status}`);
        const config = await configRes.json();
        const baseUrl = config.cdn_base_url;
        if (!baseUrl) return;
        setCdnBaseUrl(baseUrl);

        const manifestRes = await fetch(`${baseUrl}/camps/manifest.json`);
        if (manifestRes.ok) {
          const manifest: CampManifest = await manifestRes.json();
          setCampManifest(manifest);
          console.info(`Camp manifest loaded: ${manifest.camps.length} camps, version ${manifest.version}`);
        }
      } catch (e) {
        console.warn('Camp manifest not available (will use live queries):', e);
      }
    })();
  }, []);

  const onHover = useCallback((info: PickingInfo) => {
    if (!info.object) {
      setHoverInfo(null);
      setActiveFeature(null);
      return;
    }
    const props = (info.object as GeoJSON.Feature).properties;
    if (props?.__layerId && Number.isInteger(props.__featureIndex)) {
      setActiveFeature({ layerId: props.__layerId as string, featureIndex: props.__featureIndex as number });
    }
    setHoverInfo(null);
  }, []);

  const onClick = useCallback((info: PickingInfo) => {
    if (!info.object) return;
    const feature = info.object as GeoJSON.Feature;
    const props = feature.properties;
    if (props?.__layerId && Number.isInteger(props.__featureIndex)) {
      const layerId = props.__layerId as string;
      const featureIndex = props.__featureIndex as number;
      setActiveFeature({ layerId, featureIndex });
      setSelections(prev => {
        const next = new Map(prev);
        const selected = new Set(next.get(layerId) ?? []);
        selected.add(featureIndex);
        next.set(layerId, selected);
        return next;
      });
    }
    const bbox = featureBbox(feature);
    if (bbox) {
      fitBoundsWithContext(mapRef, bbox);
    }
  }, []);

  const onBuildingHover = useCallback((feature: MapGeoJSONFeature | null, x: number, y: number) => {
    setTileHover(feature ? { feature, x, y } : null);
  }, []);

  const deckLayers = useDeckLayers({
    layers: layerManager.layers,
    areaData,
    selections,
    activeFeature,
    zoom: viewState.zoom,
    onHover,
    onClick,
  });

  const handleTilesLoaded = useCallback(() => {
    setCompletedSteps([]);
    setActiveStep(null);
  }, []);

  const handleExport = useCallback(async () => {
    if (!areaData?.features.length || isExporting) return;
    setIsExporting(true);
    try {
      const geometry = buildCombinedGeometry(areaData.features);
      const response = await fetch('/api/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ geometry, limit: 50000, source: currentSource }),
      });
      if (!response.ok) throw new Error(`Export failed: ${response.status}`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${currentSource === 'obm' ? 'obm' : 'overture'}_buildings.geojson`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setIsExporting(false);
    }
  }, [areaData, currentSource, isExporting]);

  const findMatchingCamp = useCallback((features: GeoJSON.Feature[], source: string): CampManifestEntry | null => {
    if (!campManifest) return null;
    for (const feature of features) {
      const name = feature.properties?.name;
      const siteCode = feature.properties?.site_code;
      if (!name && !siteCode) continue;
      const match = campManifest.camps.find(c =>
        c.sources[source] && (c.name === name || c.id.endsWith(`_${name?.replace(/ /g, '_')}`))
      );
      if (match) return match;
    }
    return null;
  }, [campManifest]);

  const handleFetchBuildings = useCallback(async (area: GeoJSON.FeatureCollection, source: string = 'overture') => {
    if (!area.features.length) return;
    setAreaData(area);
    setFetchError(null);
    setCurrentSource(source);

    stepTimers.current.forEach(clearTimeout);
    stepTimers.current = [];
    setCompletedSteps([]);
    setActiveStep(FETCH_STEPS[0].text);

    for (let i = 1; i < FETCH_STEPS.length; i++) {
      const prevText = FETCH_STEPS[i - 1].text;
      const nextText = FETCH_STEPS[i].text;
      const t = setTimeout(() => {
        setCompletedSteps(s => [...s, prevText]);
        setActiveStep(nextText);
      }, FETCH_STEPS[i].delay);
      stepTimers.current.push(t);
    }

    // Fast path: check if this is a pre-baked camp
    const matchedCamp = findMatchingCamp(area.features, source);
    if (matchedCamp && cdnBaseUrl) {
      try {
        const campSource = matchedCamp.sources[source];
        const statsRes = await fetch(`${cdnBaseUrl}/${campSource.stats_url}`);
        if (statsRes.ok) {
          const stats = await statsRes.json();
          console.info(`[${source}] Pre-baked camp "${matchedCamp.name}":`, stats);

          stepTimers.current.forEach(clearTimeout);
          stepTimers.current = [];
          setCompletedSteps(FETCH_STEPS.map(s => s.text));
          setActiveStep(`Rendering ${stats.total_buildings.toLocaleString()} buildings...`);

          const pmtilesUrl = `pmtiles://${cdnBaseUrl}/${campSource.pmtiles_url}`;
          layerManager.setCampTiles(stats, pmtilesUrl, source);
          return;
        }
      } catch (e) {
        console.warn('Pre-baked camp load failed, falling back to live query:', e);
      }
    }

    try {
      const geometry = buildCombinedGeometry(area.features);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 90000);

      const response = await fetch('/api/buildings/stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ geometry, limit: 200000, source }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Server error ${response.status}: ${errText}`);
      }

      const stats = await response.json();
      console.info(`[${source}] Stats received:`, {
        total: stats.total_buildings,
        truncated: stats.truncated,
        height_pct: stats.height_coverage_pct,
        sources: stats.source_breakdown,
        ...(stats.occupancy_breakdown ? { occupancy: stats.occupancy_breakdown } : {}),
      });

      stepTimers.current.forEach(clearTimeout);
      stepTimers.current = [];
      setCompletedSteps(FETCH_STEPS.map(s => s.text));
      setActiveStep(`Rendering ${stats.total_buildings.toLocaleString()} buildings...`);

      const geomParam = stats.geom_key ? `?geom=${stats.geom_key}` : '';
      const tilePath = source === 'obm'
        ? `/api/tiles/obm/{z}/{x}/{y}.pbf${geomParam}`
        : `/api/tiles/{z}/{x}/{y}.pbf${geomParam}`;
      const tileUrl = `${window.location.origin}${tilePath}`;
      layerManager.setOvertureTiles(stats, tileUrl, source);
    } catch (err) {
      console.error(`Failed to fetch ${source} buildings:`, err);
      stepTimers.current.forEach(clearTimeout);
      setCompletedSteps([]);
      setActiveStep(null);
      const detail = err instanceof DOMException && err.name === 'AbortError'
        ? 'Query timed out — try selecting fewer features or a smaller area.'
        : err instanceof Error ? err.message : String(err);
      setFetchError(`${source === 'obm' ? 'OBM' : 'Overture'} query failed: ${detail}`);
    }
  }, [layerManager, findMatchingCamp, cdnBaseUrl]);

  const handleFlyTo = useCallback((bbox: [number, number, number, number], instant = false) => {
    fitBoundsWithContext(mapRef, bbox, { instant });
  }, []);

  const isLoading = activeStep !== null;

  const selectedWayback = waybackIndex !== null ? waybackReleases[waybackIndex] : null;
  const waybackTileUrl = layerManager.activeProvider === 'esri-world' ? selectedWayback?.tileUrl : null;
  const waybackDate = layerManager.activeProvider === 'esri-world' ? selectedWayback?.date : null;

  const handleSetBasemap = useCallback((provider: Parameters<typeof layerManager.setBasemap>[0]) => {
    layerManager.setBasemap(provider);
    setWaybackIndex(null);
  }, [layerManager]);

  return (
    <div style={{ width: '100vw', height: '100vh', position: 'relative' }}>
      <MapView
        mapRef={mapRef}
        layers={deckLayers}
        basemapProvider={layerManager.activeProvider}
        waybackTileUrl={waybackTileUrl}
        viewState={viewState}
        onViewStateChange={setViewState}
        tileUrl={layerManager.overtureTileUrl}
        buildingColor={BUILDING_COLOR}
        buildingOpacity={layerManager.overtureOpacity}
        buildingVisible={layerManager.overtureVisible}
        onBuildingHover={onBuildingHover}
        onTilesLoaded={handleTilesLoaded}
      />

      <DataSummary
        metadata={layerManager.overtureMetadata}
        onExport={handleExport}
        isExporting={isExporting}
      />

      <LayerPanel
        layers={layerManager.layers}
        activeProvider={layerManager.activeProvider}
        onSetBasemap={handleSetBasemap}
        onUpdateLayer={layerManager.updateLayer}
        onRemoveLayer={layerManager.removeLayer}
        onAddFile={layerManager.addUserFileLayer}
        onAddNamedLayer={layerManager.addNamedLayer}
        onFetchBuildings={handleFetchBuildings}
        onFlyTo={handleFlyTo}
        isLoading={isLoading}
        selections={selections}
        onSelectionsChange={setSelections}
        activeFeature={activeFeature}
        onActiveFeatureChange={setActiveFeature}
      />

      <ImageryDateBadge viewState={viewState} provider={layerManager.activeProvider} waybackDate={waybackDate} />

      {layerManager.activeProvider === 'esri-world' && waybackReleases.length > 0 && (
        <WaybackSlider
          releases={waybackReleases}
          selectedIndex={waybackIndex}
          onSelect={setWaybackIndex}
        />
      )}


      <FetchProgress completedSteps={completedSteps} activeStep={activeStep} />

      {fetchError && (
        <div
          className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-red-900/90 text-white px-4 py-3 rounded-lg text-sm z-20 max-w-lg text-center cursor-pointer"
          onClick={() => setFetchError(null)}
        >
          <span className="font-semibold">Error: </span>{fetchError}
          <span className="ml-2 opacity-60 text-xs">(click to dismiss)</span>
        </div>
      )}

      <button
        onClick={() => setAboutOpen(true)}
        aria-label="About this application"
        title="About"
        className="absolute top-4 right-4 z-20 inline-flex h-10 items-center gap-2 rounded-full border border-white/35 bg-black/55 px-3 text-[11px] font-semibold tracking-[0.12em] text-white shadow-lg backdrop-blur-sm transition hover:bg-black/70"
      >
        <svg height="20" width="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="16" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
        <span>INFO</span>
      </button>

      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />

      {hoverInfo?.object && (
        <div style={{
          position: 'absolute',
          left: hoverInfo.x + 10,
          top: hoverInfo.y + 10,
          background: 'rgba(0,0,0,0.85)',
          color: '#fff',
          padding: '8px 12px',
          borderRadius: 6,
          fontSize: 13,
          pointerEvents: 'none',
          zIndex: 10,
        }}>
          {(() => {
            const props = ((hoverInfo.object as GeoJSON.Feature).properties ?? {}) as Record<string, unknown>;
            const isCamp = props.__featureKind === 'camp-boundary' || props.__featureKind === 'camp-centroid';
            if (isCamp) {
              return (
                <>
                  <strong>{String(props.name || 'Camp')}</strong>
                  <div>Official boundary</div>
                  {props.site_code && <div>Site: {String(props.site_code)}</div>}
                </>
              );
            }
            return (
              <>
                <strong>{String(props.primary_name || 'Building')}</strong>
                {props.height && (
                  <div>Height: {String(props.height)}m</div>
                )}
                {props.class && (
                  <div>Class: {String(props.class)}</div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {tileHover && (
        <div style={{
          position: 'absolute',
          left: tileHover.x + 10,
          top: tileHover.y + 10,
          background: 'rgba(0,0,0,0.85)',
          color: '#fff',
          padding: '8px 12px',
          borderRadius: 6,
          fontSize: 13,
          pointerEvents: 'none',
          zIndex: 10,
        }}>
          <strong>Building</strong>
          {Object.entries(tileHover.feature.properties ?? {}).map(([key, value]) => {
            if (value === null || value === undefined || value === '') return null;
            let displayKey = key;
            let displayValue: string;
            if (key === 'occupancy') {
              const code = String(value);
              if (code === 'UNK' || !(code in OCCUPANCY_LABELS)) {
                displayValue = 'Unknown';
              } else {
                displayValue = `${OCCUPANCY_LABELS[code]} (${code})`;
              }
            } else if (key === 'id') {
              const raw = String(value);
              displayValue = raw.length > 8 ? raw.slice(0, 8) + '…' : raw;
            } else if (key === 'update_time') {
              displayKey = 'last update';
              displayValue = String(value).slice(0, 10);
            } else {
              displayValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
            }
            return (
              <div key={key}>
                <span className="opacity-70">{displayKey}: </span>{displayValue}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default App;
