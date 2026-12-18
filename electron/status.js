// A small file that says, from outside the app, whether it is up and which window it shows:
//   <app data>/status.json   { app, version, pid, window: "starting" | "gate" | "main" | "closed", at }
// The install script and the setup guide written for Claude Code read it to confirm that the app really opened
// (a window on screen), instead of guessing from a process list. Nothing private goes in it.
import { app } from "electron";
import fs from "node:fs";
import { userData } from "./paths.js";

let last = "";
let beacon = null;
/** A second place for the same file (Windows, win-data.js): for a run that could not use the new data folder. */
export const setStatusBeacon = (file) => {
  beacon = file;
};
export const writeStatus = (window, again = false) => {
  if (window === last && !again) return;
  last = window;
  const text = JSON.stringify({ app: "KovStudio", version: app.getVersion(), pid: process.pid, window, at: Date.now() }) + "\n";
  for (const file of [userData("status.json"), beacon]) {
    if (!file) continue;
    try {
      fs.writeFileSync(file, text);
    } catch {}
  }
};
/** Says the same again with the time of now: "still here", for whoever started a second copy and waits for an answer. */
export const refreshStatus = () => {
  if (last) writeStatus(last, true);
};
