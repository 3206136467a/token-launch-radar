// Token Launch Radar entrypoint (Node 22+, standard library only).
//
// Reads /input/snapshot.json (or --input <path|dir>), scores pre-token protocols using lib/model.ts,
// writes /output/board.json and /output/data.js, copies dashboard/ and screenshots/ to /output,
// and writes /output/dossier.json via vendor/makefun-board.ts.
//
// Local run:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const IMAGE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function readFlag(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const prefix = `--${name}=`;
  const eq = process.argv.find((a) => a.startsWith(prefix));
  return eq !== undefined ? eq.slice(prefix.length) : fallback;
}

function copyDirectoryFiles(srcDir: string, dstDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  mkdirSync(dstDir, { recursive: true });
  const names = readdirSync(srcDir).filter((n) => !n.startsWith('.')).sort();
  const copied: string[] = [];
  for (const name of names) {
    const srcPath = join(srcDir, name);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, join(dstDir, name));
    copied.push(name);
  }
  return copied;
}

function run(): void {
  const inputArg = readFlag('input', '/input');
  const snapshotPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  if (!existsSync(snapshotPath)) {
    process.stderr.write(`token-radar: missing snapshot at ${snapshotPath}\n`);
    process.exit(2);
  }

  const outDir = readFlag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
  const { board, radar } = buildRadar(snapshot);

  const issue = boardIssue(board, snapshot);
  if (issue !== null) {
    process.stderr.write(`token-radar: board failed gate validation: ${issue}\n`);
    process.exit(1);
  }

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(outDir, 'data.js'), dataScript(radar));

  const dashFiles = copyDirectoryFiles(join(ROOT_DIR, 'dashboard'), join(outDir, 'dashboard'));
  const shotFiles = copyDirectoryFiles(join(ROOT_DIR, 'screenshots'), join(outDir, 'screenshots'));

  if (shotFiles.length < 3 || shotFiles.length > SCREENSHOT_CAPS.max) {
    process.stderr.write(`token-radar: expected 3-4 screenshots, found ${shotFiles.length}\n`);
    process.exit(1);
  }
  for (const name of shotFiles) {
    if (!IMAGE_NAME_RE.test(name)) {
      process.stderr.write(`token-radar: invalid screenshot filename ${name}\n`);
      process.exit(1);
    }
  }

  const dossierBytes = buildDossier(outDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: DASHBOARD_CAPS,
  });
  writeFileSync(join(outDir, 'dossier.json'), dossierBytes);

  process.stdout.write(
    `token-radar: scored ${board.length} rows (${radar.watchlist_covered}/${radar.watchlist_size} watchlist + ${radar.early_size} early, ${radar.live_size} live benchmarks set aside)\n` +
      `token-radar: rank #1 ${board[0]!.name} (${board[0]!.slug}) -> $${board[0]!.implied_value_usd.toLocaleString('en-US')}\n` +
      `token-radar: wrote board.json, data.js, dashboard (${dashFiles.length} files), screenshots (${shotFiles.length} images), dossier.json (${dossierBytes.length} bytes)\n`,
  );
}

run();
