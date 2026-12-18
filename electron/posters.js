// A picture for every render: one frame of the video, made once with ffmpeg and kept in the app's own folder
// (<app data>/posters/). The Renders page, the editor's side panel and the chat show it.
//
// Films often start on black, so the first frame is a poor picture. Three moments are tried (20 %, 45 % and 70 %
// of the way in) and the one with the most in it is kept: of pictures saved the same way, the fullest one makes
// the largest file. A changed video (another date or size) gets a new picture.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { log } from "./log.js";
import { projectsRoot, userData } from "./paths.js";
import { childEnv, which } from "./proc.js";

const VIDEO = /\.(mp4|mov|webm|m4v)$/i;
const KEEP = 600; // pictures kept; the oldest go first
export const postersDir = () => userData("posters");

const inside = (root, p) => {
  const rel = path.relative(root, p);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
};

const ffmpegRun = (ffmpeg, args) =>
  new Promise((resolve) => {
    let err = "";
    const c = spawn(ffmpeg, args, { env: childEnv(), windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    c.stderr.on("data", (d) => (err.length < 20000 ? (err += d) : null));
    c.on("close", (code) => resolve({ code, err }));
    c.on("error", () => resolve({ code: -1, err }));
  });

/** How long a video is, in seconds (ffmpeg says so when asked to open it). */
const lengthOf = async (ffmpeg, file) => {
  const { err } = await ffmpegRun(ffmpeg, ["-hide_banner", "-i", file]);
  const m = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
};

// two at a time: opening the Renders page with many videos must not start dozens of ffmpegs
let running = 0;
const waiting = [];
const turn = async (fn) => {
  if (running >= 2) await new Promise((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
};

const prune = () => {
  try {
    const files = fs.readdirSync(postersDir()).map((n) => ({ n, at: fs.statSync(path.join(postersDir(), n)).mtimeMs }));
    if (files.length <= KEEP) return;
    files.sort((a, b) => a.at - b.at);
    for (const f of files.slice(0, files.length - KEEP)) fs.rmSync(path.join(postersDir(), f.n), { force: true });
  } catch {}
};

const pending = new Map(); // key → promise
/**
 * The picture for a video inside the projects folder. Resolves its path, or null when there is none
 * (not a video, not in the projects folder, or ffmpeg is missing).
 */
export const posterOf = async (file, seconds = 0) => {
  if (typeof file !== "string" || !VIDEO.test(file) || !inside(projectsRoot(), file)) return null;
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const key = createHash("sha1").update(`${file}|${st.mtimeMs}|${st.size}`).digest("hex").slice(0, 20);
  const out = path.join(postersDir(), `${key}.jpg`);
  if (fs.existsSync(out)) return out;
  if (pending.has(key)) return pending.get(key);
  const job = turn(async () => {
    const ffmpeg = which("ffmpeg");
    if (!ffmpeg) return null;
    fs.mkdirSync(postersDir(), { recursive: true });
    const length = seconds > 0 ? seconds : await lengthOf(ffmpeg, file);
    const moments = length > 1 ? [0.2, 0.45, 0.7].map((s) => +(s * length).toFixed(2)) : [0];
    let best = null;
    for (const [i, at] of moments.entries()) {
      const tmp = path.join(postersDir(), `${key}.${i}.tmp.jpg`);
      const r = await ffmpegRun(ffmpeg, ["-v", "error", "-y", "-ss", String(at), "-i", file, "-frames:v", "1", "-vf", "scale=720:-2", "-q:v", "4", tmp]);
      let size = 0;
      try {
        size = r.code === 0 ? fs.statSync(tmp).size : 0;
      } catch {}
      if (size && (!best || size > best.size)) {
        if (best) fs.rmSync(best.tmp, { force: true });
        best = { tmp, size };
      } else fs.rmSync(tmp, { force: true });
    }
    if (!best) {
      log(`posters: no picture could be made of ${path.basename(file)}`);
      return null;
    }
    fs.renameSync(best.tmp, out);
    prune();
    return out;
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
};
