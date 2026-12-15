import { useEffect, useRef, useState } from 'react';

interface FetchProgressProps {
  completedSteps: string[];
  activeStep: string | null;
}

export function FetchProgress({ completedSteps, activeStep }: FetchProgressProps) {
  const [elapsed, setElapsed] = useState(0);
  const startTimeRef = useRef<number>(Date.now());
  const wasActiveRef = useRef(false);

  useEffect(() => {
    if (activeStep && !wasActiveRef.current) {
      startTimeRef.current = Date.now();
      setElapsed(0);
    }
    wasActiveRef.current = !!activeStep;
  }, [activeStep]);

  useEffect(() => {
    if (!activeStep) return;
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000)), 500);
    return () => clearInterval(id);
  }, [activeStep]);

  if (!activeStep && completedSteps.length === 0) return null;

  return (
    <div className="absolute top-4 left-2 right-2 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-20 bg-gray-950/92 backdrop-blur text-white rounded-lg shadow-xl px-4 py-3 sm:min-w-96 max-w-xl font-mono text-xs border border-gray-700">
      {completedSteps.map((step) => (
        <div key={step} className="flex items-center gap-2 text-green-400 mb-1.5">
          <span className="shrink-0">✓</span>
          <span>{step}</span>
        </div>
      ))}
      {activeStep && (
        <div className="flex items-center gap-2 text-amber-300">
          <Spinner />
          <span>{activeStep}</span>
          {elapsed > 0 && (
            <span className="ml-auto text-gray-500 shrink-0">{elapsed}s</span>
          )}
        </div>
      )}
      {activeStep && <ProgressBar />}
    </div>
  );
}

function ProgressBar() {
  return (
    <div className="mt-2 h-0.5 bg-white/10 rounded overflow-hidden">
      <div
        className="h-full bg-amber-400/60 rounded"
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

function Spinner() {
  const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setFrame(f => (f + 1) % frames.length), 80);
    return () => clearInterval(id);
  }, []);
  return <span className="shrink-0">{frames[frame]}</span>;
}
