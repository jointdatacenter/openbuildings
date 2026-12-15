import React, { useRef, useState, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { BASEMAPS, type AppLayer, type BasemapProvider } from '../types/layers';
import countryBboxes from '../data/country_bboxes.json';
import unhcrCountriesData from '../data/unhcr_countries.json';

const COUNTRY_BBOXES = countryBboxes as unknown as Record<string, [number, number, number, number]>;
const UNHCR_COUNTRIES = unhcrCountriesData as { code: string; name: string }[];

interface LayerPanelProps {
  layers: AppLayer[];
  activeProvider: BasemapProvider;
  onSetBasemap: (provider: BasemapProvider) => void;
  onUpdateLayer: (id: string, patch: Partial<AppLayer>) => void;
  onRemoveLayer: (id: string) => void;
  onAddFile: (file: File, data: GeoJSON.FeatureCollection) => void;
  onAddNamedLayer: (name: string, data: GeoJSON.FeatureCollection) => void;
  onFetchBuildings: (data: GeoJSON.FeatureCollection, source: string) => void;
  onFlyTo?: (bbox: [number, number, number, number], instant?: boolean) => void;
  isLoading: boolean;
  selections: Map<string, Set<number>>;
  onSelectionsChange?: (selections: Map<string, Set<number>>) => void;
  activeFeature?: { layerId: string; featureIndex: number } | null;
  onActiveFeatureChange?: (feature: { layerId: string; featureIndex: number } | null) => void;
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-1 text-[10px] uppercase tracking-wider opacity-50">{children}</div>
  );
}

function ExternalSourceSection({
  countriesUrl,
  staticCountries,
  onLoad,
  onFlyTo,
  children,
}: {
  countriesUrl: string;
  staticCountries?: { code: string; name: string }[];
  onLoad: (countryCode: string, countryName: string) => Promise<GeoJSON.FeatureCollection | void>;
  onFlyTo?: (bbox: [number, number, number, number], instant?: boolean) => void;
  children?: React.ReactNode;
}) {
  const [countries, setCountries] = useState<{ code: string; name: string }[]>(staticCountries ?? []);
  const [country, setCountry] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadingRef = useRef(false);
  const fetchedRef = useRef(!!staticCountries);

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    fetch(countriesUrl)
      .then(r => r.json())
      .then((d) => {
        const raw = d.countries ?? [];
        const list: { code: string; name: string }[] = raw.map((c: any) =>
          typeof c === 'string' ? { code: c, name: c } : c
        ).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
        setCountries(list);
      })
      .catch((err) => {
        fetchedRef.current = false;
        console.error(`Failed to load country list from ${countriesUrl}:`, err);
        setError(`Failed to load country list: ${err instanceof Error ? err.message : String(err)}`);
      });
  }, [countriesUrl]);

  const handleLoad = async (code: string) => {
    if (!code || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const displayName = countries.find(c => c.code === code)?.name ?? code;
      await onLoad(code, displayName);
    } catch (e) {
      console.error(`Failed to load data for ${code}:`, e);
      setError(e instanceof Error ? e.message : 'Load failed');
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <div className="px-3 py-2 space-y-1.5">
      {error && <div className="break-words text-[11px] text-red-400">{error}</div>}
      {countries.length === 0 && !error ? (
        <div className="text-[11px] opacity-50">Loading countries…</div>
      ) : countries.length > 0 ? (
        <div className="flex gap-1 items-center">
          <select
            value={country}
            onChange={e => {
              const code = e.target.value;
              setCountry(code);
              const bbox = COUNTRY_BBOXES[code];
              if (bbox) onFlyTo?.(bbox);
              handleLoad(code);
            }}
            disabled={loading}
            className="min-w-0 flex-1 rounded bg-white/10 px-2 py-1.5 text-sm text-white outline-none disabled:opacity-60"
          >
            <option value="" disabled className="text-black">Select country…</option>
            {countries.map(c => (
              <option key={c.code} value={c.code} className="text-black">{c.name}</option>
            ))}
          </select>
          {loading && <span className="text-sm opacity-60">…</span>}
        </div>
      ) : null}
      {children}
    </div>
  );
}

interface DataSourceConfig {
  key: string;
  label: string;
  layerName: (code: string, name: string, state: Record<string, unknown>) => string;
  staticCountries?: { code: string; name: string }[];
  extraBody?: (state: Record<string, unknown>) => Record<string, unknown>;
  extraControls?: (
    state: Record<string, unknown>,
    setState: (patch: Record<string, unknown>) => void
  ) => React.ReactNode;
}

const DATA_SOURCES: DataSourceConfig[] = [
  {
    key: 'unhcr',
    label: 'UNHCR Camps',
    layerName: (_code, name) => `UNHCR – ${name}`,
    staticCountries: UNHCR_COUNTRIES,
  },
];

function formatDate(val: unknown): string {
  if (!val) return '—';
  if (typeof val === 'number') return new Date(val).toISOString().slice(0, 10);
  return String(val);
}

function UNHCRInfoModal({ feature, onClose }: { feature: GeoJSON.Feature; onClose: () => void }) {
  const p = feature.properties ?? {};
  const areaKm2 = typeof p.Shape__Area === 'number'
    ? `${(p.Shape__Area / 1_000_000).toFixed(2)} km²`
    : '—';
  const rows: { label: string; value: string }[] = [
    { label: 'Site name', value: p.name ?? '—' },
    { label: 'Site code', value: p.site_code ?? '—' },
    { label: 'Area', value: areaKm2 },
    { label: 'Creation date', value: formatDate(p.created_date) },
    { label: 'Last update', value: formatDate(p.update_date) },
  ];
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-72 rounded-lg bg-gray-900 text-white shadow-xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <span className="text-xs font-semibold uppercase tracking-wider opacity-70">UNHCR Camp info</span>
          <button onClick={onClose} className="opacity-50 hover:opacity-100 transition text-sm leading-none">✕</button>
        </div>
        <dl className="divide-y divide-white/10">
          {rows.map(({ label, value }) => (
            <div key={label} className="flex flex-col gap-0.5 px-4 py-2.5">
              <dt className="text-[10px] uppercase tracking-wider opacity-50">{label}</dt>
              <dd className="text-sm break-all">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>,
    document.body
  );
}

export function featureName(f: GeoJSON.Feature, i: number) {
  return (f.properties?.name as string) || `Feature ${i + 1}`;
}

function featureBbox(f: GeoJSON.Feature): [number, number, number, number] | null {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  const visit = (coords: unknown) => {
    if (Array.isArray(coords) && typeof coords[0] === 'number') {
      minx = Math.min(minx, coords[0] as number);
      maxx = Math.max(maxx, coords[0] as number);
      miny = Math.min(miny, coords[1] as number);
      maxy = Math.max(maxy, coords[1] as number);
    } else if (Array.isArray(coords)) {
      coords.forEach(visit);
    }
  };
  if (!f.geometry) return null;
  visit((f.geometry as { coordinates: unknown }).coordinates);
  return isFinite(minx) ? [minx, miny, maxx, maxy] : null;
}

function hasPolygons(data: GeoJSON.FeatureCollection): boolean {
  return data.features.some(
    f => f.geometry?.type === 'Polygon' || f.geometry?.type === 'MultiPolygon'
  );
}

export function LayerPanel({
  layers,
  activeProvider,
  onSetBasemap,
  onUpdateLayer,
  onRemoveLayer,
  onAddFile,
  onAddNamedLayer,
  onFetchBuildings,
  onFlyTo,
  isLoading,
  selections,
  onSelectionsChange,
  activeFeature,
  onActiveFeatureChange,
}: LayerPanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [buildingSource, setBuildingSource] = useState<'overture' | 'obm'>('overture');
  const [infoFeature, setInfoFeature] = useState<GeoJSON.Feature | null>(null);

  // Per-source extra state (e.g. HDX admin level). Keyed by source key.
  const [sourceState, setSourceState] = useState<Record<string, Record<string, unknown>>>({});
  const getSrcState = useCallback((key: string) => sourceState[key] ?? {}, [sourceState]);
  const setSrcState = useCallback((key: string, patch: Record<string, unknown>) =>
    setSourceState(prev => ({ ...prev, [key]: { ...prev[key], ...patch } })), []);

  const userLayers = layers.filter(l => l.type === 'user-file');
  const userLayerIds = userLayers.map(l => l.id).join(',');

  // Initialise all features as selected when a new layer is added
  useEffect(() => {
    const currentUserLayers = layers.filter(l => l.type === 'user-file');
    onSelectionsChange?.((() => {
      const prev = selections;
      const next = new Map(prev);
      // Add new layers with no features selected by default
      for (const layer of currentUserLayers) {
        if (!next.has(layer.id) && layer.type === 'user-file') {
          next.set(layer.id, new Set());
        }
      }
      // Remove selections for deleted layers
      const activeIds = new Set(currentUserLayers.map(l => l.id));
      for (const id of next.keys()) {
        if (!activeIds.has(id)) next.delete(id);
      }
      return next;
    })());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userLayerIds]);

  const toggleFeature = useCallback((layerId: string, idx: number) => {
    const next = new Map(selections);
    const sel = new Set(next.get(layerId) ?? []);
    if (sel.has(idx)) {
      sel.delete(idx);
    } else {
      sel.add(idx);
    }
    next.set(layerId, sel);
    onSelectionsChange?.(next);
  }, [onSelectionsChange, selections]);

  const setAll = useCallback((layerId: string, data: GeoJSON.FeatureCollection, select: boolean) => {
    const next = new Map(selections);
    next.set(layerId, select ? new Set(data.features.map((_, i) => i)) : new Set());
    onSelectionsChange?.(next);
  }, [onSelectionsChange, selections]);

  const selectFeature = useCallback((layerId: string, idx: number) => {
    const next = new Map(selections);
    const sel = new Set(next.get(layerId) ?? []);
    sel.add(idx);
    next.set(layerId, sel);
    onSelectionsChange?.(next);
    onActiveFeatureChange?.({ layerId, featureIndex: idx });
  }, [onActiveFeatureChange, onSelectionsChange, selections]);

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      e.target.value = '';
      const reader = new FileReader();
      reader.onload = event => {
        try {
          const geojson = JSON.parse(event.target?.result as string);
          if (geojson.type === 'FeatureCollection') {
            onAddFile(file, geojson);
          } else if (geojson.type === 'Feature') {
            onAddFile(file, { type: 'FeatureCollection', features: [geojson] });
          } else {
            alert('File must be a GeoJSON FeatureCollection or Feature.');
          }
        } catch (parseErr) {
          console.error('Failed to parse GeoJSON file:', parseErr);
          alert(`Invalid GeoJSON file: ${parseErr instanceof Error ? parseErr.message : 'parse error'}`);
        }
      };
      reader.readAsText(file);
    },
    [onAddFile]
  );

  const overtureLayer = layers.find(l => l.type === 'overture-buildings');

  return (
    <>
    <div className="absolute top-4 left-4 z-10 w-48 sm:w-56 max-h-[85vh] flex flex-col">
      <div className="bg-black/75 backdrop-blur-sm rounded-lg overflow-hidden text-white text-sm shadow-lg flex flex-col min-h-0">
        {/* Header */}
        <button
          onClick={() => setCollapsed(c => !c)}
          className="w-full flex items-center justify-between px-3 py-2 hover:bg-white/10 transition"
        >
          <span className="text-[11px] font-semibold uppercase tracking-wide opacity-70">Layers</span>
          <span className="opacity-50">{collapsed ? '▲' : '▼'}</span>
        </button>

        <div className={`border-t border-white/10 overflow-y-auto ${collapsed ? 'hidden' : ''}`}>
            {/* ── Basemap ── */}
            <div className="px-3 pt-2 pb-1">
              <SectionHeader>Basemap</SectionHeader>
              <div className="flex gap-1">
                {(Object.keys(BASEMAPS) as BasemapProvider[]).map(p => (
                  <button
                    key={p}
                    onClick={() => onSetBasemap(p)}
                    className={`flex-1 rounded py-1.5 text-[11px] transition ${
                      activeProvider === p
                        ? 'bg-blue-500 text-white'
                        : 'bg-white/10 hover:bg-white/20 opacity-70'
                    }`}
                  >
                    {BASEMAPS[p].label}
                  </button>
                ))}
              </div>
            </div>

            {/* ── Camp boundaries: UNHCR polygons ── */}
            <div className="border-t border-white/10 pt-2 pb-1">
              <div className="px-3">
                <SectionHeader>Camp boundaries: UNHCR polygons</SectionHeader>
              </div>

              {DATA_SOURCES.map(src => {
                const state = getSrcState(src.key);
                const handleLoad = async (country: string, countryName: string) => {
                  const extraBody = src.extraBody?.(state) ?? {};
                  const res = await fetch(`/api/datasources/${src.key}/features`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ country_code: country, polygons_only: true, ...extraBody }),
                  });
                  if (!res.ok) throw new Error(await res.text());
                  const data = await res.json();
                  onAddNamedLayer(src.layerName(country, countryName, state), data);
                  return data as GeoJSON.FeatureCollection;
                };
                return (
                  <ExternalSourceSection
                    key={src.key}
                    countriesUrl={`/api/datasources/${src.key}/countries`}
                    staticCountries={src.staticCountries}
                    onLoad={handleLoad}
                    onFlyTo={onFlyTo}
                  >
                    {src.extraControls?.(state, patch => setSrcState(src.key, patch))}
                  </ExternalSourceSection>
                );
              })}

              {/* Feature lists for loaded layers */}
              {userLayers.map(layer => {
                if (layer.type !== 'user-file') return null;
                const features = layer.data.features;
                const sel = selections.get(layer.id) ?? new Set();
                const showCheckboxes = hasPolygons(layer.data);

                const isUNHCR = layer.name.startsWith('UNHCR –');
                return (
                  <div key={layer.id} className="px-3 pb-2">
                    {!isUNHCR && (
                      <div className="flex items-center gap-2 mb-1">
                        <span className="flex-1 truncate" title={layer.fileName}>{layer.name}</span>
                        <button
                          onClick={() => onRemoveLayer(layer.id)}
                          className="opacity-40 hover:opacity-100 transition text-[10px]"
                          title="Remove layer"
                        >
                          ✕
                        </button>
                      </div>
                    )}

                    {showCheckboxes && (() => {
                      const indexed = features
                        .map((f, i) => ({ f, name: featureName(f, i), i }))
                        .sort((a, b) => a.name.localeCompare(b.name));
                      return (
                        <div>
                          {features.length > 1 && (
                            <div className="flex gap-1 mb-1">
                              <button
                                onClick={() => setAll(layer.id, layer.data, true)}
                                className="flex-1 rounded bg-white/10 py-1.5 text-[11px] opacity-70 transition hover:bg-white/20"
                              >
                                All
                              </button>
                              <button
                                onClick={() => setAll(layer.id, layer.data, false)}
                                className="flex-1 rounded bg-white/10 py-1.5 text-[11px] opacity-70 transition hover:bg-white/20"
                              >
                                None
                              </button>
                            </div>
                          )}
                          <div className="max-h-32 sm:max-h-28 overflow-y-auto pr-3 space-y-0.5">
                            {indexed.map(({ f, name, i }) => {
                              const bbox = featureBbox(f);
                              const active = activeFeature?.layerId === layer.id && activeFeature.featureIndex === i;
                              const selected = sel.has(i);
                              return (
                              <div
                                key={i}
                                onMouseEnter={() => onActiveFeatureChange?.({ layerId: layer.id, featureIndex: i })}
                                onMouseLeave={() => onActiveFeatureChange?.(null)}
                                className={`flex items-center gap-1.5 py-0.5 rounded px-1 -mx-1 ${
                                  active ? 'bg-orange-400/25' : selected ? 'bg-white/10' : ''
                                }`}
                              >
                                {onFlyTo && bbox && (
                                  <button
                                    onClick={() => {
                                      if (bbox) onFlyTo(bbox);
                                    }}
                                    className="opacity-50 hover:opacity-100 transition flex-shrink-0 text-white"
                                    title={`Fly to ${name}`}
                                    aria-label={`Fly to ${name}`}
                                  >
                                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                                      <circle cx="8" cy="8" r="3.5" />
                                      <line x1="8" y1="0.5" x2="8" y2="3" strokeLinecap="round" />
                                      <line x1="8" y1="13" x2="8" y2="15.5" strokeLinecap="round" />
                                      <line x1="0.5" y1="8" x2="3" y2="8" strokeLinecap="round" />
                                      <line x1="13" y1="8" x2="15.5" y2="8" strokeLinecap="round" />
                                    </svg>
                                  </button>
                                )}
                                {isUNHCR && (
                                  <button
                                    onClick={() => setInfoFeature(f)}
                                    className="opacity-50 hover:opacity-100 transition flex-shrink-0 text-white"
                                    title={`Info: ${name}`}
                                    aria-label={`Info for ${name}`}
                                  >
                                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                                      <circle cx="8" cy="8" r="7" />
                                      <line x1="8" y1="7" x2="8" y2="11.5" strokeLinecap="round" />
                                      <circle cx="8" cy="4.5" r="0.75" fill="currentColor" stroke="none" />
                                    </svg>
                                  </button>
                                )}
                                {onFlyTo ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      selectFeature(layer.id, i);
                                      if (bbox) onFlyTo(bbox);
                                    }}
                                    className="flex-1 cursor-pointer truncate text-[11px] text-left opacity-80 hover:opacity-100"
                                    title={`Fly to ${name}`}
                                  >
                                    {name}
                                  </button>
                                ) : (
                                  <span className="flex-1 truncate text-[11px] opacity-80">{name}</span>
                                )}
                                <input
                                  type="checkbox"
                                  checked={selected}
                                  onChange={() => toggleFeature(layer.id, i)}
                                  className="h-4 w-4 flex-shrink-0 accent-orange-400"
                                />
                              </div>
                            );})}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>

            {/* ── Camp boundaries: user file (optional) ── */}
            <div className="border-t border-white/10 pt-2 pb-1">
              <div className="px-3">
                <SectionHeader>Custom GeoJSON (optional)</SectionHeader>
              </div>
              <div className="px-3 pb-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".geojson,.json"
                  className="hidden"
                  onChange={handleFileChange}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full rounded bg-white/10 py-2 text-[11px] opacity-70 transition hover:bg-white/20 hover:opacity-100"
                >
                  + Upload File
                </button>
              </div>
            </div>

            {/* ── Footprints ── */}
            {(() => {
              const allSelectedFeatures = userLayers.flatMap(layer => {
                if (layer.type !== 'user-file' || !hasPolygons(layer.data)) return [];
                const sel = selections.get(layer.id) ?? new Set<number>();
                return layer.data.features.filter((_, i) => sel.has(i));
              });
              const canFetch = allSelectedFeatures.length > 0;
              const showFetch = userLayers.some(l => l.type === 'user-file' && hasPolygons(l.data));
              const showTile = overtureLayer?.type === 'overture-buildings' && !!overtureLayer.tileUrl;

              if (!showFetch && !showTile) return null;

              return (
                <div className="border-t border-white/10 pt-2 pb-1">
                  <div className="px-3">
                    <SectionHeader>Footprints</SectionHeader>
                  </div>

                  {showFetch && (
                    <div className="px-3 py-2 space-y-1">
                      <div className="flex gap-1 rounded-md bg-green-950/30 p-0.5 ring-1 ring-green-700/30">
                        <button
                          onClick={() => setBuildingSource('overture')}
                          className={`flex-1 rounded py-1 text-[11px] font-medium transition ${
                            buildingSource === 'overture'
                              ? 'bg-green-600 text-white shadow-sm'
                              : 'text-green-100/70 hover:bg-green-900/40 hover:text-green-50'
                          }`}
                        >
                          Overture
                        </button>
                        <button
                          onClick={() => setBuildingSource('obm')}
                          className={`flex-1 rounded py-1 text-[11px] font-medium transition ${
                            buildingSource === 'obm'
                              ? 'bg-green-600 text-white shadow-sm'
                              : 'text-green-100/70 hover:bg-green-900/40 hover:text-green-50'
                          }`}
                        >
                          OBM
                        </button>
                      </div>
                      <button
                        onClick={() => onFetchBuildings({ type: 'FeatureCollection', features: allSelectedFeatures }, buildingSource)}
                        disabled={isLoading || !canFetch}
                        className="w-full rounded bg-green-600 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-green-700 disabled:opacity-40 disabled:hover:bg-green-600"
                      >
                        {isLoading ? 'Fetching…' : `Fetch ${buildingSource === 'obm' ? 'OBM' : 'Overture'} buildings`}
                      </button>
                    </div>
                  )}

                  {showTile && (
                    <div className="px-3 py-2">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="flex-1 truncate">{overtureLayer.name}</span>
                      </div>
                      <input
                        type="range"
                        min="0" max="1" step="0.05"
                        value={overtureLayer.opacity}
                        onChange={e => onUpdateLayer(overtureLayer.id, { opacity: parseFloat(e.target.value) })}
                        className="w-full accent-orange-400"
                      />
                    </div>
                  )}
                </div>
              );
            })()}
        </div>
      </div>
    </div>
    {infoFeature && <UNHCRInfoModal feature={infoFeature} onClose={() => setInfoFeature(null)} />}
    </>
  );
}
