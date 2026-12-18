// Export: render a film to an MP4 with the style's own kit (HyperFrames underneath), through the kit's bridge.
//   draft   a quick, smaller motion check        → one file, overwritten each time
//   final   full size and frame rate              → a new numbered file each time, never overwritten
// With `voice`, the narration is mixed in and the effects sit under it.
import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { exportGraphics, needsMeasuring, rememberExport, rememberMeasure, runExport, shareOne, timeComputer } from "./export-graphics.js";
import { startJob } from "./jobs.js";
import { deliver } from "./kov.js";
import { log } from "./log.js";
import { run, which } from "./proc.js";
import { forgetFilms, getProject, projectPaths, projectRenders, refreshProject, updateProject } from "./projects.js";
import { store } from "./store.js";
import { studio } from "./styles.js";

// one timing of this computer at a time: exports that start together wait for the same one, and each can still be
// cancelled by itself (export-graphics.js)
const timedOnce = shareOne();

export const exportVideo = ({ projectId, kind = "draft", voice = false }) => {
  const project = getProject(projectId);
  if (!project) throw new Error("This project no longer exists.");
  const paths = projectPaths(project);
  if (!paths.style) throw new Error("This project's style is not installed.");
  if (voice && paths.info && !paths.info.hasVoice) throw new Error("This film has no voice-over yet. Attach your recording in the chat and ask Claude to fit the film to it.");
  const title = `${kind === "draft" ? "Draft" : "Final"} export${voice ? " with voice" : ""}: ${project.title}`;
  const { job, existing } = startJob({ kind: "export", key: `export:${projectId}`, title, meta: { projectId, kind, voice } });
  if (existing) return job.id;

  (async () => {
    let output = null;
    let metrics = null;
    // On Windows the frames are drawn on the processor where the usual way is the slow one on this computer, with
    // one more try the usual way when that fails (export-graphics.js has the measurements). The computer is timed
    // before its first export and again after 30 days. In development runs only: RAS_EXPORT_AS=win32 shows
    // that path on a Mac, and RAS_EXPORT_VERDICT=processor|usual sets the answer without timing.
    const version = app.getVersion();
    const platform = (!app.isPackaged && process.env.RAS_EXPORT_AS) || process.platform;
    const where = { platform, styleId: project.styleId, workspace: paths.workspace, version };
    if (needsMeasuring({ ...where, remembered: store.get("exportGraphics", null) })) {
      job.meta({ checking: true }); // the export bar says "Checking this computer…"
      job.step("Checking how this computer draws frames");
      job.log("Checking how this computer draws frames: a one-second test, timed two ways. It takes under a minute, and the answer is kept for a month.");
      const set = !app.isPackaged && /^(processor|usual)$/.test(process.env.RAS_EXPORT_VERDICT || "") ? process.env.RAS_EXPORT_VERDICT : null;
      const result = set ? { verdict: set, processor: null, usual: null, by: null, why: "set for a test run" } : await timedOnce((signal) => timeComputer({ node: which("node"), hf: path.join(paths.workspace, "node_modules", "hyperframes", "bin", "hyperframes.mjs"), run, signal, log }), job.signal);
      if (job.signal.aborted) return job.cancelled();
      if (result) {
        store.set("exportGraphics", rememberMeasure({ remembered: store.get("exportGraphics", null), version, result }));
        const way = result.verdict === "processor" ? "on the processor" : "the usual way";
        const secs = (n) => (n == null ? "did not finish" : `${n.toFixed(1)} s`);
        if (set) log(`export: frames are drawn ${way} (set for a test run, this computer was not timed)`);
        else log(`export: this computer was timed on a one-second test page (${result.by === "capture" ? "drawing its frames" : "by the clock"}): the usual way ${secs(result.usual)}, the processor ${secs(result.processor)} → frames are drawn ${way} (${result.why})`);
      } else log("export: this computer could not be timed; frames are drawn the usual way");
      job.meta({ checking: false });
    }
    job.step(kind === "draft" ? "Rendering a quick draft" : "Rendering every frame at full quality");
    const started = Date.now();
    let lastWords = null; // what the last progress line said beside its number
    const onLine = (text) => {
      const done = text.match(/^✓\s+(.+\.mp4)\s*$/);
      if (done) output = done[1];
      const m = text.match(/([\d.]+) s · (-?[\d.]+|null) LUFS[^·]*· true peak (-?[\d.]+|null) dBFS/);
      if (m) metrics = { duration: Number(m[1]), lufs: m[2] === "null" ? null : Number(m[2]), peak: m[3] === "null" ? null : Number(m[3]) };
      const pct = !done && !m ? text.match(/(\d{1,3}(?:\.\d+)?)\s*%/) : null;
      if (pct) {
        job.progress(Math.min(1, Number(pct[1]) / 100));
        if (/^\s*[\d.]+\s*%\s*$/.test(text)) return; // a bare number: only the bar
        // a hundred progress lines would bury everything else under Details: one in ten is kept, and every
        // line that says something new beside its number
        const words = text.replace(pct[0], "").trim();
        const n = Number(pct[1]);
        if (words === lastWords && n % 10 !== 0 && n < 100) return;
        lastWords = words;
      }
      job.log(text);
    };
    const args = ["render", project.film, ...(kind === "draft" ? ["--draft"] : []), ...(voice ? ["--voice"] : [])];
    const remembered = store.get("exportGraphics", null);
    const plan = exportGraphics({ ...where, remembered });
    if (plan.mode === "processor" || plan.why !== "not Windows") log(`export for ${project.film}: frames drawn ${plan.mode === "processor" ? "on the processor" : "the usual way"} (${plan.why})`);
    const cameOut = (res) => !!res.ok && !!output && fs.existsSync(output);
    const { result: r, mode, processorFailed } = await runExport({
      plan,
      // the kit is asked to say how far it is at every 1 %, not every 10 %, so the percentage on screen moves
      // (kits/STYLE-CONTRACT.md; a kit that does not know the switch keeps its own step)
      attempt: (env) => studio(paths.style, args, { signal: job.signal, env: { STUDIO_PROGRESS_STEP: "1", ...env }, onLine }),
      worked: cameOut,
      stopped: () => job.signal.aborted,
      beforeRetry: (first) => {
        log(`export for ${project.film}: drawing on the processor failed (${first.error}); once more the usual way`);
        for (const l of (first.lines || []).slice(-15)) log(`  export, the kit's last lines: ${String(l).slice(0, 300)}`);
        output = null;
        metrics = null;
        lastWords = null;
        job.log("That did not work. Trying once more, another way.");
        job.meta({ retry: true }); // the export bar says "Trying once more…" instead of starting over without a word
        job.step("Trying once more");
        job.progress(0);
      },
    });
    if (job.signal.aborted) return job.cancelled();
    if (!r.ok || !output || !fs.existsSync(output)) {
      log(`export failed for ${project.film}: ${r.error}`);
      // what the kit printed last goes into the log too: the sentence above names the step that stopped, not why
      // (on the Windows laptop a draft failed once and worked the second time, and nothing said what had happened)
      for (const l of (r.lines || []).slice(-15)) log(`  export, the kit's last lines: ${String(l).slice(0, 300)}`);
      return job.fail(r.error || "The export did not finish.", "Ask Claude in the chat to check the film: “the export failed, please fix it”. Your film's files are untouched.");
    }
    // the saved value is read again here: another project's export may have changed it while this one ran
    const saved = store.get("exportGraphics", null);
    const next = rememberExport({ remembered: saved, version, styleId: project.styleId, plan, processorFailed });
    if (JSON.stringify(next) !== JSON.stringify(saved)) store.set("exportGraphics", next);
    if (processorFailed) log(`export for ${project.film}: the usual way worked where the processor did not (${next.failed[project.styleId]} time(s) in a row for this style on this version)`);
    if (!store.get("firstExportAt")) store.set("firstExportAt", Date.now());
    updateProject(projectId, {});
    forgetFilms(project.styleId);
    await refreshProject(projectId);
    const render = projectRenders(getProject(projectId)).find((x) => x.path === output) || { path: output };
    // and a copy where the person asked for their finished videos (kov.js), so they never go looking for the file
    const copiedTo = deliver(projectId, output);
    if (copiedTo) job.log(`Copied to ${copiedTo}`);
    log(`export done for ${project.film} in ${Math.round((Date.now() - started) / 1000)} s${mode === "processor" ? " (frames drawn on the processor)" : ""}`);
    job.finish({ projectId, path: output, copiedTo, kind, voice, seconds: Math.round((Date.now() - started) / 1000), ...render, ...(metrics || {}) });
  })().catch((err) => {
    // nothing above is expected to throw; if something does, the export must end, not stay "running" for good
    log(`export for ${project.film} stopped on an error: ${err?.stack || err}`);
    job.fail("The export stopped on an error inside the app.", "Press Export again. If it happens again, open Help and send the report.");
  });
  return job.id;
};
