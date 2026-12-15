import { useEffect, useState } from 'react';
import type { BuildingMetadata } from '../types';
import { SOURCE_COLORS, SOURCE_COLOR_FALLBACK } from '../constants/sourcePalette';

interface DataSummaryProps {
  metadata: BuildingMetadata | null;
  onExport: () => void;
  isExporting?: boolean;
}

const EXPORT_SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function DataSummary({ metadata, onExport, isExporting = false }: DataSummaryProps) {
  if (!metadata) return null;

  const isObm = metadata.data_source === 'obm';

  return (
    <div className="absolute top-4 right-2 sm:right-4 bg-white/95 backdrop-blur rounded-lg shadow-lg p-3 sm:p-4 w-44 sm:w-72 z-10">
      <h3 className="font-semibold text-gray-800 mb-2">
        {metadata.total_buildings.toLocaleString()} Buildings
      </h3>

      {metadata.truncated && (
        <div className="text-amber-600 text-xs mb-2">Display limit reached</div>
      )}

      <div className="text-xs sm:text-sm text-gray-600 space-y-1 mb-3">
        {metadata.avg_height !== null && (
          <div>Height: {metadata.avg_height}m avg ({metadata.height_coverage_pct}% coverage)</div>
        )}

        {Object.keys(metadata.source_breakdown).length > 0 && (
          <div className="mt-2">
            <div className="font-medium text-gray-700">Sources</div>
            {Object.entries(metadata.source_breakdown)
              .sort(([, a], [, b]) => b - a)
              .map(([source, count]) => (
                <div key={source} className="ml-2 flex items-center gap-1">
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-sm flex-shrink-0"
                    style={{ backgroundColor: SOURCE_COLORS[source] ?? SOURCE_COLOR_FALLBACK }}
                  />
                  {source}: {Math.round(count / metadata.total_buildings * 100)}%
                </div>
              ))}
          </div>
        )}

        {!isObm && metadata.year_breakdown && Object.keys(metadata.year_breakdown).length > 0 && (
          <div className="mt-2">
            <div className="font-medium text-gray-700">Year (Overture source update)</div>
            {(() => {
              const entries = Object.entries(metadata.year_breakdown).sort(([a], [b]) => a.localeCompare(b));
              return entries.map(([year, count]) => {
                const pct = (count / metadata.total_buildings) * 100;
                const pctLabel = Math.round(pct);
                return (
                  <div key={year} className="ml-2 flex items-center gap-2">
                    <span className="w-10 tabular-nums">{year}</span>
                    <div className="flex-1 h-2 bg-gray-200 rounded-sm overflow-hidden">
                      <div className="h-full bg-blue-500" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="w-8 text-right tabular-nums">{pctLabel}%</span>
                  </div>
                );
              });
            })()}
          </div>
        )}

        {isObm && metadata.occupancy_breakdown && Object.keys(metadata.occupancy_breakdown).length > 0 && (
          <div className="mt-2">
            <div className="font-medium text-gray-700">Occupancy</div>
            {Object.entries(metadata.occupancy_breakdown)
              .sort(([, a], [, b]) => b - a)
              .slice(0, 8)
              .map(([occ, count]) => (
                <div key={occ} className="ml-2">
                  {occ}: {Math.round(count / metadata.total_buildings * 100)}%
                </div>
              ))}
            {Object.keys(metadata.occupancy_breakdown).length > 8 && (
              <div className="ml-2 text-gray-400">
                +{Object.keys(metadata.occupancy_breakdown).length - 8} more
              </div>
            )}
          </div>
        )}
      </div>

      <button
        onClick={onExport}
        disabled={isExporting}
        className="w-full px-3 py-2 bg-green-600 hover:bg-green-700 disabled:bg-green-800 disabled:cursor-not-allowed text-white rounded text-sm font-medium transition overflow-hidden relative"
      >
        {isExporting ? (
          <>
            <span className="flex items-center justify-center gap-2">
              <ExportSpinner />
              Preparing download...
            </span>
            <ExportProgressBar />
          </>
        ) : (
          'Download GeoJSON'
        )}
      </button>

      <div className="mt-2 text-xs text-gray-400">
        {isObm
          ? `OpenBuildingMap (ODbL)${metadata.obm_release ? ` · ${metadata.obm_release}` : ''}`
          : `Overture ${metadata.overture_release ?? ''}`}
      </div>
    </div>
  );
}

function ExportSpinner() {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setFrame(f => (f + 1) % EXPORT_SPINNER_FRAMES.length), 80);
    return () => clearInterval(id);
  }, []);
  return <span className="font-mono">{EXPORT_SPINNER_FRAMES[frame]}</span>;
}

function ExportProgressBar() {
  return (
    <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-white/10 overflow-hidden">
      <div
        className="h-full bg-amber-400/70 rounded"
        style={{ animation: 'pb-slide 1.6s ease-in-out infinite' }}
      />
      <style>{`
        @keyframes pb-slide {
          0%   { width: 0%;   margin-left: 0%; }
          50%  { width: 70%;  margin-left: 15%; }
          100% { width: 0%;   margin-left: 100%; }
        }
      `}</style>
    </div>
  );
}
