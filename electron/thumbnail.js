// Thumbnails: a designed picture made to be clicked, not a frame of the video.
//
// A frame grab is what the app shows beside a render so you can tell one from another (posters.js). A thumbnail
// is a different thing: it is what makes someone click on YouTube, where it is seen at the size of a thumb,
// beside a hundred others, often on a phone. So it is built in the shape the project needs:
//
//   wide     1280 × 720   for a video on YouTube
//   tall     1080 × 1920  for a Short
//
// It is drawn into a canvas in a window nobody sees, and the canvas hands back the finished picture. A canvas
// has no size limit, which matters: a window can never be taller than the screen, and 1920 is taller than most.
// The picture and the font are put into the page as data, so the canvas stays readable to us.
//
// Two things decide how it looks, in this order:
//
//   1. What the person asked for. Words, where the words go, which word is coloured, the colour itself, which
//      moment of the film to use — each one given here wins over anything worked out below. The agent can leave
//      the same wishes in `thumbnail.json` beside the film, which is read when the panel passes nothing.
//   2. The film itself. Asked for nothing, the thumbnail has to look like the video it belongs to, so the
//      picture is one of the film's own stills, the colour is the one the film was made with (the kit writes it
//      down; failing that it is taken from the picture), and the words go wherever the picture is quietest.
import { BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "./log.js";
import { APP_ROOT } from "./paths.js";
import { childEnv, which } from "./proc.js";
import { getProject, projectPaths, projectRenders } from "./projects.js";

const TALL = /vertical|tall|short|9:16/i;
const FONT = path.join(APP_ROOT, "dist", "assets", "inter-latin-wght-normal-Dx4kXJAl.woff2");
const PLACES = ["auto", "left", "right", "top", "bottom"];

const asData = (file, mime) => {
  try {
    return `data:${mime};base64,${fs.readFileSync(file).toString("base64")}`;
  } catch {
    return "";
  }
};

/** One frame out of a video, at its own size. */
const grabFrame = (file, at) =>
  new Promise((resolve) => {
    const ffmpeg = which("ffmpeg");
    if (!ffmpeg) return resolve(null);
    const out = path.join(os.tmpdir(), `kov-frame-${Date.now()}.jpg`);
    const c = spawn(ffmpeg, ["-v", "error", "-y", "-ss", String(at), "-i", file, "-frames:v", "1", "-q:v", "2", out], {
      env: childEnv(),
      windowsHide: true,
      stdio: "ignore",
    });
    c.on("close", (code) => resolve(code === 0 && fs.existsSync(out) ? out : null));
    c.on("error", () => resolve(null));
  });

// ── what the film says about itself ──────────────────────────────────────────────────────────────────────────
// Every kit writes its art direction down somewhere near the film: the 2D explainer keeps a one-line
// `story/film-pal.js` that names the film's accent, others say it in ART.md or in a json of their own. None of
// them agree on where, so the few likely files are read and the first colour called an accent wins. This is why
// a thumbnail made with no instructions still belongs to the video: it is the film's own colour on it.
const COLOUR_FILES = ["story/film-pal.js", "film-pal.js", "ART.md", "STORYBOARD.md", "meta.json", "studio.json", "kit.config.json", "story.js"];
const HEX = /#([0-9a-f]{6})\b/gi;

const filmColour = (dirs) => {
  for (const dir of dirs.filter(Boolean)) {
    for (const rel of COLOUR_FILES) {
      let text = "";
      try {
        text = fs.readFileSync(path.join(dir, rel), "utf8").slice(0, 40000);
      } catch {
        continue;
      }
      // a line that names it outright beats any other colour in the file
      for (const line of text.split(/\r?\n/).slice(0, 80)) {
        if (!/accent|brand|key colour|key color|primary/i.test(line)) continue;
        const named = line.match(/#([0-9a-f]{6})\b/i);
        if (named) return `#${named[1]}`;
      }
      const all = [...text.matchAll(HEX)].map((m) => `#${m[1]}`);
      if (all.length) return all[0];
    }
  }
  return "";
};

// Pictures of the film, best first. The kit's own stills of each shot come first: full size, and with no
// captions burned into them. Then the frames a render left, then the ones the preview drew — a film that has
// never been rendered still has those, and a thumbnail of it should not come out black.
const PICTURE_DIRS = ["sheet", "frames", "preview/frames", "stills"];

const picturesOf = (out) => {
  for (const rel of PICTURE_DIRS) {
    const dir = path.join(out || "", ...rel.split("/"));
    try {
      const found = fs
        .readdirSync(dir)
        .filter((n) => /\.(jpe?g|png)$/i.test(n))
        .sort()
        .map((n) => path.join(dir, n));
      if (found.length) return found;
    } catch {}
  }
  return [];
};

/** Wishes the agent left beside the film, for when the person asked it rather than the panel. */
const wishes = (dirs) => {
  for (const dir of dirs.filter(Boolean)) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, "thumbnail.json"), "utf8"));
      if (j && typeof j === "object") return j;
    } catch {}
  }
  return {};
};

/**
 * The page that draws it. Everything happens in one canvas, and every number below is about being read at the
 * size of a thumb: type that fills the frame, a dark edge around it so it survives any picture behind it, the
 * film's own colour on one word, and the corners YouTube covers left empty.
 */
const page = ({ width, height, tall, pictures, font, title, kicker, accent, place, emphasis }) => `<!doctype html><meta charset="utf-8">
<body style="margin:0;background:#111">
<script>
const W = ${width}, H = ${height}, TALL = ${tall};
const TITLE = ${JSON.stringify(title)}, KICKER = ${JSON.stringify(kicker)}, EMPHASIS = ${JSON.stringify(emphasis)};
const PICTURES = ${JSON.stringify(pictures)}, FONT = ${JSON.stringify(font)};
const ACCENT = ${JSON.stringify(accent)}, PLACE = ${JSON.stringify(place)};

const load = (src) => new Promise((done) => {
  if (!src) return done(null);
  const img = new Image();
  img.onload = () => done(img);
  img.onerror = () => done(null);
  img.src = src;
});

/** A small copy of a picture, to read what is in it without carrying every pixel. */
const readPixels = (img, w = 160) => {
  const h = Math.max(1, Math.round((img.height / img.width) * w));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(img, 0, 0, w, h);
  return { data: x.getImageData(0, 0, w, h).data, w, h };
};

/** How much is going on in a part of a picture: edges first, colour second. A flat wall scores near nothing. */
const busyness = ({ data, w, h }, x0, y0, x1, y1) => {
  let edges = 0, colour = 0, n = 0;
  for (let y = Math.max(1, y0); y < Math.min(h - 1, y1); y++) {
    for (let x = Math.max(1, x0); x < Math.min(w - 1, x1); x++) {
      const i = (y * w + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const right = (y * w + x + 1) * 4, down = ((y + 1) * w + x) * 4;
      edges += Math.abs(r - data[right]) + Math.abs(g - data[right + 1]) + Math.abs(b - data[right + 2]);
      edges += Math.abs(r - data[down]) + Math.abs(g - data[down + 1]) + Math.abs(b - data[down + 2]);
      colour += Math.max(r, g, b) - Math.min(r, g, b);
      n++;
    }
  }
  return n ? { edges: edges / n / 6, colour: colour / n } : { edges: 0, colour: 0 };
};

/** The liveliest colour in a picture, for when the film did not say which one is its own. */
const livelyColour = ({ data, w, h }) => {
  const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const sat = max - min;
    if (sat < 60 || max < 70) continue; // grey and near-black say nothing about a film's colour
    const key = (r >> 5 << 10) | (g >> 5 << 5) | (b >> 5);
    const got = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    got.n++; got.r += r; got.g += g; got.b += b;
    buckets.set(key, got);
  }
  // not the commonest colour but the most telling one: a big dull sky loses to a small vivid sign
  let best = null, bestScore = 0;
  for (const got of buckets.values()) {
    const r = got.r / got.n, g = got.g / got.n, b = got.b / got.n;
    const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    const score = got.n * Math.pow(sat, 1.6);
    if (!best || score > bestScore) { best = got; bestScore = score; }
  }
  if (!best) return "#ffd400"; // nothing colourful in the film: a yellow that always reads
  const to = (v) => Math.min(255, Math.round(v / best.n)).toString(16).padStart(2, "0");
  return "#" + to(best.r) + to(best.g) + to(best.b);
};

/** Lift a colour until it is bright enough to read as type on a dark picture. */
const readable = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return "#ffd400";
  let r = parseInt(m[1].slice(0, 2), 16), g = parseInt(m[1].slice(2, 4), 16), b = parseInt(m[1].slice(4, 6), 16);
  for (let i = 0; i < 24 && 0.299 * r + 0.587 * g + 0.114 * b < 150; i++) {
    r = Math.min(255, Math.round(r * 1.12 + 6));
    g = Math.min(255, Math.round(g * 1.12 + 6));
    b = Math.min(255, Math.round(b * 1.12 + 6));
  }
  const to = (v) => v.toString(16).padStart(2, "0");
  return "#" + to(r) + to(g) + to(b);
};

/** Break the words into lines no wider than the space, and say how tall that comes out. */
const layout = (ctx, words, size, maxWidth) => {
  ctx.font = \`900 \${size}px Thumb, system-ui, sans-serif\`;
  const lines = [];
  let line = [];
  for (const word of words) {
    const next = [...line, word];
    if (ctx.measureText(next.join(" ")).width <= maxWidth || !line.length) line = next;
    else {
      lines.push(line);
      line = [word];
    }
  }
  if (line.length) lines.push(line);
  return { lines, height: lines.length * size * 1.02 };
};

window.draw = async () => {
  if (FONT) {
    const face = new FontFace("Thumb", \`url(\${FONT})\`, { weight: "100 900" });
    await face.load();
    document.fonts.add(face);
  }

  // ── the picture: the one of the film's stills with the most going on in it ──
  const loaded = (await Promise.all(PICTURES.map(load))).filter(Boolean);
  let pic = null, read = null, score = -1;
  for (const img of loaded) {
    const px = readPixels(img);
    const all = busyness(px, 0, 0, px.w, px.h);
    const s = all.edges * 0.7 + all.colour * 0.3;
    if (s > score) { score = s; pic = img; read = px; }
  }

  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");

  ctx.fillStyle = "#101014";
  ctx.fillRect(0, 0, W, H);
  if (pic) {
    // a little more contrast and colour than the film has: a thumbnail is judged next to a hundred others
    ctx.filter = "saturate(1.14) contrast(1.08)";
    const zoom = 1.04; // a touch in, so nothing important sits on the very edge
    const scale = Math.max(W / pic.width, H / pic.height) * zoom;
    const w = pic.width * scale, h = pic.height * scale;
    ctx.drawImage(pic, (W - w) / 2, (H - h) / 2, w, h);
    ctx.filter = "none";
  }

  // ── where the words go: wherever the picture is quietest, unless the person said ──
  let place = PLACE;
  if (place === "auto") {
    if (!read) place = TALL ? "top" : "bottom";
    else if (TALL) {
      const top = busyness(read, 0, 0, read.w, Math.round(read.h * 0.42));
      const bottom = busyness(read, 0, Math.round(read.h * 0.5), read.w, Math.round(read.h * 0.84));
      place = top.edges <= bottom.edges ? "top" : "bottom";
    } else {
      const left = busyness(read, 0, 0, Math.round(read.w * 0.5), read.h);
      const right = busyness(read, Math.round(read.w * 0.5), 0, read.w, read.h);
      place = left.edges <= right.edges ? "left" : "right";
    }
  }

  const accent = readable(ACCENT || (read ? livelyColour(read) : ""));

  // ── the wash: darkest where the words are, gone by the far side, so the film still shows ──
  const side = { left: [0, 0, W, 0], right: [W, 0, 0, 0], top: [0, 0, 0, H * 0.78], bottom: [0, H, 0, H * 0.22] }[place];
  const wash = ctx.createLinearGradient(side[0], side[1], side[2], side[3]);
  // dark enough where the words are that anything the film burned into the picture there — its own captions,
  // most often — is gone, and gone by the far side so the film still shows
  wash.addColorStop(0, "rgba(6,6,10,0.95)");
  wash.addColorStop(0.45, "rgba(6,6,10,0.74)");
  wash.addColorStop(1, "rgba(6,6,10,0)");
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);

  // the corners the player covers: the duration on a video, the buttons and the handle on a Short
  const safeBottom = TALL ? H * 0.2 : H * 0.1;
  const safeRight = TALL ? W * 0.14 : W * 0.04;

  const pad = Math.round(W * (TALL ? 0.07 : 0.05));
  const column = place === "left" || place === "right" ? Math.round(W * 0.56) : W - pad * 2 - (TALL ? safeRight : 0);
  const maxWidth = Math.min(column, W - pad * 2);
  const room = (TALL ? H * 0.34 : H * 0.62) ;

  // ── the words: as big as they can be, which on a thumbnail means very big and very few ──
  const words = String(TITLE).split(/\\s+/).filter(Boolean);
  let size = Math.round(TALL ? W * 0.135 : W * 0.115);
  let set = layout(ctx, words, size, maxWidth);
  while ((set.height > room || set.lines.length > (TALL ? 4 : 3)) && size > Math.round(W * 0.038)) {
    size -= Math.max(2, Math.round(size * 0.045));
    set = layout(ctx, words, size, maxWidth);
  }

  const ruleH = Math.round(size * 0.1);
  const kickSize = Math.round(size * 0.26);
  const gap = Math.round(size * 0.3);
  const blockH = (KICKER ? kickSize + gap : 0) + ruleH + gap + set.height;

  let x = pad;
  if (place === "right") x = W - pad - maxWidth;
  let y;
  if (place === "top") y = Math.round(H * 0.08);
  else if (place === "bottom") y = Math.round(H - safeBottom - blockH);
  else y = Math.round((H - blockH) / 2);

  ctx.textBaseline = "top";
  if (KICKER) {
    ctx.font = \`700 \${kickSize}px Thumb, system-ui, sans-serif\`;
    ctx.fillStyle = accent;
    ctx.letterSpacing = \`\${Math.round(kickSize * 0.18)}px\`;
    ctx.fillText(String(KICKER).toUpperCase(), x, y);
    ctx.letterSpacing = "0px";
    y += kickSize + gap;
  }

  // the film's own colour, as a bar: the one piece of the design that is not the picture
  ctx.fillStyle = accent;
  ctx.fillRect(x, y, Math.round(size * 1.1), ruleH);
  y += ruleH + gap;

  // Every word is drawn twice: a dark edge under it, then the word. That edge is what keeps it readable over a
  // bright picture, which a shadow alone does not do.
  ctx.font = \`900 \${size}px Thumb, system-ui, sans-serif\`;
  ctx.letterSpacing = \`\${-Math.round(size * 0.025)}px\`;
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  const lower = (w) => w.toLowerCase().replace(/[^a-z0-9áéíóúñü]/gi, "");
  const lit = lower(String(EMPHASIS || ""));
  for (const line of set.lines) {
    let lx = x;
    for (const word of line) {
      const text = word + " ";
      ctx.strokeStyle = "rgba(0,0,0,0.78)";
      ctx.lineWidth = Math.max(3, Math.round(size * 0.1));
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = Math.round(size * 0.22);
      ctx.shadowOffsetY = Math.round(size * 0.03);
      ctx.strokeText(text, lx, y);
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = lit && lower(word) === lit ? accent : "#fff";
      ctx.fillText(text, lx, y);
      lx += ctx.measureText(text).width;
    }
    y += size * 1.02;
  }

  return c.toDataURL("image/png");
};
</script></body>`;

/**
 * Make the thumbnail for a project and say where it was written.
 *
 * Everything is optional. `title` is what it should say (without one, the project's own title); `place` is where
 * the words go — auto, left, right, top or bottom; `emphasis` is the one word to put in the film's colour;
 * `accent` forces that colour; `from` and `at` choose the picture or the moment of the video to take it from.
 */
export const makeThumbnail = async ({ projectId, title, kicker = "", place = "auto", emphasis = "", accent = "", from = null, at = null }) => {
  const project = getProject(projectId);
  if (!project) throw new Error("This project no longer exists.");
  const paths = projectPaths(project);
  const tall = TALL.test(project.kind || "");
  const width = tall ? 1080 : 1280;
  const height = tall ? 1920 : 720;

  // what the agent was asked for, where it can leave it; anything passed here was asked for just now and wins
  const asked = wishes([paths.film, paths.out, paths.workspace]);
  title = title || asked.title || project.title || "Untitled";
  kicker = kicker || asked.kicker || "";
  emphasis = emphasis || asked.emphasis || "";
  accent = accent || asked.accent || "";
  place = PLACES.includes(place) && place !== "auto" ? place : PLACES.includes(asked.place) ? asked.place : "auto";
  from = from || asked.from || null;
  at = at != null ? at : asked.at != null ? asked.at : null;

  // The pictures to choose between. The kit's own stills are the best source — full size, no captions burned in
  // — and several of them are offered so the liveliest can be the one that goes out.
  let pictures = from && fs.existsSync(from) ? [from] : [];
  let temporary = null;
  if (!pictures.length) {
    const stills = picturesOf(paths.out);
    if (stills.length) {
      // five moments spread across the film, so the choice below has something to choose between
      const want = [0.2, 0.35, 0.5, 0.7, 0.85];
      pictures = [...new Set(want.map((p) => stills[Math.min(stills.length - 1, Math.floor(stills.length * p))]))];
    }
  }
  if (!pictures.length) {
    const renders = projectRenders(project);
    const newest = renders.find((r) => r.kind === "final") || renders[0];
    if (newest?.path && fs.existsSync(newest.path)) {
      const moment = at != null ? at : Math.max(0.5, (newest.duration || 6) * 0.35);
      temporary = await grabFrame(newest.path, moment);
      if (temporary) pictures = [temporary];
    }
  }

  const html = page({
    width,
    height,
    tall,
    pictures: pictures.map((p) => asData(p, /\.png$/i.test(p) ? "image/png" : "image/jpeg")).filter(Boolean),
    font: asData(FONT, "font/woff2"),
    title,
    kicker,
    accent: accent || filmColour([paths.film, paths.out, paths.workspace]),
    place,
    emphasis,
  });
  const file = path.join(os.tmpdir(), `kov-thumb-${Date.now()}.html`);
  fs.writeFileSync(file, html, "utf8");

  // the window only has to exist; the canvas inside it is what carries the full size
  const win = new BrowserWindow({ width: 420, height: 320, show: false, frame: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await win.loadFile(file);
    const dataUrl = await win.webContents.executeJavaScript("window.draw()");
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) throw new Error("The thumbnail could not be drawn.");

    const out = path.join(paths.out || paths.workspace, "thumbnail.png");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64"));
    log(`thumbnail: ${width}×${height} written for ${project.film} → ${out}`);
    return { path: out, width, height };
  } finally {
    fs.rmSync(file, { force: true });
    if (temporary) fs.rmSync(temporary, { force: true });
    if (!win.isDestroyed()) win.destroy();
  }
};
