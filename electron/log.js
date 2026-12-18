// One plain-text log the member can send to support. Never write passwords, cookies or tokens here.
import fs from "node:fs";
import path from "node:path";
import { logsDir } from "./paths.js";

const MAX_BYTES = 2 * 1024 * 1024;
let file = null;

const target = () => {
  if (file) return file;
  file = path.join(logsDir(), "main.log");
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, path.join(logsDir(), "main.old.log"));
  } catch {}
  return file;
};

export const log = (...parts) => {
  const line = `${new Date().toISOString()}  ${parts.map((p) => (typeof p === "string" ? p : JSON.stringify(p))).join(" ")}`;
  try {
    fs.appendFileSync(target(), line + "\n");
  } catch {}
  if (process.env.RAS_LOG_STDOUT) console.log(line);
};

export const logPath = () => target();
