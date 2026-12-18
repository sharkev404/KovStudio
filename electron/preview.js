// Live preview.
// A small web server on this computer only (127.0.0.1, random port, random path token) serves:
//   /<token>/ws/<style>/…        the style's workspace files (the film's HyperFrames composition and its assets)
//   /<token>/player/<project>    a page that plays that composition in the open-source HyperFrames player
//   /<token>/file?p=…            a picture or video from the projects folder, for the chat and the Renders page
// A watcher per open project rebuilds the film's composition when Claude changes a file, then tells the editor.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import readline from "node:readline";
import { log } from "./log.js";
import { APP_ROOT, IS_WIN, projectsRoot, resource } from "./paths.js";
import { postersDir } from "./posters.js";
import { childEnv, run, which } from "./proc.js";
import { TASKKILL } from "./win.js";
import { getProject, projectPaths, refreshProject } from "./projects.js";
import { getStyle, userStylesDir, workspaceOf } from "./styles.js";

const TOKEN = randomBytes(12).toString("hex");
let server = null;
let port = 0;
let emit = () => {};
export const setPreviewEmitter = (fn) => {
  emit = fn;
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

const inside = (root, p) => {
  const r = path.resolve(root);
  const f = path.resolve(p);
  return f === r || f.startsWith(r + path.sep);
};

const sendFile = (req, res, file) => {
  let st;
  try {
    st = fs.statSync(file);
    if (!st.isFile()) throw new Error("not a file");
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    return res.end("Not found");
  }
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const head = { "content-type": type, "cache-control": "no-store", "accept-ranges": "bytes", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) {
      res.writeHead(416, { "content-range": `bytes */${st.size}` });
      return res.end();
    }
    res.writeHead(206, { ...head, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...head, "content-length": st.size });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
};

const playerLib = () => {
  const candidates = [resource("node_modules", "@hyperframes", "player", "dist", "hyperframes-player.global.js"), path.join(APP_ROOT, "node_modules", "@hyperframes", "player", "dist", "hyperframes-player.global.js")];
  return candidates.find((p) => fs.existsSync(p));
};

const watchers = new Map(); // projectId → { child, state, page }

/** A film with a voice-over is previewed with it. */
const usesVoice = (project) => !!projectPaths(project).info?.hasVoice;

/** The page the kit last built for this project (a path inside the workspace), or null before the first build. */
const compositionPath = (project) => watchers.get(project.id)?.page || null;

const HF_DIST = ["node_modules", "hyperframes", "dist"];
const RUNTIME_FILE = "hyperframe.runtime.iife.js";
const PLAYER_FILE = "hyperframes-player.global.js";

const playerPage = (project) => {
  const ws = `../ws/${encodeURIComponent(project.styleId)}`;
  const page = compositionPath(project);
  if (!page) return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000}</style></head><body></body></html>`;
  const src = `${ws}/${page.split("/").map(encodeURIComponent).join("/")}`;
  // the player that ships with the style's own HyperFrames, so player, runtime and renderer are one version
  const own = fs.existsSync(path.join(projectPaths(project).workspace, ...HF_DIST, PLAYER_FILE));
  const lib = own ? `${ws}/${HF_DIST.join("/")}/${PLAYER_FILE}` : "../lib/player.js";
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Preview</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}hyperframes-player{display:block;width:100%;height:100%}</style>
<script src="${lib}"></script></head>
<body><hyperframes-player id="p" src="${src}?v=${Date.now()}" disable-fullscreen disable-click-to-play no-load-timeout></hyperframes-player>
<script>
  const p = document.getElementById("p");
  const state = () => ({ time: p.currentTime || 0, duration: p.duration || 0, paused: p.paused !== false, ready: !!p.ready, width: p.compositionWidth || 1920, height: p.compositionHeight || 1080 });
  const post = (type, extra) => parent.postMessage({ source: "ras-player", type, ...state(), ...(extra || {}) }, "*");
  for (const ev of ["ready", "timeupdate", "play", "pause", "ended", "durationchange", "assetsready", "painted"]) p.addEventListener(ev, () => post(ev));
  p.addEventListener("error", (e) => post("error", { message: (e.detail && e.detail.message) || "The preview could not load." }));
  addEventListener("message", (e) => {
    const m = e.data || {};
    if (m.target !== "ras-player") return;
    if (m.cmd === "play") p.play();
    else if (m.cmd === "pause") p.pause();
    else if (m.cmd === "seek") p.seek(Math.max(0, Number(m.time) || 0), { keepPlaying: !!m.keepPlaying });
    else if (m.cmd === "mute") p.muted = !!m.muted;
    else if (m.cmd === "rate") p.playbackRate = Number(m.rate) || 1;
    else if (m.cmd === "state") post("state");
  });
  post("loading");
</script></body></html>`;
};

/**
 * A film's composition page, served the way HyperFrames' own player server serves it: with the HyperFrames
 * runtime script added to the page. Without it the player has nothing to drive.
 */
const sendComposition = (req, res, file, styleId, root) => {
  let html;
  try {
    html = fs.readFileSync(file, "utf8");
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    return res.end("Not found");
  }
  const runtime = path.join(root, ...HF_DIST, RUNTIME_FILE);
  // A style that is a plain HyperFrames project loads GSAP the way HyperFrames scaffolds it: from a public CDN.
  // HyperFrames carries the same file inside its own package (it renders from that copy), so the preview takes it
  // from there too: the picture then moves without the internet, and in step with the export.
  html = html.replace(/https:\/\/cdn\.jsdelivr\.net\/(npm\/gsap@[0-9][0-9A-Za-z.\-]*\/dist\/[A-Za-z0-9.\-]+\.js)/g, (m, rest) => (fs.existsSync(path.join(root, ...HF_DIST, "vendor", ...rest.split("/"))) ? `/${TOKEN}/ws/${encodeURIComponent(styleId)}/${HF_DIST.join("/")}/vendor/${rest}` : m));
  // The runtime goes into a page, never into a scene file of one (a <template> the page loads by itself).
  const fragment = /^\s*(<!--[\s\S]*?-->\s*)*<template[\s>]/i.test(html);
  if (!fragment && html.includes("data-composition-id") && !html.includes(RUNTIME_FILE) && fs.existsSync(runtime)) {
    const tag = `<meta name="hyperframes-preview-for-another-site"><script src="/${TOKEN}/ws/${encodeURIComponent(styleId)}/${HF_DIST.join("/")}/${RUNTIME_FILE}"></script>`;
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`) : `${tag}\n${html}`;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(req.method === "HEAD" ? undefined : html);
};

const handle = (req, res) => {
  let url;
  try {
    url = new URL(req.url, "http://127.0.0.1");
  } catch {
    res.writeHead(400);
    return res.end();
  }
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== TOKEN || !["GET", "HEAD"].includes(req.method)) {
    res.writeHead(403, { "content-type": "text/plain" });
    return res.end("Forbidden");
  }
  const kind = parts[1];
  if (kind === "lib" && parts[2] === "player.js") {
    const lib = playerLib();
    return lib ? sendFile(req, res, lib) : (res.writeHead(404), res.end());
  }
  if (kind === "player") {
    const project = getProject(parts[2]);
    if (!project) return res.writeHead(404), res.end("Unknown project");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(playerPage(project));
  }
  if (kind === "ws") {
    const style = getStyle(parts[2]);
    if (!style) return res.writeHead(404), res.end();
    const root = workspaceOf(style);
    const file = path.join(root, ...parts.slice(3));
    if (!inside(root, file)) return res.writeHead(403), res.end();
    if (/\.html?$/i.test(file)) return sendComposition(req, res, file, parts[2], root);
    return sendFile(req, res, file);
  }
  if (kind === "file") {
    const p = url.searchParams.get("p") || "";
    if (!(inside(projectsRoot(), p) || inside(resource("styles"), p) || inside(userStylesDir(), p) || inside(postersDir(), p))) return res.writeHead(403), res.end();
    return sendFile(req, res, p);
  }
  res.writeHead(404);
  res.end();
};

export const startPreviewServer = () =>
  new Promise((resolve, reject) => {
    if (server) return resolve(base());
    server = http.createServer(handle);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      port = server.address().port;
      log(`preview server on 127.0.0.1:${port}`);
      resolve(base());
    });
  });

export const base = () => `http://127.0.0.1:${port}/${TOKEN}`;
export const fileUrl = (p) => `${base()}/file?p=${encodeURIComponent(p)}`;
export const playerUrl = (projectId) => `${base()}/player/${projectId}`;

// ── building and watching a film's composition ────────────────────────────────────────────────────────────────

const bridgeArgs = (project, style, extra = []) => [style.bridge, "preview", project.film, ...(usesVoice(project) ? ["--voice"] : []), ...extra];

/** Build the film's page once (used when no watcher is running). */
export const buildOnce = async (projectId) => {
  const project = getProject(projectId);
  if (!project) throw new Error("This project no longer exists.");
  const style = getStyle(project.styleId);
  const node = which("node");
  if (!node || !style) return { ok: false, error: !node ? "Node.js is missing." : "This style is not installed." };
  const { workspace } = projectPaths(project);
  const r = await run(node, bridgeArgs(project, style), { cwd: workspace });
  return r.code === 0 ? { ok: true } : { ok: false, error: r.lines.filter((l) => l.trim()).slice(-6).join("\n") };
};

/**
 * A line a kit prints while it builds a preview, as something to show: { text, pct, done, total }.
 * Lines that are not for people (a stack trace, a path, a long dump) give null.
 */
const buildProgress = (line) => {
  const text = String(line).replace(/^[\s✓·•*-]+/, "").trim();
  if (!text || text.length > 140 || /^(at |Error|Traceback|node:|file:|\{|\[|\(|\/|[A-Za-z]:\\)/.test(text)) return null;
  const out = {};
  const pct = text.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  if (pct && Number(pct[1]) <= 100) out.pct = Number(pct[1]);
  const of = text.match(/\b(\d+)\s+of\s+(\d+)\b/i);
  if (of && Number(of[2]) > 0 && Number(of[1]) <= Number(of[2])) {
    out.done = Number(of[1]);
    out.total = Number(of[2]);
    if (out.pct == null) out.pct = Math.round((out.done / out.total) * 100);
  }
  out.text = text.replace(/\s*\(?\d{1,3}(?:\.\d+)?\s*%\)?\s*$/, "").trim() || text;
  return out;
};

/** Start watching a project: the kit rebuilds the film's page on every change and the editor is told. */
export const openPreview = async (projectId) => {
  const project = getProject(projectId);
  if (!project) throw new Error("This project no longer exists.");
  await startPreviewServer();
  await refreshProject(projectId); // so we know whether the film has a voice-over
  const style = getStyle(project.styleId);
  const { workspace } = projectPaths(project);
  const info = () => {
    const w = watchers.get(projectId);
    return { projectId, url: playerUrl(projectId), voice: usesVoice(project), built: !!w?.page, state: w?.state || "idle", error: w?.error || null, progress: w?.state === "building" ? w.progress || null : null };
  };
  if (watchers.has(projectId)) return info();

  const node = which("node");
  if (!node || !style || !fs.existsSync(path.join(workspace, style.bridge))) return { ...info(), state: "unavailable", error: !node ? "Node.js is missing." : "This style is not fully installed. Open Styles and press Repair." };

  const w = { child: null, state: "building", error: null, lines: [], page: null, voice: usesVoice(project), progress: null, told: 0 };
  watchers.set(projectId, w);
  const child = spawn(node, bridgeArgs(project, style, ["--watch"]), { cwd: workspace, env: childEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  w.child = child;
  const onLine = (line) => {
    const text = line.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trim();
    if (!text) return;
    w.lines.push(text);
    if (w.lines.length > 30) w.lines.shift();
    const built = text.match(/^✓ built\s+(.+)$/);
    if (built) {
      const page = built[1].trim().split(/[\\/]+/).join("/");
      if (inside(workspace, path.join(workspace, page))) w.page = page;
      w.state = "ready";
      w.error = null;
      w.progress = null;
      emit({ projectId, type: "rebuilt", at: Date.now() });
    } else if (text.startsWith("✗")) {
      w.state = "error";
      w.error = text.replace(/^✗\s*/, "");
      emit({ projectId, type: "error", error: w.error });
    } else if (text.startsWith("→")) {
      w.state = "building";
      w.progress = null;
      emit({ projectId, type: "building" });
    } else if (w.state === "building") {
      // what the kit says while it builds ("47 of 187 preview frames (25%)") is shown on the loading screen
      const p = buildProgress(text);
      if (!p) return;
      w.progress = { ...(w.progress || {}), ...p };
      const now = Date.now();
      if (now - w.told < 200 && p.pct == null) return; // a chatty kit does not flood the editor
      w.told = now;
      emit({ projectId, type: "progress", progress: w.progress });
    }
  };
  readline.createInterface({ input: child.stdout }).on("line", onLine);
  readline.createInterface({ input: child.stderr }).on("line", onLine);
  child.on("close", (code) => {
    if (watchers.get(projectId) === w) watchers.delete(projectId);
    if (code && !w.killed) {
      emit({ projectId, type: "error", error: w.error || w.lines.slice(-4).join("\n") || "The preview stopped." });
      log(`preview watcher for ${project.film} ended with code ${code}`);
    }
  });
  return info();
};

export const closePreview = (projectId) => {
  const w = watchers.get(projectId);
  if (!w) return false;
  w.killed = true;
  watchers.delete(projectId);
  try {
    if (IS_WIN) spawn(TASKKILL, ["/pid", String(w.child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else w.child.kill("SIGTERM");
  } catch {}
  return true;
};

// ── the timeline: what the built page plays, and when ─────────────────────────────────────────────────────────
// A built page is a HyperFrames composition: the film itself and the sounds under it are elements that carry
// their start and length (data-start, data-duration). The editor's timeline shows exactly those, the way
// HyperFrames' own timeline does, plus a picture of each sound (its loudness over time).
const soundPictures = new Map(); // file + date + size → { seconds, peaks }
const pictureOfSound = async (file) => {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const key = `${file}|${st.mtimeMs}|${st.size}`;
  if (soundPictures.has(key)) return soundPictures.get(key);
  const ffmpeg = which("ffmpeg");
  if (!ffmpeg) return null;
  // mono, 2,000 samples a second: small enough to read whole, fine enough for a picture of the sound
  const chunks = [];
  await new Promise((resolve) => {
    const c = spawn(ffmpeg, ["-v", "error", "-i", file, "-ac", "1", "-ar", "2000", "-f", "s16le", "-"], { env: childEnv(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    c.stdout.on("data", (d) => chunks.push(d));
    c.on("close", resolve);
    c.on("error", resolve);
  });
  const buf = Buffer.concat(chunks);
  const n = Math.floor(buf.length / 2);
  if (!n) return null;
  const seconds = n / 2000;
  const buckets = Math.min(3000, Math.max(100, Math.round(seconds * 40)));
  const peaks = new Array(buckets).fill(0);
  for (let i = 0; i < n; i++) {
    const v = Math.abs(buf.readInt16LE(i * 2)) / 32768;
    const b = Math.min(buckets - 1, Math.floor((i / n) * buckets));
    if (v > peaks[b]) peaks[b] = v;
  }
  const out = { seconds, peaks: peaks.map((v) => Math.round(v * 100) / 100) };
  if (soundPictures.size > 40) soundPictures.delete(soundPictures.keys().next().value);
  soundPictures.set(key, out);
  return out;
};

const SOUND_NAMES = [
  [/voice|vo\b|narrat|speech/i, "voice", "Voice"],
  [/music|score|bed/i, "music", "Music"],
  [/ambien|drone|room/i, "ambience", "Ambience"],
  [/sfx|effect|fx|cue/i, "effects", "Effects"],
];

/** What the project's built page plays: { duration, fps, clips: [{ id, kind, label, start, duration, peaks }] }. */
export const previewTimeline = async (projectId) => {
  const project = getProject(projectId);
  const w = watchers.get(projectId);
  if (!project || !w?.page) return { duration: 0, fps: 0, clips: [] };
  const { workspace, info } = projectPaths(project);
  const file = path.join(workspace, w.page);
  let html = "";
  try {
    html = fs.readFileSync(file, "utf8");
  } catch {
    return { duration: 0, fps: 0, clips: [] };
  }
  const clips = [];
  let duration = 0;
  let fps = 0;
  for (const m of html.matchAll(/<(audio|video|div|section|main|canvas|img)\b([^>]*\bdata-(?:start|composition-id)="[^"]*"[^>]*)>/gi)) {
    const tag = m[1].toLowerCase();
    const attr = (name) => m[2].match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
    const start = Number(attr("data-start")) || 0;
    const length = Number(attr("data-duration")) || 0;
    const id = attr("id") || "";
    if (attr("data-composition-id") !== undefined && tag !== "audio" && tag !== "video") {
      // the film itself
      duration = Math.max(duration, start + length);
      fps = Number(attr("data-fps")) || fps;
      clips.push({ id: id || "film", kind: "picture", label: "Picture", start, duration: length });
      continue;
    }
    if (tag !== "audio" && tag !== "video") continue;
    const src = attr("src");
    const named = SOUND_NAMES.find(([re]) => re.test(`${id} ${src || ""}`));
    const clip = { id: id || tag, kind: tag === "video" ? "picture" : named?.[1] || "sound", label: tag === "video" ? "Picture" : named?.[2] || "Sound", start, duration: length, peaks: null };
    if (tag === "audio" && src && !/^(https?:|data:)/i.test(src)) {
      const target = path.resolve(path.dirname(file), decodeURIComponent(src.split(/[?#]/)[0]));
      if (inside(workspace, target)) {
        const pic = await pictureOfSound(target);
        if (pic) {
          clip.peaks = pic.peaks;
          if (!clip.duration) clip.duration = pic.seconds;
        }
      }
    }
    duration = Math.max(duration, clip.start + clip.duration);
    // one picture row: a page that plays a rendered video (and has no drawn film) shows that video as its picture
    if (clip.kind === "picture" && clips.some((c) => c.kind === "picture")) continue;
    clips.push(clip);
  }
  if (!clips.some((c) => c.kind === "picture")) clips.unshift({ id: "film", kind: "picture", label: "Picture", start: 0, duration: duration || info?.seconds || 0 });
  const order = ["picture", "voice", "effects", "ambience", "music", "sound"];
  clips.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { duration: duration || info?.seconds || 0, fps: fps || info?.fps || 30, clips };
};

/** After Claude worked: if the film gained (or lost) its voice-over, restart its preview so the page plays it. */
export const syncPreviewVoice = async (projectId) => {
  const w = watchers.get(projectId);
  const project = getProject(projectId);
  if (!w || !project || w.voice === usesVoice(project)) return false;
  closePreview(projectId);
  await openPreview(projectId);
  return true;
};

export const closeAllPreviews = () => {
  for (const id of [...watchers.keys()]) closePreview(id);
  server?.close();
  server = null;
};
