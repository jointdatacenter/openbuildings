import { useImageryDate } from '../hooks/useImageryDate';
import type { BasemapProvider } from '../types/layers';

interface ImageryDateBadgeProps {
  viewState: { longitude: number; latitude: number; zoom: number };
  provider: BasemapProvider;
  waybackDate?: string | null;
}

export function ImageryDateBadge({ viewState, provider, waybackDate }: ImageryDateBadgeProps) {
  const { info, loading } = useImageryDate(viewState, provider, waybackDate);

  return (
    <div className="absolute bottom-4 right-2 sm:right-4 z-10 pointer-events-none">
      <div className="bg-black/70 backdrop-blur-sm text-white rounded px-2 py-1 text-xs leading-snug text-right">
        {loading ? (
          <span className="opacity-40">·&thinsp;·&thinsp;·</span>
        ) : info ? (
          <>
            <div className="opacity-40 text-[9px] uppercase tracking-wider mb-0.5">Basemap date</div>
            <div className="font-semibold tracking-tight">
              {info.dateRange ?? info.latestDate}
            </div>
            <div className="opacity-60 max-w-[140px] truncate">
              {info.sourceName}
              {info.resolutionM > 0 && <> · {info.resolutionM}m</>}
            </div>
          </>
        ) : (
          <span className="opacity-40">Basemap date unknown</span>
        )}
      </div>
    </div>
  );
}
