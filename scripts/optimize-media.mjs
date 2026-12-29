#!/usr/bin/env node
// Shrinks heavy CMS uploads in the built site (_site/), never in the repo.
//
// Editors upload whatever the camera produced: 30 MB preview clips, 2500px
// portraits, all shown a few hundred pixels wide. This re-encodes them in
// place, under the same file names, so content/*.json needs no changes and
// future uploads are covered too. The originals in Assets/uploads stay as
// they are.
//
// Needs ffmpeg. Without it, or if a file fails, the original is deployed.
// Run after inject-og.mjs (which creates _site/).

import { execFile, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const DIR = join(process.cwd(), "_site/Assets/uploads");
const MB = 1024 * 1024;

// Longest edge at most n, never enlarged.
const fit = (n) => `scale=w='min(${n},iw)':h='min(${n},ih)':force_original_aspect_ratio=decrease`;

const VIDEO = {
  minSize: 4 * MB, // smaller clips (the hero) are already web-sized
  // -an: every video on the site plays muted. faststart: the first frame
  // shows without fetching the end of the file.
  args: ["-map", "0:v:0", "-an", "-vf", `${fit(1280)}:force_divisible_by=2,fps=25`,
    "-c:v", "libx264", "-preset", "medium", "-crf", "27", "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
};
const JPEG = { minSize: 0.15 * MB, args: ["-vf", fit(1600), "-q:v", "5"] };
const PNG = { minSize: 0.3 * MB, args: ["-vf", fit(800)] };
const RULES = { ".mp4": VIDEO, ".jpg": JPEG, ".jpeg": JPEG, ".png": PNG };

// Phone photos can be stored sideways with an EXIF "rotate me" flag. Whether
// ffmpeg honours it depends on its version, so those are left alone.
function isRotated(file) {
  const buf = readFileSync(file).subarray(0, 128 * 1024);
  const exif = buf.indexOf("Exif\0\0", 0, "latin1");
  if (exif < 0) return false;
  const tiff = buf.subarray(exif + 6);
  const le = tiff.toString("latin1", 0, 2) === "II";
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const ifd = le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let i = 0, n = u16(ifd); i < n; i++) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) === 0x0112) return u16(entry + 8) !== 1;
  }
  return false;
}

async function optimize(name) {
  const ext = extname(name).toLowerCase();
  const rule = RULES[ext];
  const file = join(DIR, name);
  if (!rule || statSync(file).size < rule.minSize) return;

  const tmp = join(DIR, `.tmp-${name}`);
  const before = statSync(file).size;
  try {
    if (rule === JPEG && isRotated(file)) return;
    await run("ffmpeg", ["-v", "error", "-y", "-i", file, ...rule.args, tmp]);
    const after = statSync(tmp).size;
    if (after > 0 && after < before * 0.9) {
      renameSync(tmp, file);
      console.log(`${name}: ${(before / MB).toFixed(2)} -> ${(after / MB).toFixed(2)} MB`);
    }
  } catch (err) {
    console.warn(`keep original ${name}: ${String(err.stderr || err.message).trim()}`);
  } finally {
    rmSync(tmp, { force: true });
  }
}

if (!existsSync(DIR)) {
  console.warn("optimize-media: _site/Assets/uploads not found, run inject-og.mjs first");
} else if (spawnSync("ffmpeg", ["-version"]).error) {
  console.warn("optimize-media: ffmpeg not installed, deploying original files");
} else {
  const queue = readdirSync(DIR);
  // ffmpeg is multi-threaded itself, so a few at a time is enough.
  const workers = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  await Promise.all(Array.from({ length: workers }, async () => {
    while (queue.length) await optimize(queue.shift());
  }));
}
