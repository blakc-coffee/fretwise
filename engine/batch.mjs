import { runBatch } from './src/batch.ts';

const args = process.argv.slice(2);
const pos: string[] = [];
let minConfidence = 0.7;
let limit: number | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--min-confidence') minConfidence = Number(args[++i]);
  else if (args[i] === '--limit') limit = Number(args[++i]);
  else pos.push(args[i]!);
}
const [sourceDir, outputDir] = pos;
if (!sourceDir || !outputDir) {
  throw new Error('Usage: node batch.mjs <local source folder> <private output folder> [--min-confidence 0.7] [--limit N]');
}
const progress = await runBatch({ sourceDir, outputDir, minConfidence, limit });
console.log(JSON.stringify(progress, null, 2));
