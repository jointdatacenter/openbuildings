import { useState, useEffect, useRef } from 'react';
import type { BasemapProvider } from '../types/layers';

export interface ImageryDateInfo {
  latestDate: string;    // e.g. "Jul 2023"
  dateRange?: string;    // e.g. "2021–2023" if viewport spans > 6 months of vintages
  sourceName: string;    // e.g. "Maxar Vivid Premium"
  resolutionM: number;   // ground resolution in metres, e.g. 0.3
}

interface ViewState {
  longitude: number;
  latitude: number;
  zoom: number;
}

const ESRI_CITATIONS_URL =
  'https://server.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/4/query';

function viewStateToBbox(vs: ViewState) {
  // Approximate degrees visible at this zoom level (~1.5 tiles on each side)
  const span = (360 / Math.pow(2, vs.zoom)) * 1.5;
  return {
    xmin: vs.longitude - span / 2,
    ymin: Math.max(-85, vs.latitude - span / 2),
    xmax: vs.longitude + span / 2,
    ymax: Math.min(85, vs.latitude + span / 2),
  };
}

function parseEsriDate(value: unknown): Date | null {
  if (value == null) return null;
  // ESRI returns dates as epoch-ms numbers or ISO strings
  if (typeof value === 'number') return new Date(value);
  if (typeof value === 'string' && value.length > 0) return new Date(value);
  return null;
}

function formatMonthYear(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

export function useImageryDate(
  viewState: ViewState,
  provider: BasemapProvider = 'esri-world',
  waybackDate?: string | null,
): {
  info: ImageryDateInfo | null;
  loading: boolean;
} {
  const [info, setInfo] = useState<ImageryDateInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);

    if (provider !== 'esri-world') {
      setInfo(null);
      return;
    }

    if (waybackDate) {
      const d = new Date(waybackDate + 'T00:00:00');
      setInfo({
        latestDate: formatMonthYear(d),
        sourceName: 'ESRI Wayback',
        resolutionM: 0,
      });
      setLoading(false);
      return;
    }

    timerRef.current = setTimeout(async () => {
      if (abortRef.current) abortRef.current.abort();
      abortRef.current = new AbortController();

      setLoading(true);

      try {
        const bbox = viewStateToBbox(viewState);
        const params = new URLSearchParams({
          where: '1=1',
          geometry: JSON.stringify(bbox),
          geometryType: 'esriGeometryEnvelope',
          inSR: '4326',
          spatialRel: 'esriSpatialRelIntersects',
          outFields: 'SRC_DATE2,SRC_RES,NICE_NAME',
          returnGeometry: 'false',
          f: 'json',
        });

        const res = await fetch(`${ESRI_CITATIONS_URL}?${params}`, {
          signal: abortRef.current.signal,
        });
        const data = await res.json();
        const features: any[] = data.features ?? [];

        if (features.length === 0) {
          setInfo(null);
          return;
        }

        // Parse and sort dates descending (most recent first)
        const dates = features
          .map(f => parseEsriDate(f.attributes?.SRC_DATE2))
          .filter((d): d is Date => d !== null && !isNaN(d.getTime()))
          .sort((a, b) => b.getTime() - a.getTime());

        if (dates.length === 0) {
          setInfo(null);
          return;
        }

        const newest = dates[0];
        const oldest = dates[dates.length - 1];
        const spanMonths =
          (newest.getTime() - oldest.getTime()) / (1000 * 60 * 60 * 24 * 30);

        const dateRange =
          spanMonths > 6
            ? `${oldest.getFullYear()}–${newest.getFullYear()}`
            : undefined;

        // Best resolution across all features (smallest number = sharpest)
        const resolutions = features
          .map(f => f.attributes?.SRC_RES)
          .filter((r): r is number => typeof r === 'number' && r > 0);
        const resolutionM =
          resolutions.length > 0 ? Math.min(...resolutions) : 0;

        // Most common NICE_NAME, stripped of trailing year in parens
        const names: string[] = features
          .map(f => f.attributes?.NICE_NAME as string)
          .filter(Boolean);
        const nameCounts: Record<string, number> = {};
        for (const n of names) nameCounts[n] = (nameCounts[n] ?? 0) + 1;
        const rawName =
          Object.entries(nameCounts).sort(([, a], [, b]) => b - a)[0]?.[0] ??
          'ESRI';
        // Strip trailing "(YYYY)" from NICE_NAME since we show the date separately
        const sourceName = rawName.replace(/\s*\(\d{4}\)\s*$/, '').trim();

        setInfo({ latestDate: formatMonthYear(newest), dateRange, sourceName, resolutionM });
      } catch (err: any) {
        if (err.name !== 'AbortError') {
          console.warn('Basemap date fetch failed:', err);
          setInfo(null);
        }
      } finally {
        setLoading(false);
      }
    }, 600);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [viewState.longitude, viewState.latitude, viewState.zoom, provider, waybackDate]);

  return { info, loading };
}
