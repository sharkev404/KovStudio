// System check: the free tools the app needs, whether they are on this computer, and one-click installs.
// Anything missing is downloaded from its official source into the app's own runtime folder.
// No Homebrew, no admin password, nothing written outside the app's data folder.
import { app } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { startJob } from "./jobs.js";
import { log, logPath } from "./log.js";
import { IS_MAC, IS_WIN, ensureDir, runtimeDir } from "./paths.js";
import { capture, findBlender, run, version, which } from "./proc.js";
import { findGitBash, renameWithPatience } from "./win.js";

const ARCH = process.arch === "arm64" ? "arm64" : "x64";

export const TOOLS = [
  { id: "node", name: "Node.js", bin: "node", args: ["--version"], minMajor: 22, why: "Runs the video tools and the live preview." },
  { id: "ffmpeg", name: "ffmpeg", bin: "ffmpeg", args: ["-version"], why: "Mixes the sound and writes the finished MP4." },
  { id: "ffprobe", name: "ffprobe", bin: "ffprobe", args: ["-version"], why: "Measures the finished video.", installsWith: "ffmpeg" },
  { id: "uv", name: "uv", bin: "uv", args: ["--version"], why: "Runs transcription and the map, photo and sound helpers, with no Python setup." },
  { id: "curl", name: "curl", bin: "curl", args: ["--version"], why: "Downloads maps, sounds and archive photographs.", system: true },
];

const tidy = (id, v) => {
  if (!v) return null;
  if (id === "ffmpeg" || id === "ffprobe") return v.replace(/ Copyright.*$/, "").replace(/^ff(mpeg|probe) version /, "");
  if (id === "curl") return v.split(" ").slice(1, 2).join(" ");
  if (id === "uv") return v.replace(/^uv /, "").split(" ")[0];
  return v.replace(/^v/, "");
};

const checkTool = async (t) => {
  const p = which(t.bin);
  if (!p) return { id: t.id, name: t.name, ok: false, version: null, path: null, why: t.why, problem: "Not found on this computer.", canInstall: !t.system };
  const raw = await version(p, t.args);
  if (!raw) return { id: t.id, name: t.name, ok: false, version: null, path: p, why: t.why, problem: "Found, but it does not start. An antivirus may be blocking it.", canInstall: !t.system };
  const v = tidy(t.id, raw);
  if (t.minMajor && Number(String(v).split(".")[0]) < t.minMajor)
    return { id: t.id, name: t.name, ok: false, version: v, path: p, why: t.why, problem: `Version ${v} is too old. ${t.name} ${t.minMajor} or newer is needed.`, canInstall: true };
  return { id: t.id, name: t.name, ok: true, version: v, path: p, why: t.why, problem: null, canInstall: false, own: p.startsWith(runtimeDir()) };
};

const diskFreeGb = async () => {
  try {
    const s = await fs.promises.statfs(os.homedir());
    return Math.round((s.bavail * s.bsize) / 2 ** 30);
  } catch {
    return null;
  }
};

let last = null;
/** Blender is only needed by the styles that draw their pictures with it, so it never blocks the others. */
const checkBlender = async () => {
  const why = "Draws the pictures of the 3D styles that need it. Free, from blender.org, about 400 MB. A style that needs it installs it for you.";
  const p = findBlender();
  if (!p) return { id: "blender", name: "Blender", ok: false, optional: true, version: null, path: null, why, problem: "Not installed. Only the Blender-based 3D styles need it.", canInstall: true, link: "https://www.blender.org/download/" };
  const raw = await version(p, ["--version"]);
  return { id: "blender", name: "Blender", ok: true, optional: true, version: (raw || "").replace(/^Blender\s*/i, "") || "found", path: p, why, problem: null, canInstall: false, own: p.startsWith(runtimeDir()) };
};

export const checkSystem = async () => {
  const tools = await Promise.all(TOOLS.map(checkTool));
  const extras = [await checkBlender()];
  last = {
    ok: tools.every((t) => t.ok),
    tools,
    extras,
    machine: { platform: IS_MAC ? "macOS" : IS_WIN ? "Windows" : process.platform, release: os.release(), arch: ARCH, cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30), diskFreeGb: await diskFreeGb() },
    checkedAt: Date.now(),
  };
  return last;
};
export const lastSystemCheck = () => last;

// ── downloads ─────────────────────────────────────────────────────────────────────────────────────────────────
const download = async (url, dest, job, label) => {
  job.log(`Downloading ${label}…`);
  const res = await fetch(url, { redirect: "follow", signal: job.signal, headers: { "user-agent": "KovStudio" } });
  if (!res.ok || !res.body) throw new Error(`The download of ${label} failed (HTTP ${res.status}).`);
  const total = Number(res.headers.get("content-length")) || 0;
  let got = 0;
  const counter = new TransformStream({
    transform(chunk, controller) {
      got += chunk.byteLength;
      if (total) job.progress(got / total);
      controller.enqueue(chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body.pipeThrough(counter)), fs.createWriteStream(dest));
  job.log(`Downloaded ${label} (${Math.round(got / 1e6)} MB).`);
};

const gunzipTo = (src, dest) => pipeline(fs.createReadStream(src), zlib.createGunzip(), fs.createWriteStream(dest));

/** tar on macOS and on Windows 10+ (bsdtar) opens both .tar.gz and .zip. */
const extract = async (archive, dir) => {
  ensureDir(dir);
  const tar = IS_WIN ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "/usr/bin/tar";
  const r = await run(tar, ["-xf", archive, "-C", dir]);
  if (r.code !== 0) throw new Error(`Could not unpack ${path.basename(archive)}. ${r.lines.slice(-2).join(" ")}`);
};

const findFile = (dir, name) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const f = findFile(p, name);
      if (f) return f;
    }
  }
  return null;
};

const exe = (n) => (IS_WIN ? `${n}.exe` : n);
const place = (from, name) => {
  const dest = path.join(ensureDir(runtimeDir("bin")), exe(name));
  fs.copyFileSync(from, dest);
  if (!IS_WIN) fs.chmodSync(dest, 0o755);
  return dest;
};

const installers = {
  async uv(job, tmp) {
    const target = IS_WIN ? `${ARCH === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc.zip` : `${ARCH === "arm64" ? "aarch64" : "x86_64"}-apple-darwin.tar.gz`;
    const file = path.join(tmp, `uv-${target}`);
    await download(`https://github.com/astral-sh/uv/releases/latest/download/uv-${target}`, file, job, "uv");
    await extract(file, path.join(tmp, "uv"));
    for (const n of ["uv", "uvx"]) {
      const found = findFile(path.join(tmp, "uv"), exe(n));
      if (found) place(found, n);
    }
  },
  async ffmpeg(job, tmp) {
    const plat = IS_WIN ? "win32" : "darwin";
    for (const n of ["ffmpeg", "ffprobe"]) {
      const gz = path.join(tmp, `${n}.gz`);
      await download(`https://github.com/eugeneware/ffmpeg-static/releases/latest/download/${n}-${plat}-${ARCH}.gz`, gz, job, n);
      const out = path.join(tmp, exe(n));
      await gunzipTo(gz, out);
      place(out, n);
    }
  },
  async node(job, tmp) {
    job.log("Finding the current Node.js release…");
    const index = await (await fetch("https://nodejs.org/dist/index.json", { signal: job.signal })).json();
    const rel = index.find((r) => r.lts) || index[0];
    const name = IS_WIN ? `node-${rel.version}-win-${ARCH}.zip` : `node-${rel.version}-darwin-${ARCH}.tar.gz`;
    const file = path.join(tmp, name);
    await download(`https://nodejs.org/dist/${rel.version}/${name}`, file, job, `Node.js ${rel.version}`);
    await extract(file, path.join(tmp, "node"));
    const top = fs.readdirSync(path.join(tmp, "node")).find((d) => d.startsWith("node-"));
    if (!top) throw new Error("The Node.js download did not unpack as expected.");
    const dest = runtimeDir("node");
    fs.rmSync(dest, { recursive: true, force: true });
    // on Windows a folder unpacked a moment ago can still be held by a virus scan: wait for it, or copy it across
    await renameWithPatience(path.join(tmp, "node", top), dest);
  },
  /**
   * Blender, the portable build from download.blender.org, unpacked into the app's own runtime folder: no installer,
   * no administrator rights, and a Blender the person already has elsewhere is left alone. The kits are written for
   * Blender 5, so the newest 5.x is taken and never a later major version that could change what they rely on.
   */
  async blender(job, tmp) {
    job.log("Finding the current Blender 5 release…");
    const html = async (url) => {
      const r = await fetch(url, { signal: job.signal, headers: { "user-agent": "KovStudio" } });
      if (!r.ok) throw new Error(`Could not reach download.blender.org (HTTP ${r.status}).`);
      return r.text();
    };
    const byVersion = (a, b) => a.split(".").map(Number).reduce((d, n, i) => d || n - (b.split(".").map(Number)[i] || 0), 0);
    const minors = [...new Set([...(await html("https://download.blender.org/release/")).matchAll(/Blender(5\.\d+)\//g)].map((m) => m[1]))].sort(byVersion);
    if (!minors.length) throw new Error("No Blender 5 release was found on download.blender.org.");
    const folder = minors[minors.length - 1];
    const suffix = IS_WIN ? `windows-${ARCH}.zip` : `macos-${ARCH}.dmg`;
    const files = [...new Set([...(await html(`https://download.blender.org/release/Blender${folder}/`)).matchAll(/blender-(\d+\.\d+\.\d+)-([a-z0-9.-]+)["<]/g)].filter((m) => m[2] === suffix).map((m) => m[1]))].sort(byVersion);
    if (!files.length) throw new Error(`Blender ${folder} has no build for this computer (${IS_WIN ? "Windows" : "macOS"} ${ARCH}). Install Blender from blender.org instead.`);
    const v = files[files.length - 1];
    const name = `blender-${v}-${suffix}`;
    const file = path.join(tmp, name);
    await download(`https://download.blender.org/release/Blender${folder}/${name}`, file, job, `Blender ${v}`);
    const dest = runtimeDir("blender");
    job.log("Unpacking Blender…");
    if (IS_WIN) {
      await extract(file, path.join(tmp, "blender"));
      const top = fs.readdirSync(path.join(tmp, "blender")).find((d) => d.startsWith("blender-"));
      if (!top) throw new Error("The Blender download did not unpack as expected.");
      fs.rmSync(dest, { recursive: true, force: true });
      await renameWithPatience(path.join(tmp, "blender", top), dest);
    } else {
      const mnt = path.join(tmp, "dmg");
      ensureDir(mnt);
      const mounted = await run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mnt, file]);
      if (mounted.code !== 0) throw new Error(`Could not open the Blender disk image. ${mounted.lines.slice(-2).join(" ")}`);
      try {
        fs.rmSync(dest, { recursive: true, force: true });
        ensureDir(dest);
        fs.cpSync(path.join(mnt, "Blender.app"), path.join(dest, "Blender.app"), { recursive: true });
      } finally {
        await run("/usr/bin/hdiutil", ["detach", "-force", mnt]);
      }
    }
  },
};

/** What can be installed besides the checked tools: Blender is optional, so it is not in TOOLS. */
const OPTIONAL_TOOLS = { blender: { id: "blender", name: "Blender", find: () => findBlender(), args: ["--version"] } };
const toolFor = (id) => {
  const real = TOOLS.find((t) => t.id === id)?.installsWith || id;
  const t = TOOLS.find((x) => x.id === real) || OPTIONAL_TOOLS[real];
  return { real, tool: t, where: t?.find || (() => which(t.bin)) };
};

/**
 * A studio of the same family may already have these tools on this computer. Copying from it takes seconds
 * instead of a download of a hundred megabytes or more, and it works with no internet at all. What is copied
 * becomes ours: nothing afterwards reads that other folder, so the app keeps working if it goes away.
 */
const NEIGHBOUR_RUNTIMES = [".kovstudio"].map((d) => path.join(os.homedir(), d, "runtime"));

const borrowTool = (id, job) => {
  const mine = path.resolve(runtimeDir());
  for (const root of NEIGHBOUR_RUNTIMES) {
    if (path.resolve(root) === mine || !fs.existsSync(root)) continue;
    try {
      if (id === "blender") {
        const from = path.join(root, "blender");
        if (!fs.existsSync(IS_MAC ? path.join(from, "Blender.app") : path.join(from, exe("blender")))) continue;
        job.log("Blender is already on this computer. Copying it across instead of downloading it…");
        fs.rmSync(runtimeDir("blender"), { recursive: true, force: true });
        fs.cpSync(from, runtimeDir("blender"), { recursive: true });
        return true;
      }
      if (id === "node") {
        if (!fs.existsSync(path.join(root, "node", exe("node")))) continue;
        job.log("Node.js is already on this computer. Copying it across instead of downloading it…");
        fs.rmSync(runtimeDir("node"), { recursive: true, force: true });
        fs.cpSync(path.join(root, "node"), runtimeDir("node"), { recursive: true });
        return true;
      }
      const names = id === "uv" ? ["uv", "uvx"] : ["ffmpeg", "ffprobe"];
      if (!names.every((n) => fs.existsSync(path.join(root, "bin", exe(n))))) continue;
      job.log(`${id} is already on this computer. Copying it across instead of downloading it…`);
      for (const n of names) place(path.join(root, "bin", exe(n)), n);
      return true;
    } catch (err) {
      log(`tool ${id}: could not copy from ${root} (${err.message}); downloading instead`);
    }
  }
  return false;
};

/** Install a tool as part of another job (used by setup flows that need a tool first). */
export const installInto = async (job, id) => {
  const { real, tool, where } = toolFor(id);
  if (!tool || !installers[real]) throw new Error("This tool cannot be installed by the app.");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kov-tool-"));
  try {
    if (!borrowTool(real, job)) await installers[real](job, tmp);
    const p = where();
    // the first start of a program that was just downloaded can take long: Windows' virus scan reads all of it first
    const v = p && (await version(p, tool.args, 60000));
    if (!v) throw new Error(`${tool.name} was installed but does not start. An antivirus may be blocking it.`);
    job.log(`${tool.name} is ready.`);
    log(`tool ${real} installed into the runtime folder`);
    return p;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};

/** Install one missing tool into the app's runtime folder. Returns the job id. */
export const installTool = (id) => {
  const { real, tool } = toolFor(id);
  if (!tool || !installers[real]) throw new Error("This tool cannot be installed by the app.");
  const { job, existing } = startJob({ kind: "tool", key: `tool:${real}`, title: `Installing ${tool.name}` });
  if (existing) return job.id;
  (async () => {
    try {
      const p = await installInto(job, real);
      await checkSystem();
      job.finish({ tool: real, path: p });
    } catch (err) {
      if (job.signal.aborted) job.cancelled();
      else job.fail(err, "Check your internet connection and try again. If an antivirus removed the file, allow KovStudio and install again.");
    }
  })();
  return job.id;
};

/** A quick text report for support. */
/** The report a member pastes into a post: the app, the computer, the tools, and the end of the log. No names. */
export const systemReport = async () => {
  const s = await checkSystem();
  // the home folder's name is the person's user name: it is written as ~ everywhere
  const home = os.homedir();
  const tidy = (t) => String(t).split(home).join("~").split(home.replace(/\\/g, "/")).join("~");
  const lines = [`KovStudio ${app.getVersion()}`, `${s.machine.platform} ${s.machine.release} · ${s.machine.arch} · ${s.machine.cores} cores · ${s.machine.memoryGb} GB memory · ${s.machine.diskFreeGb ?? "?"} GB free`];
  for (const t of s.tools) lines.push(`${t.ok ? "ok " : "MISSING"} ${t.name} ${t.version || ""} ${t.path || ""}`.trim());
  const cl = which("claude");
  lines.push(cl ? `ok  Claude Code ${(await capture(cl, ["--version"])).stdout.trim()} ${cl}` : "MISSING Claude Code");
  if (IS_WIN) {
    const bash = findGitBash({ git: which("git") });
    // not a fault: without Git's shell Claude Code runs its commands with PowerShell, which the app allows
    lines.push(bash ? `ok  Git for Windows ${bash}` : "--  Git for Windows not found (Claude Code runs its commands with PowerShell instead)");
  }
  try {
    // without the membership check's own lines, which come every few minutes and say nothing about a problem
    const tail = fs
      .readFileSync(logPath(), "utf8")
      .trimEnd()
      .split(/\r?\n/)
      .filter((l) => !/signin(:| check)/.test(l) || !/member\b/.test(l))
      .slice(-40);
    lines.push("", "The last lines of the app's log:", ...tail);
  } catch {}
  return tidy(lines.join("\n"));
};
