// How a film's frames are drawn while it exports on Windows. No Electron in here, so `node dev/export-graphics-check.mjs`
// can check it on any computer.
//
// HyperFrames draws every frame in hidden browsers. Left alone it draws through the computer's graphics chip when it
// finds one. On Windows that way made every browser wait about a second per frame while the processor sat idle
// (measured on the owner's laptop on 5 December 2026: Ryzen 7 8845HS with Radeon 780M graphics, a 19-second
// Vox-style draft in 348 s; HyperFrames saw its test frames come out slow and cut itself from 5 browsers to 2).
// Drawn on the processor instead (HyperFrames' own "software" mode, the one its cloud renders use), the same draft
// took 39 s there with the same picture. On a Mac the two ways are equally fast for most 2D styles (the 2D
// Explainer, with its blur, takes about twice as long on the processor there).
//
// Only that one computer has been measured, and where the graphics chip works well it is the faster way for a
// heavy 2D style. So the app does not assume: on Windows it times a one-second test page both ways (measureGraphics;
// the answer is kept for 30 days) and asks for the processor only where the usual way is clearly the slow one. On
// that laptop the page's 30 frames took 26 to 29 s the usual way and 7 s on the processor; on a Mac 1.3 s and 1.6 s.
// A computer that does not have the wait keeps drawing exactly as before. Never measured or changed:
//   - styles that draw 3D or other WebGL in the browser: on the processor a 3D scene is far slower, and nobody has
//     timed one on Windows yet
//   - the style Blender draws (the variable would change nothing there)
//   - a computer whose owner set the variable themselves
// And a style whose last two exports on this version failed on the processor and then worked the usual way goes
// back to the usual way. When an export on the processor fails, the same export runs once more the usual way
// before anyone is told.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** HyperFrames reads this from the environment: hardware | software | auto */
export const GRAPHICS_VAR = "PRODUCER_BROWSER_GPU_MODE";
/** the app's own styles that draw 3D in the browser */
const DRAWS_3D = new Set(["cartoon-3d", "realistic-3d"]);
/** the app's own styles whose exports another program draws (Blender) */
const DRAWN_ELSEWHERE = new Set(["block-story"]);
/** packages that draw through WebGL: a style that installs one is left alone */
const WEBGL_PACKAGE = /^(three|three-.+|@react-three\/.+|babylonjs|@babylonjs\/.+|pixi\.js|@pixi\/.+|ogl|regl|twgl\.js|p5|deck\.gl|@deck\.gl\/.+|maplibre-gl|mapbox-gl|playcanvas|gl-matrix)$/;
/** where a style keeps a copy of Three.js when it does not install it */
const THREE_COPIES = ["vendor/three.module.js", "vendor/three.module.min.js", "public/vendor/three.module.js", "public/vendor/three.module.min.js", "src/vendor/three.module.js", "src/vendor/three.module.min.js"];
const GIVE_UP_AFTER = 2;

/**
 * Does this style draw 3D (or other WebGL) in the browser? From its id, the packages it installs and the usual
 * places of a copied Three.js. When that cannot be told, the answer is yes: such a style is left alone.
 */
export const drawsIn3d = (styleId, workspace) => {
  if (DRAWS_3D.has(styleId)) return true;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(workspace, "package.json"), "utf8"));
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
    if (names.some((n) => WEBGL_PACKAGE.test(n))) return true;
    return THREE_COPIES.some((rel) => fs.existsSync(path.join(workspace, ...rel.split("/"))));
  } catch {
    return true;
  }
};

const counts = (remembered, version) => {
  const ok = remembered && typeof remembered === "object" && !Array.isArray(remembered) && remembered.version === version;
  const f = ok && remembered.failed && typeof remembered.failed === "object" && !Array.isArray(remembered.failed) ? remembered.failed : {};
  return Object.fromEntries(Object.entries(f).filter(([, n]) => Number.isInteger(n) && n > 0));
};

/**
 * How long a timing counts, and the number of the way it was taken (raise it to have every computer timed again).
 * A timing that could not compare the two ways (the test did not run on the processor) counts for one day: the
 * usual way is kept meanwhile, and the computer is asked again the next day instead of being left slow for a month.
 */
export const VERDICT_DAYS = 30;
export const UNSETTLED_DAYS = 1;
export const PROBE_REV = 1;

/**
 * The saved value as far as it still counts: the timing's answer for 30 days (and only one taken this way), the
 * counts of failed exports for this version of the app. → { verdict, measured, failed }
 */
const savedFor = (remembered, version, now = Date.now()) => {
  const r = remembered && typeof remembered === "object" && !Array.isArray(remembered) ? remembered : {};
  const at = Number(r.measured?.at);
  const days = r.measured?.settled === false ? UNSETTLED_DAYS : VERDICT_DAYS;
  const fresh = r.rev === PROBE_REV && Number.isFinite(at) && at <= now && now - at < days * 86400000;
  const verdict = fresh && (r.verdict === "processor" || r.verdict === "usual") ? r.verdict : null;
  return { verdict, measured: verdict ? r.measured : null, failed: counts(remembered, version) };
};

/** Is this export one the app may switch to the processor at all? → { open: true } or { open: false, why } */
const mayChoose = ({ platform, ambient, styleId, workspace }) => {
  if (platform !== "win32") return { open: false, why: "not Windows" };
  if (ambient[GRAPHICS_VAR]) return { open: false, why: `${GRAPHICS_VAR} is set on this computer` };
  if (DRAWN_ELSEWHERE.has(styleId)) return { open: false, why: "Blender draws this style" };
  if (drawsIn3d(styleId, workspace)) return { open: false, why: "this style draws 3D in the browser" };
  return { open: true };
};

/** Does this computer have to be timed before this export? (the first time, and again after 30 days) */
export const needsMeasuring = ({ platform = process.platform, ambient = process.env, styleId, workspace, remembered, version, now } = {}) =>
  mayChoose({ platform, ambient, styleId, workspace }).open && !savedFor(remembered, version, now).verdict;

/**
 * What the first try of an export adds to the kit's environment.
 * `remembered` is the app's saved value (see rememberMeasure and rememberExport).
 * → { env, mode: "processor" | "usual", why }
 */
export const exportGraphics = ({ platform = process.platform, ambient = process.env, styleId, workspace, remembered, version, now } = {}) => {
  const usual = (why) => ({ env: {}, mode: "usual", why });
  const may = mayChoose({ platform, ambient, styleId, workspace });
  if (!may.open) return usual(may.why);
  const saved = savedFor(remembered, version, now);
  if (!saved.verdict) return usual("this computer has not been timed");
  if (saved.verdict === "usual") return usual("the usual way is not the slow one on this computer");
  if ((saved.failed[styleId] || 0) >= GIVE_UP_AFTER) return usual("drawing on the processor failed for this style before");
  return { env: { [GRAPHICS_VAR]: "software" }, mode: "processor", why: "the usual way is the slow one on this computer" };
};

/**
 * The page both ways are timed on: one second, 30 frames, a canvas on which no two frames are the same.
 * It needs nothing from a kit or from the internet.
 */
export const PROBE_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=960, height=540" />
    <title>KovStudio speed test</title>
    <style>
      html, body { margin: 0; width: 960px; height: 540px; overflow: hidden; background: #0a0230; }
      #root { position: relative; width: 100%; height: 100%; }
      #stage { position: absolute; inset: 0; width: 960px; height: 540px; display: block; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-no-timeline data-start="0" data-duration="1" data-fps="30" data-width="960" data-height="540">
      <canvas id="stage" width="960" height="540"></canvas>
    </div>
    <script>
      const c = document.getElementById("stage").getContext("2d");
      const draw = (t) => {
        c.fillStyle = "#0a0230";
        c.fillRect(0, 0, 960, 540);
        c.fillStyle = "#ffb000";
        c.beginPath();
        c.arc(120 + 720 * t, 270 + 120 * Math.sin(t * 6.283), 60, 0, 6.283);
        c.fill();
        c.fillStyle = "#ffffff";
        c.font = "48px sans-serif";
        c.fillText(String(Math.round(t * 1000)), 40, 80);
      };
      draw(0);
      window.addEventListener("hf-seek", (e) => draw(e.detail.time));
    </script>
  </body>
</html>
`;
/** what HyperFrames is given for the test: two browsers side by side, as in a real export (one alone takes a shortcut) */
export const PROBE_ARGS = ["--fps", "30", "--workers", "2"];
export const PROBE_TIMEOUT_MS = 90000;

/** Seconds HyperFrames spent capturing frames, from its summary ("capture 1.3s", "capture 5m 7.0s"), or null. */
export const captureSeconds = (lines) => {
  for (const line of [...(lines || [])].reverse()) {
    const m = String(line).match(/\bcapture (?:(\d+)m )?(\d+(?:\.\d+)?)s\b/);
    if (m) return (Number(m[1]) || 0) * 60 + Number(m[2]);
  }
  return null;
};

/**
 * Which way this computer uses, from the test page timed each way (seconds; Infinity for a way that did not finish).
 * The processor only where the usual way is clearly the slow one: at least eight seconds more for the page's 30
 * frames (half a second per frame for each of the two browsers) and at least twice as long. The owner's laptop
 * shows 19 to 22 s more and 3.6 to 4.2 times; a Mac shows no difference. A tie, or anything in between, goes to
 * the usual way, which is what every version before 0.1.14 did.
 */
export const SLOWER_BY_SECONDS = 8;
export const SLOWER_BY_TIMES = 2;
export const verdictFrom = ({ usual, processor }) =>
  processor > 0 && Number.isFinite(processor) && usual - processor >= SLOWER_BY_SECONDS && usual >= SLOWER_BY_TIMES * processor ? "processor" : "usual";

/**
 * Time the test page both ways. `time(mode)` runs it with the variable set to "software" or "auto" and resolves
 * { ok, timedOut, capture, wall }: `capture` is HyperFrames' own figure for drawing the frames (null when its
 * summary could not be read), `wall` the seconds by the clock. The two ways are compared by the same figure: by
 * `capture` when both runs gave it, by `wall` otherwise. `stopped()` says whether the person cancelled.
 * → { verdict, processor, usual, by, settled, why } (seconds, or null for a way that did not finish; `settled` is
 *   false when the two ways could not be compared), or null when cancelled
 */
export const measureGraphics = async ({ time, stopped = () => false }) => {
  const p = await time("software");
  if (stopped()) return null;
  if (!p.ok) return { verdict: "usual", processor: null, usual: null, by: null, settled: false, why: p.timedOut ? "the test on the processor did not finish in time" : "the test did not run on the processor" };
  const u = await time("auto");
  if (stopped()) return null;
  // the usual way did not get through the test and the processor did: the processor, whatever its time was
  if (!u.ok) return { verdict: "processor", processor: p.capture > 0 ? p.capture : p.wall, usual: null, by: p.capture > 0 ? "capture" : "wall", settled: true, why: u.timedOut ? "the usual way did not finish the test in time" : "the usual way did not finish the test" };
  const by = p.capture > 0 && u.capture > 0 ? "capture" : "wall";
  const verdict = verdictFrom({ usual: u[by], processor: p[by] });
  return { verdict, processor: p[by], usual: u[by], by, settled: true, why: verdict === "processor" ? "the usual way is the slow one here" : "the usual way is not the slow one here" };
};

/**
 * Time the test page both ways with a style's own HyperFrames, in a folder of its own that is removed afterwards.
 * `run(cmd, args, { cwd, signal, env })` starts a program and resolves { code, lines } (the app's own, proc.js);
 * `node` and `hf` are the full paths of Node.js and of HyperFrames' command; `signal` stops it.
 * Never throws. → what measureGraphics gives, or null when it cannot be done here or was stopped.
 */
export const timeComputer = async ({ node, hf, run, signal, log = () => {}, tmp = os.tmpdir(), timeoutMs = PROBE_TIMEOUT_MS, graceMs = 15000 }) => {
  if (!node || !hf || !fs.existsSync(hf)) return null;
  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(tmp, "ras-speed-"));
    const page = path.join(dir, "page");
    fs.mkdirSync(page);
    fs.writeFileSync(path.join(page, "index.html"), PROBE_PAGE);
    const time = async (mode) => {
      const out = path.join(dir, `${mode}.mp4`);
      const ac = new AbortController();
      const stop = () => ac.abort();
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
      let timedOut = false;
      let hardStop = null;
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
      const began = Date.now();
      try {
        // the same switches every kit gives HyperFrames, so the test runs the way an export does
        const env = { [GRAPHICS_VAR]: mode, HYPERFRAMES_NO_TELEMETRY: "1", HYPERFRAMES_NO_UPDATE_CHECK: "1", HYPERFRAMES_NO_AUTO_INSTALL: "1", HYPERFRAMES_SKIP_SKILLS: "1" };
        const r = await Promise.race([
          run(node, [hf, "render", "-o", out, ...PROBE_ARGS], { cwd: page, signal: ac.signal, env }),
          // a program that cannot be stopped must not hold the export for ever: after the limit and a grace
          // period the timing goes on without it
          new Promise((resolve) => {
            hardStop = setTimeout(() => {
              timedOut = true;
              stop();
              resolve({ code: -1, lines: [], left: true });
            }, timeoutMs + graceMs);
          }),
        ]);
        const ok = r.code === 0 && !timedOut && fs.existsSync(out);
        if (!ok && !signal?.aborted) {
          log(`export, timing this computer (${mode}): ${timedOut ? `not finished after ${Math.round((Date.now() - began) / 1000)} s${r.left ? ", and it could not be stopped" : ""}` : `ended with code ${r.code}`}`);
          for (const l of (r.lines || []).slice(-6)) log(`  export, timing this computer (${mode}): ${String(l).slice(0, 300)}`);
        }
        return { ok, timedOut, capture: captureSeconds(r.lines), wall: (Date.now() - began) / 1000 };
      } finally {
        clearTimeout(timer);
        clearTimeout(hardStop);
        signal?.removeEventListener("abort", stop);
      }
    };
    return await measureGraphics({ time, stopped: () => !!signal?.aborted });
  } catch (err) {
    log(`export: timing this computer failed (${err?.message || err})`);
    return null;
  } finally {
    // on Windows a file that a stopped program or a scanner still holds cannot be deleted at once: try a few
    // times, and leave the folder to the system's own clean-up rather than fail
    if (dir)
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (err) {
        log(`export: the timing's folder could not be removed (${err?.message || err}): ${dir}`);
      }
  }
};

/**
 * One piece of work shared by everyone who asks while it runs. `wait(start, signal)` starts it with
 * `start(sharedSignal)` when none is running and resolves with its result, or with null as soon as the asker's own
 * `signal` stops. The work itself is stopped only when everyone who was waiting has stopped. Never rejects.
 */
export const shareOne = () => {
  let current = null;
  return (start, signal) => {
    if (!current) {
      const mine = { ac: new AbortController(), waiting: 0, done: false, promise: null };
      mine.promise = Promise.resolve()
        .then(() => start(mine.ac.signal))
        .catch(() => null)
        .finally(() => {
          mine.done = true;
          if (current === mine) current = null;
        });
      current = mine;
    }
    const job = current;
    job.waiting += 1;
    return new Promise((resolve) => {
      let left = false;
      const leave = (value) => {
        if (left) return;
        left = true;
        signal?.removeEventListener("abort", onAbort);
        job.waiting -= 1;
        if (!job.waiting && !job.done) job.ac.abort();
        resolve(value);
      };
      const onAbort = () => leave(null);
      if (signal?.aborted) return leave(null);
      signal?.addEventListener("abort", onAbort, { once: true });
      job.promise.then((value) => leave(value));
    });
  };
};

/** The saved value after this computer was timed (counts of failed exports on this version are kept). */
export const rememberMeasure = ({ remembered, version, result, at = Date.now() }) => {
  const failed = counts(remembered, version);
  return { version, rev: PROBE_REV, verdict: result.verdict, measured: { processor: result.processor, usual: result.usual, by: result.by ?? null, settled: result.settled !== false, why: result.why, at }, ...(Object.keys(failed).length ? { failed } : {}) };
};

/**
 * Run an export: the first try as planned and, when a try on the processor fails, once more the usual way.
 * `attempt(env)` runs it and resolves with its result; `worked(result)` says whether a film came out;
 * `stopped()` says whether the person cancelled; `beforeRetry(firstResult)` is told before the second try.
 * → { result, mode (of the try that counts), retried, processorFailed }
 */
export const runExport = async ({ plan, attempt, worked, stopped = () => false, beforeRetry }) => {
  const first = await attempt(plan.env);
  if (plan.mode !== "processor" || stopped() || worked(first)) return { result: first, mode: plan.mode, retried: false, processorFailed: false };
  await beforeRetry?.(first);
  const second = await attempt({});
  // the processor way is blamed only when the usual way then works: a film that is broken fails both times
  return { result: second, mode: "usual", retried: true, processorFailed: !stopped() && worked(second) };
};

/**
 * What to keep after an export that came out: the saved value with this style's count brought up to date
 * ({ version, verdict, measured, failed: { <style id>: times in a row } }), or null when nothing is worth keeping.
 * A style's count goes up when the processor way failed and the usual way then worked, and is dropped when the
 * processor way works. Give it the saved value as it is now, not as it was when the export began.
 */
export const rememberExport = ({ remembered, version, styleId, plan, processorFailed, now }) => {
  if (plan.mode !== "processor") return remembered ?? null; // nothing was learned about the processor way
  const saved = savedFor(remembered, version, now);
  const failed = { ...saved.failed };
  if (processorFailed) failed[styleId] = (failed[styleId] || 0) + 1;
  else delete failed[styleId];
  const keep = { ...(saved.verdict ? { rev: PROBE_REV, verdict: saved.verdict, measured: saved.measured } : {}), ...(Object.keys(failed).length ? { failed } : {}) };
  return Object.keys(keep).length ? { version, ...keep } : null;
};
