// Grading sandbox entrypoint (Node 22, standard library only).
// The live bot trades from our own machine; in here we only hand the
// bind receipt to the scorer, byte for byte.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const sourceDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(join(sourceDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
} catch (problem) {
  console.error(`could not copy PREDICTED.json: ${(problem as Error).message}`);
  process.exit(1);
}
