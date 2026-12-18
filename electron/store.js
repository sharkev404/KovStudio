// A small settings and state file (JSON), written atomically so a crash never leaves half a file.
import fs from "node:fs";
import path from "node:path";
import { log } from "./log.js";
import { userData } from "./paths.js";

let cache = null;
let file = null;
let timer = null;
let lastProblem = "";

const load = () => {
  if (cache) return cache;
  file = userData("state.json");
  let text = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    cache = {}; // no file yet: a first start
    return cache;
  }
  try {
    // a text editor may have left a byte order mark at the front, which JSON.parse will not have
    cache = JSON.parse(text.replace(/^﻿/, ""));
    if (!cache || typeof cache !== "object" || Array.isArray(cache)) throw new Error("not a settings object");
  } catch (err) {
    // The file is there but unreadable. Starting empty would be right for the app and terrible for the person:
    // the next save would write over their projects, their memory rules and their connectors. So it is kept,
    // under a name that says what it is, and the log says where it went.
    const kept = userData(`state.broken-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    try {
      fs.copyFileSync(file, kept);
      log(`settings: ${file} could not be read (${err.message}). It has been kept as ${kept} and the app is starting with empty settings.`);
    } catch (copyErr) {
      log(`settings: ${file} could not be read (${err.message}) and could not be kept either (${copyErr.message}). The app is starting with empty settings.`);
    }
    cache = {};
  }
  return cache;
};

const flush = () => {
  timer = null;
  if (!cache) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
    fs.renameSync(tmp, file);
    lastProblem = "";
  } catch (err) {
    // the next change tries again. Said in the log once per reason: settings that are never saved look, from
    // outside, like an app that forgets everything, and a report has to be able to show it
    const why = String(err?.message || err);
    if (why !== lastProblem) log("settings: could not be saved:", why);
    lastProblem = why;
  }
};

export const store = {
  get(key, fallback = undefined) {
    const v = load()[key];
    return v === undefined ? fallback : v;
  },
  set(key, value) {
    load()[key] = value;
    if (!timer) timer = setTimeout(flush, 150);
    return value;
  },
  update(key, fn, fallback) {
    return store.set(key, fn(store.get(key, fallback)));
  },
  flush() {
    if (timer) clearTimeout(timer);
    flush();
  },
};
