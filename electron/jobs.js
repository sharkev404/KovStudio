// Long-running work the member can watch: installs, setup, exports, Claude builds.
// Every job has a title, an optional current step, a progress value and a short log tail.
// The gate asks `anyRunning()` before locking, so a lock never lands in the middle of work.
import { randomUUID } from "node:crypto";
import { log } from "./log.js";

const jobs = new Map();
let emit = () => {};
const timers = new Map();

export const setJobEmitter = (fn) => {
  emit = fn;
};

const snapshot = (j) => ({
  id: j.id,
  kind: j.kind,
  key: j.key,
  title: j.title,
  status: j.status,
  step: j.step,
  stepIndex: j.stepIndex,
  stepCount: j.stepCount,
  progress: j.progress,
  lines: j.lines.slice(-60),
  error: j.error,
  hint: j.hint,
  result: j.result,
  startedAt: j.startedAt,
  endedAt: j.endedAt,
  meta: j.meta,
});

const push = (j, now = false) => {
  if (now) {
    clearTimeout(timers.get(j.id));
    timers.delete(j.id);
    return emit(snapshot(j));
  }
  if (timers.has(j.id)) return;
  timers.set(
    j.id,
    setTimeout(() => {
      timers.delete(j.id);
      emit(snapshot(j));
    }, 120),
  );
};

/**
 * Start a job. A second start with the same `key` while the first is running returns the running one.
 * The returned object is the handle the worker uses to report.
 */
export const startJob = ({ kind, key = null, title, meta = {}, stepCount = 0 }) => {
  if (key) for (const j of jobs.values()) if (j.key === key && j.status === "running") return { job: j.handle, existing: true };
  const ac = new AbortController();
  const j = { id: randomUUID(), kind, key, title, status: "running", step: null, stepIndex: 0, stepCount, progress: null, lines: [], error: null, hint: null, result: null, startedAt: Date.now(), endedAt: null, meta, ac };
  const end = (status, extra = {}) => {
    if (j.status !== "running") return;
    Object.assign(j, { status, endedAt: Date.now() }, extra);
    log(`job ${j.kind} "${j.title}" ${status}${j.error ? `: ${j.error}` : ""}`);
    push(j, true);
  };
  j.handle = {
    id: j.id,
    signal: ac.signal,
    log(line) {
      const text = String(line).replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trimEnd();
      if (!text) return;
      if (j.lines.length > 400) j.lines.splice(0, 100);
      j.lines.push(text);
      push(j);
    },
    step(label, index, count) {
      j.step = label;
      if (index !== undefined) j.stepIndex = index;
      if (count !== undefined) j.stepCount = count;
      j.progress = j.stepCount ? Math.min(1, (j.stepIndex - 1) / j.stepCount) : j.progress;
      push(j, true);
    },
    progress(p) {
      j.progress = Math.max(0, Math.min(1, p));
      push(j);
    },
    meta(patch) {
      Object.assign(j.meta, patch);
      push(j);
    },
    finish: (result = null) => end("done", { result, progress: 1 }),
    fail: (error, hint = null) => end("failed", { error: String(error?.message || error), hint }),
    cancelled: () => end("cancelled"),
    get status() {
      return j.status;
    },
  };
  jobs.set(j.id, j);
  log(`job ${kind} "${title}" started`);
  push(j, true);
  return { job: j.handle, existing: false };
};

export const cancelJob = (id) => {
  const j = jobs.get(id);
  if (!j || j.status !== "running") return false;
  j.ac.abort();
  return true;
};

export const listJobs = () => [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 40).map(snapshot);
export const getJob = (id) => (jobs.has(id) ? snapshot(jobs.get(id)) : null);
export const findRunning = (key) => {
  for (const j of jobs.values()) if (j.key === key && j.status === "running") return snapshot(j);
  return null;
};
export const anyRunning = () => [...jobs.values()].some((j) => j.status === "running");
