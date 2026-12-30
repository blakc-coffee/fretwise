// Sends solves to the worker, drops stale replies, and falls back to the main thread without one.
import { solveFingering, type InputNote, type Options, type Solution } from './fingeringDp.ts';

export type SolveReply = { solution: Solution; ms: number; engine: 'worker' | 'main' } | { error: string };

let worker: Worker | null = null;
let busy = false;
let unavailable = false;
let latest = 0;

function onMain(notes: InputNote[], options: Options): SolveReply {
  try {
    const started = performance.now();
    const solution = solveFingering(notes, options);
    return { solution, ms: performance.now() - started, engine: 'main' };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Calls `done` once, unless the returned cancel function runs first. */
export function startSolve(notes: InputNote[], options: Options, done: (reply: SolveReply) => void): () => void {
  const id = ++latest;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (reply: SolveReply) => {
    if (!cancelled && id === latest) done(reply);
  };
  const fallBack = () => {
    unavailable = true;
    worker?.terminate();
    worker = null;
    busy = false;
    // Deferred so "solving" can paint first.
    timer = setTimeout(() => finish(onMain(notes, options)), 0);
  };

  if (unavailable || typeof Worker === 'undefined') fallBack();
  else {
    try {
      // The search is synchronous, so the only way to stop a superseded one is to end its worker.
      if (busy) {
        worker?.terminate();
        worker = null;
      }
      worker ??= new Worker(new URL('./solver.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => {
        if (e.data.id !== id) return;
        busy = false;
        const { solution, ms, error } = e.data;
        finish(error ? { error } : { solution, ms, engine: 'worker' });
      };
      worker.onerror = fallBack;
      busy = true;
      worker.postMessage({ id, notes, options });
    } catch {
      fallBack();
    }
  }
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
