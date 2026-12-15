import { useMemo, useRef, type MouseEvent } from 'react';
import type { WaybackRelease } from '../hooks/useWaybackReleases';

interface WaybackSliderProps {
  releases: WaybackRelease[];
  selectedIndex: number | null;
  onSelect: (index: number | null) => void;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function WaybackSlider({ releases, selectedIndex, onSelect }: WaybackSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const isLive = selectedIndex === null;
  const releaseCount = releases.length;
  const oldestIndex = releaseCount - 1;
  const current = selectedIndex !== null ? releases[selectedIndex] : null;
  const oldestYear = releases[releaseCount - 1]?.date.slice(0, 4) ?? '';
  const newestYear = releases[0]?.date.slice(0, 4) ?? '';

  const position = useMemo(() => {
    if (releaseCount === 0) return 0;
    if (isLive) return 100;
    if (releaseCount === 1) return 0;
    return ((releaseCount - 1 - selectedIndex!) / (releaseCount - 1)) * 100;
  }, [isLive, releaseCount, selectedIndex]);

  const goOlder = () => {
    if (releaseCount === 0) return;
    if (isLive) {
      onSelect(0);
      return;
    }
    onSelect(clamp(selectedIndex! + 1, 0, oldestIndex));
  };

  const goNewer = () => {
    if (releaseCount === 0) return;
    if (isLive) return;
    if (selectedIndex === 0) {
      onSelect(null);
      return;
    }
    onSelect(selectedIndex! - 1);
  };

  const handleTrackClick = (e: MouseEvent<HTMLDivElement>) => {
    if (!trackRef.current || releaseCount === 0) return;
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const clamped = clamp(ratio, 0, 1);
    if (clamped >= 0.985) {
      onSelect(null);
      return;
    }
    const idx = Math.round((1 - clamped) * oldestIndex);
    onSelect(clamp(idx, 0, oldestIndex));
  };

  if (releaseCount === 0) return null;

  const tickIndices = useMemo(() => {
    const tickCount = Math.min(releaseCount, 20);
    if (tickCount <= 1) return [0];
    return Array.from({ length: tickCount }, (_, i) =>
      Math.round((i / (tickCount - 1)) * oldestIndex),
    );
  }, [oldestIndex, releaseCount]);

  const selectedYear = isLive ? newestYear : (current?.date.slice(0, 4) ?? newestYear);

  return (
    <div className="absolute bottom-4 left-1/2 z-20 w-[min(92vw,560px)] -translate-x-1/2 select-none">
      <div className="rounded-2xl border border-white/15 bg-black/78 px-3 py-3 shadow-2xl backdrop-blur-md">
        <div className="mb-2 flex items-center justify-between gap-2 text-[10px] uppercase tracking-[0.18em] text-white/45">
          <span>{oldestYear}</span>
          <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] tracking-[0.14em] text-white/70">
            {selectedYear}
          </span>
          <span>{newestYear}</span>
        </div>

        <div className="mb-2 flex items-center gap-2">
          <button
            onClick={goOlder}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white transition hover:border-white/25 hover:bg-white/10 active:scale-95"
            title="Older release"
            aria-label="Older release"
          >
            <span className="text-lg leading-none">⏮</span>
          </button>

          <div className="min-w-0 flex-1">
            <div
              ref={trackRef}
              onClick={handleTrackClick}
              className="relative h-3 cursor-pointer rounded-full bg-white/10"
              role="slider"
              aria-label="Wayback imagery timeline"
              aria-valuemin={1}
              aria-valuemax={releaseCount}
              aria-valuenow={isLive ? releaseCount : selectedIndex! + 1}
            >
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-sky-400 via-cyan-300 to-emerald-300 opacity-80"
                style={{ width: `${position}%` }}
              />

              {tickIndices.map((i) => {
                const tickPct = ((oldestIndex - i) / (oldestIndex || 1)) * 100;
                return (
                  <div
                    key={i}
                    className="absolute top-1/2 h-2 -translate-y-1/2 border-l border-white/20"
                    style={{ left: `${tickPct}%` }}
                  />
                );
              })}

              <div
                className="absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border border-white/70 bg-white shadow-[0_0_0_6px_rgba(125,211,252,0.16)] transition-transform"
                style={{ left: `calc(${position}% - 8px)` }}
              />
            </div>
          </div>

          <button
            onClick={goNewer}
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white transition hover:border-white/25 hover:bg-white/10 active:scale-95 disabled:opacity-35 disabled:hover:bg-white/5"
            title={isLive ? 'Live imagery' : selectedIndex === 0 ? 'Return to live imagery' : 'Newer release'}
            aria-label={isLive ? 'Live imagery' : selectedIndex === 0 ? 'Return to live imagery' : 'Newer release'}
            disabled={isLive}
          >
            <span className="text-lg leading-none">⏭</span>
          </button>
        </div>

      </div>
    </div>
  );
}
