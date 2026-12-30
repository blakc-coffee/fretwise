// Runs the fingering search off the main thread. One request at a time; solverClient.ts cancels by terminating.
import { solveFingering, type InputNote, type Options } from './fingeringDp.ts';

self.onmessage = (e: MessageEvent<{ id: number; notes: InputNote[]; options: Options }>) => {
  const { id, notes, options } = e.data;
  try {
    const started = performance.now();
    const solution = solveFingering(notes, options);
    self.postMessage({ id, solution, ms: performance.now() - started });
  } catch (err) {
    self.postMessage({ id, error: (err as Error).message });
  }
};
