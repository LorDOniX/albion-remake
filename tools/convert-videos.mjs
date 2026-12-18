#!/usr/bin/env node
// Converts Albion's original VIDEO/*.SMK Smacker videos (INTRO.SMK, CREDITS.SMK, OUTRO.SMK) into browser-ready MP4s
// in videos/{intro,credits,ending}.mp4 using ffmpeg.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const srcArg = args.find(a => a.startsWith('--src='))?.slice(6);
const outArg = args.find(a => a.startsWith('--out='))?.slice(6);

const srcDir = resolve(srcArg ?? 'original-game-czech-language/VIDEO');
const outDir = resolve(outArg ?? 'videos');

const MAPPING = [
  { candidates: ['INTRO.SMK', 'intro.smk'], target: 'intro.mp4' },
  { candidates: ['CREDITS.SMK', 'credits.smk'], target: 'credits.mp4' },
  { candidates: ['OUTRO.SMK', 'ENDING.SMK', 'outro.smk', 'ending.smk'], target: 'ending.mp4' },
];

if (!existsSync(srcDir)) {
  console.error(`Source VIDEO directory not found: ${srcDir}`);
  console.error('Usage: node tools/convert-videos.mjs [--src=path/to/VIDEO] [--out=videos] [--dry-run]');
  process.exit(1);
}

try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  console.error('ffmpeg was not found in PATH. Install it (e.g. brew install ffmpeg) and run again.');
  process.exit(1);
}

const existing = new Set(readdirSync(srcDir));
const jobs = [];
for (const entry of MAPPING) {
  const match = entry.candidates.find(name => existing.has(name));
  if (match) jobs.push({ input: join(srcDir, match), output: join(outDir, entry.target) });
}

if (!jobs.length) {
  console.log(`No matching .SMK videos found in ${srcDir}.`);
  process.exit(0);
}

if (!dryRun) mkdirSync(outDir, { recursive: true });

for (const job of jobs) {
  const ffArgs = [
    '-y', '-i', job.input,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'medium',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
    job.output,
  ];
  console.log(`${dryRun ? '[dry-run] ' : ''}ffmpeg ${ffArgs.join(' ')}`);
  if (!dryRun) execFileSync('ffmpeg', ffArgs, { stdio: 'inherit' });
}
console.log(dryRun ? `Dry-run complete (${jobs.length} video(s) ready).` : `Converted ${jobs.length} video(s) into ${outDir}.`);
