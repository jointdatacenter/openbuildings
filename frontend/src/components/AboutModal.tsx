import { useEffect } from 'react';

interface AboutModalProps {
  open: boolean;
  onClose: () => void;
}

export function AboutModal({ open, onClose }: AboutModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 bg-black/50 z-30 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white/95 backdrop-blur rounded-lg shadow-xl p-6 max-w-md w-[90vw] text-gray-800 relative"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-3 text-gray-400 hover:text-gray-700 transition text-lg leading-none"
        >
          ✕
        </button>

        <h2 className="font-semibold text-lg mb-3 pr-6">About Open Buildings Explorer</h2>

        <div className="text-sm text-gray-700 space-y-3 leading-relaxed">
          <p>
            A building footprint explorer developed by the{' '}
            <a
              href="https://www.jointdatacenter.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-gray-900 underline decoration-gray-300 underline-offset-2 hover:decoration-gray-700"
            >
              World Bank-UNHCR Joint Data Center on Forced Displacement
            </a>
            . Select an UNHCR camp (polygons only) or upload an area of interest, then query building geometries and statistics from{' '}
            <a
              href="https://docs.overturemaps.org/guides/buildings/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-gray-900 underline decoration-gray-300 underline-offset-2 hover:decoration-gray-700"
            >
              Overture Maps
            </a>
            {' '}and{' '}
            <a
              href="https://www.openbuildingmap.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-gray-900 underline decoration-gray-300 underline-offset-2 hover:decoration-gray-700"
            >
              OpenBuildingMap (OBM)
            </a>
            .
          </p>
          <p>
            Coverage, height, and occupancy vary by region and source. Treat figures as indicative, not authoritative.
          </p>
        </div>

        <div className="mt-5 pt-4 border-t border-gray-200 flex items-center justify-between gap-4 text-sm">
          <a
            href="https://github.com/jointdatacenter/openbuildings/blob/main/docs/FAQ.md"
            target="_blank"
            rel="noopener noreferrer"
            className="text-gray-700 hover:text-gray-900 underline decoration-gray-300 underline-offset-2 hover:decoration-gray-700"
          >
            Read the FAQ ↗
          </a>
          <a
            href="https://github.com/jointdatacenter/openbuildings"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 transition"
          >
            <svg height="16" width="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
            </svg>
            View source on GitHub
          </a>
        </div>
      </div>
    </div>
  );
}
