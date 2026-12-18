// Set up transcription.
// A voice-over is turned into the time of every spoken word, and the film's beats land on those words.
// The kits use faster-whisper through uv, so setup means: uv, a private Python, the speech package, the speech
// model (about 1.5 GB, downloaded once), then a real test. Nothing is installed system-wide.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startJob } from "./jobs.js";
import { log } from "./log.js";
import { IS_MAC } from "./paths.js";
import { run, which } from "./proc.js";
import { modelBytesSoFar, modelFileSize } from "./speech-model.js";
import { store } from "./store.js";
import { installInto } from "./system.js";

export const MODEL = "medium.en";
const MODEL_BYTES = 1.53e9;
const PYTHON = "3.12";

/**
 * Set up means: the test passed, uv is here, and the model file is still on this computer (speech-model.js finds
 * it). One exception keeps a set-up that worked from ever being shown as not done: when the test passed and the
 * app could not find the file afterwards (`located: false`, a cache kept somewhere unusual), the passed test counts.
 */
export const transcriptionStatus = () => {
  const saved = store.get("transcription", null);
  const size = modelFileSize(MODEL, { known: saved?.modelPath });
  const modelThere = size > MODEL_BYTES * 0.9;
  return {
    ready: !!saved?.ready && (modelThere || saved.located === false) && !!which("uv"),
    model: MODEL,
    modelDownloaded: modelThere,
    modelMb: Math.round(size / 1e6),
    testedAt: saved?.testedAt || null,
    testNote: saved?.note || null,
  };
};

// The same command shape the kits use, so the packages downloaded here are the ones they find later.
const uvPython = (uv, script, args = []) => [uv, ["run", "--quiet", "--no-project", "--python", PYTHON, "--with", "faster-whisper", "python", "-I", script, ...args]];

const PY_FETCH = `
import sys
from faster_whisper import WhisperModel
WhisperModel(sys.argv[1], device="cpu", compute_type="int8")
print("model ready")
`;

const PY_TEST = `
import sys, json, wave
import numpy as np
from faster_whisper import WhisperModel
with wave.open(sys.argv[2]) as w:
    audio = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8")
segments, info = model.transcribe(audio, word_timestamps=True, beam_size=5, vad_filter=False)
words = [w.word.strip() for s in segments for w in s.words]
print("WORDS " + json.dumps(words))
try:
    # the folder the model was loaded from, so the app looks for the model where the speech software keeps it
    from faster_whisper.utils import download_model
    print("MODEL " + json.dumps(download_model(sys.argv[1], local_files_only=True)))
except Exception:
    pass
`;

/** A 16 kHz mono test recording: a spoken sentence on a Mac, two seconds of silence elsewhere. */
const makeSample = async (dir) => {
  const wav = path.join(dir, "sample16k.wav");
  const ffmpeg = which("ffmpeg");
  if (IS_MAC && ffmpeg && fs.existsSync("/usr/bin/say")) {
    const aiff = path.join(dir, "sample.aiff");
    const a = await run("/usr/bin/say", ["-o", aiff, "The cable went silent three weeks later."]);
    if (a.code === 0) {
      const b = await run(ffmpeg, ["-v", "error", "-y", "-i", aiff, "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", wav]);
      if (b.code === 0) return { wav, spoken: true };
    }
  }
  // a plain WAV header + silence, written by hand so no tool is needed
  const samples = 16000 * 2;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples * 2, 40);
  fs.writeFileSync(wav, buf);
  return { wav, spoken: false };
};

export const setupTranscription = () => {
  const { job, existing } = startJob({ kind: "transcription", key: "transcription:setup", title: "Setting up transcription", stepCount: 5 });
  if (existing) return job.id;
  (async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ras-speech-"));
    const lines = (l) => job.log(l);
    const must = async (label, [cmd, args], hint) => {
      const r = await run(cmd, args, { signal: job.signal, onLine: lines });
      if (job.signal.aborted) throw new Error("cancelled");
      if (r.code !== 0) throw Object.assign(new Error(`${label} did not finish.`), { hint, tail: r.lines.slice(-4).join(" ") });
      return r;
    };
    try {
      job.step("Getting uv, the tool that runs the speech software", 1);
      let uv = which("uv");
      if (!uv) uv = await installInto(job, "uv");

      job.step("Installing a private Python for speech", 2);
      // --no-bin: keep Python private to uv, with no python command added to the member's own folders
      const quiet = await run(uv, ["python", "install", PYTHON, "--no-bin"], { signal: job.signal, onLine: lines });
      if (quiet.code !== 0) await must("The Python download", [uv, ["python", "install", PYTHON]], "Check your internet connection and try again.");

      job.step("Installing the speech package", 3);
      const probe = path.join(tmp, "probe.py");
      fs.writeFileSync(probe, 'import faster_whisper\nprint("faster-whisper", faster_whisper.__version__)\n');
      await must("The speech package download", uvPython(uv, probe), "Check your internet connection and try again.");

      job.step("Downloading the speech model (about 1.5 GB, once)", 4);
      const fetch = path.join(tmp, "fetch.py");
      fs.writeFileSync(fetch, PY_FETCH);
      const before = modelBytesSoFar(MODEL);
      const meter = setInterval(() => {
        const now = modelBytesSoFar(MODEL);
        job.progress(0.6 + 0.3 * Math.min(1, now / MODEL_BYTES));
        if (now > before) job.meta({ modelMb: Math.round(now / 1e6), modelTotalMb: Math.round(MODEL_BYTES / 1e6) });
      }, 1500);
      try {
        await must("The speech model download", uvPython(uv, fetch, [MODEL]), "The download can be resumed: press Try again. It needs about 2 GB of free disk space.");
      } finally {
        clearInterval(meter);
      }

      job.step("Testing it on a short recording", 5);
      const sample = await makeSample(tmp);
      const test = path.join(tmp, "test.py");
      fs.writeFileSync(test, PY_TEST);
      const r = await must("The transcription test", uvPython(uv, test, [MODEL, sample.wav]), "Press Try again. If it keeps failing, copy the details for support.");
      const out = r.lines.find((l) => l.startsWith("WORDS "));
      const words = out ? JSON.parse(out.slice(6)) : null;
      if (!words) throw Object.assign(new Error("The transcription test gave no answer."), { hint: "Press Try again." });
      const heard = words.join(" ").toLowerCase();
      if (sample.spoken && !/cable|silent|weeks/.test(heard)) throw Object.assign(new Error("The test recording was not understood."), { hint: "Press Try again. If it keeps failing, copy the details for support." });
      const note = sample.spoken ? `Heard: “${words.join(" ")}”` : "The speech software runs on this computer.";
      let modelPath = null;
      try {
        modelPath = JSON.parse((r.lines.find((l) => l.startsWith("MODEL ")) || "").slice(6) || "null");
      } catch {}
      // the test has just used the model, so it is on this computer: when the app cannot find the file, say so in
      // the log and let the passed test count, instead of showing a set-up that worked as not done
      const located = modelFileSize(MODEL, { known: modelPath }) > MODEL_BYTES * 0.9;
      store.set("transcription", { ready: true, model: MODEL, testedAt: Date.now(), note, modelPath, located });
      log(located ? "transcription: set up and tested" : `transcription: set up and tested, but the model file was not found by the app (the speech software named ${modelPath || "no folder"})`);
      job.log(note);
      job.finish(transcriptionStatus());
    } catch (err) {
      if (job.signal.aborted) return job.cancelled();
      if (err.tail) job.log(err.tail);
      job.fail(err, err.hint || "Press Try again.");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  })();
  return job.id;
};
