import { useState, useEffect } from 'react';

export interface WaybackRelease {
  releaseNum: number;
  date: string;        // ISO date string, e.g. "2026-05-28"
  label: string;       // e.g. "May 2026"
  tileUrl: string;     // MapLibre-compatible tile URL
}

const WAYBACK_CONFIG_URL =
  'https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json';

function parseDate(itemTitle: string): string | null {
  const m = itemTitle.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function formatLabel(isoDate: string): string {
  const [year, month] = isoDate.split('-');
  const d = new Date(Number(year), Number(month) - 1, 1);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function toMapLibreUrl(itemUrl: string): string {
  return itemUrl
    .replace('{level}', '{z}')
    .replace('{row}', '{y}')
    .replace('{col}', '{x}');
}

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; releases: WaybackRelease[] }
  | { status: 'error'; message: string };

export function useWaybackReleases(): {
  releases: WaybackRelease[];
  loading: boolean;
  error: string | null;
} {
  const [state, setState] = useState<State>({ status: 'idle' });

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setState({ status: 'loading' });
      try {
        const r = await fetch(WAYBACK_CONFIG_URL);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const config: Record<string, { itemTitle: string; itemURL: string }> = await r.json();
        if (cancelled) return;
        const parsed: WaybackRelease[] = [];
        for (const [key, entry] of Object.entries(config)) {
          const date = parseDate(entry.itemTitle);
          if (!date) continue;
          parsed.push({
            releaseNum: Number(key),
            date,
            label: formatLabel(date),
            tileUrl: toMapLibreUrl(entry.itemURL),
          });
        }
        parsed.sort((a, b) => b.date.localeCompare(a.date));
        setState({ status: 'done', releases: parsed });
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        console.warn('Wayback config fetch failed, falling back to live imagery:', message);
        setState({ status: 'error', message });
      }
    };

    run();
    return () => { cancelled = true; };
  }, []);

  return {
    releases: state.status === 'done' ? state.releases : [],
    loading: state.status === 'loading',
    error: state.status === 'error' ? state.message : null,
  };
}
