// A development run that photographs itself, so each screen can be looked at without a person at the keyboard.
//
//   electron . --kov-shots=<folder> [--kov-shots-theme=dark]
//
// It walks the sidebar, waits for each page to settle and writes a PNG per screen. Nothing here runs in a
// packaged app: main.js only loads it when the switch is there and the app is unpacked.
import fs from "node:fs";
import path from "node:path";
import { log } from "./log.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Click a sidebar entry by the words on it, and say whether it was there.
 * An entry can carry more than its name — Projects shows how many there are, Editor shows the open film — so
 * the name only has to start it.
 */
const CLICK_NAV = (label) => `
  (() => {
    const n = [...document.querySelectorAll(".nav-item")].find((e) => (e.textContent || "").trim().startsWith(${JSON.stringify(label)}));
    if (!n) return "missing";
    n.click();
    return "ok";
  })()`;

/** Anything the page itself reported as broken, so a silent failure cannot pass for a good screen. */
const PAGE_ERRORS = `(window.__kovErrors || []).slice(0, 20)`;

export const runShots = async (win, outDir, theme) => {
  const wc = win.webContents;
  fs.mkdirSync(outDir, { recursive: true });

  // keep every error the page reports, so the report below can show them
  await wc.executeJavaScript(`
    window.__kovErrors = window.__kovErrors || [];
    window.addEventListener("error", (e) => window.__kovErrors.push(String(e.message)));
    window.addEventListener("unhandledrejection", (e) => window.__kovErrors.push("promise: " + String(e.reason)));
    true`);

  if (theme) await wc.executeJavaScript(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);

  const shot = async (name) => {
    await wait(700);
    // wait for the page to actually paint, so the picture is this screen and not the one before it
    await wc.executeJavaScript(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    const img = await wc.capturePage();
    const file = path.join(outDir, `${name}.png`);
    fs.writeFileSync(file, img.toPNG());
    log(`shots: ${name}.png`);
  };

  await wait(2500); // the first paint, the welcome, and the first look at the system
  // A window nobody is looking at paints only when a picture is taken, so an entrance animation can still be at
  // its first frame when the shutter goes — a panel that fades in is photographed invisible. Every screen here
  // wants its settled state anyway, so motion is turned off for the whole run.
  await wc.insertCSS(`*, *::before, *::after { animation: none !important; transition: none !important; }`);
  await shot("00-first-screen");

  // if the welcome is up, walk it through
  const welcome = await wc.executeJavaScript(`!!document.querySelector(".kov-welcome")`);
  if (welcome) {
    const next = `document.querySelector(".kov-welcome-foot .btn.primary").click(); true`;
    await wc.executeJavaScript(`
      (() => { const i = document.querySelector(".kov-welcome .input"); if (i) {
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
        set.call(i, "Kev"); i.dispatchEvent(new Event("input", { bubbles: true }));
      } return true; })()`);
    await shot("01-welcome-name");
    for (const step of ["02-welcome-engine", "03-welcome-autonomy", "04-welcome-folder", "05-welcome-done"]) {
      await wc.executeJavaScript(next);
      await wait(300);
      await shot(step);
    }
    await wc.executeJavaScript(`
      (() => { const b = document.querySelector(".kov-welcome-foot .btn.primary"); if (b) b.click(); return true; })()`);
    await wait(900);
  }

  for (const [name, label] of [
    ["10-home", "Home"],
    ["11-projects", "Projects"],
    ["12-styles", "Styles"],
    ["13-reverse", "Reverse Engineer Any Style"],
    ["14-connectors", "Connectors"],
    ["15-memory", "Memory"],
    ["16-renders", "Renders"],
    ["17-settings", "Settings"],
  ]) {
    const r = await wc.executeJavaScript(CLICK_NAV(label));
    if (r === "missing") {
      log(`shots: no sidebar entry called "${label}"`);
      continue;
    }
    await shot(name);
  }

  // The editor, and the project's own settings on top of it: both need a project open first. Two projects are
  // gone through, not one, because a thumbnail is laid out differently for a Short than for a wide video and a
  // studio usually holds both: one project only ever proves one of the two.
  let projectSheetClosed = "not opened";
  const shootProject = async (nth, tag) => {
    const opened = await wc.executeJavaScript(CLICK_NAV("Projects"));
    if (opened !== "ok") return;
    await wait(900);
    const picked = await wc.executeJavaScript(`
      (() => {
        // the card that starts a new project is one of these too, and it opens a dialog instead of a project
        const all = [...document.querySelectorAll(".pcard")].filter((c) => !/^\\s*\\+?\\s*New project/.test(c.textContent || ""));
        const c = ${nth} < 0 ? all[all.length - 1] : all[${nth}];   // -1: the oldest project, likelier to be another shape
        if (!c || (${nth} < 0 && all.length < 2)) return "none";
        c.click();
        return "ok";
      })()`);
    if (picked === "ok") {
      await wait(2200);
      await shot(`${tag}0-editor`);
      // the button is put on the editor's bar by the layer's observer, which runs after the editor has drawn:
      // on the second project that can be a moment later than the wait above, so it is given a few tries
      let sheet = "none";
      for (let i = 0; i < 8 && sheet !== "ok"; i++) {
        sheet = await wc.executeJavaScript(`
          (() => { const b = document.querySelector("#kov-project-btn"); if (!b) return "none"; b.click(); return "ok"; })()`);
        if (sheet !== "ok") await wait(500);
      }
      if (sheet === "ok") {
        await wait(900);
        await shot(`${tag}1-project-settings`);
        // and the thumbnail it can make, which is the slowest thing on the panel
        const made = await wc.executeJavaScript(`
          (() => {
            const b = [...document.querySelectorAll(".kov-sheet .btn.primary")].find((x) => /Make it/.test(x.textContent || ""));
            if (!b) return "none";
            const field = [...document.querySelectorAll(".kov-sheet .input")].find((i) => /thumbnail/i.test(i.placeholder || ""));
            if (field) {
              const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
              set.call(field, "Nobody in this town can blink");
              field.dispatchEvent(new Event("input", { bubbles: true }));
            }
            const body = document.querySelector(".kov-sheet .kov-step-body");
            if (body) body.scrollTop = body.scrollHeight;
            b.click();
            return "ok";
          })()`);
        if (made === "ok") {
          await wait(5000);
          await wc.executeJavaScript(`
            (() => { const b = document.querySelector(".kov-sheet .kov-step-body"); if (b) b.scrollTop = b.scrollHeight; return true; })()`);
          await shot(`${tag}2-thumbnail`);
        }
        projectSheetClosed = await wc.executeJavaScript(`
          (() => {
            const done = [...document.querySelectorAll(".kov-sheet .btn")].find((b) => (b.textContent || "").trim() === "Done");
            if (!done) return "no Done button";
            done.click();
            return document.querySelector(".kov-sheet") ? "still open after Done" : "closed";
          })()`);
        await wait(400);
      } else log("shots: the editor has no project button");
    } else log(`shots: there is no project ${nth + 1} to open`);
  };
  await shootProject(0, "2");
  await shootProject(-1, "4");

  await wc.executeJavaScript(CLICK_NAV("Settings"));
  await wait(800);
  // Settings is long, and a page photographed only at its top and bottom hides whatever sits in the middle —
  // which is exactly where a missing row goes unnoticed. So it is taken a screenful at a time, all the way down.
  const screenfuls = await wc.executeJavaScript(`
    (() => { const p = document.querySelector(".page"); return p ? Math.ceil(p.scrollHeight / p.clientHeight) : 1; })()`);
  for (let i = 1; i < Math.min(screenfuls, 8); i++) {
    await wc.executeJavaScript(`
      (() => { const p = document.querySelector(".page"); if (p) p.scrollTop = ${i} * p.clientHeight * 0.92; return true; })()`);
    await wait(250);
    await shot(`3${i}-settings-${i + 1}`);
  }

  // the sheet that moves the folder every style and every film lives in
  const folderSheet = await wc.executeJavaScript(`
    (() => { const b = document.getElementById("kov-move-projects"); if (!b) return false; b.click(); return true; })()`);
  let folderSheetOpened = false;
  if (folderSheet) {
    await wait(1500);
    folderSheetOpened = await wc.executeJavaScript(`
      (() => { const s = document.querySelector(".kov-sheet"); return !!s && s.offsetParent !== null && getComputedStyle(s.parentElement).opacity === "1"; })()`);
    await shot("39-projects-folder");
    await wc.executeJavaScript(`
      (() => {
        const close = [...document.querySelectorAll(".kov-sheet .btn")].find((b) => (b.textContent || "").trim() === "Close");
        if (close) close.click();
        return true;
      })()`);
    await wait(300);
  } else log("shots: Settings has no button to move the projects folder");

  const errors = await wc.executeJavaScript(PAGE_ERRORS);
  // the theme the run actually ended up in, not the one asked for on the command line
  const themeOnScreen = await wc.executeJavaScript(`
    (() => {
      const r = document.documentElement;
      const named = r.dataset.theme || r.getAttribute("data-theme") ||
        (r.className.match(/\\b(dark|light)\\b/) || [])[1] ||
        (document.body.className.match(/\\b(dark|light)\\b/) || [])[1];
      if (named) return named;
      // no label anywhere: go by how dark the page actually is
      const rgb = (getComputedStyle(document.body).backgroundColor.match(/\\d+/g) || ["255"]).map(Number);
      return (rgb[0] + rgb[1] + rgb[2]) / 3 < 128 ? "dark" : "light";
    })()`);
  const checks = await wc.executeJavaScript(`
    (() => {
      const seen = (n) => n && n.offsetParent !== null;
      const words = (n) => (n?.textContent || "").replace(/\\s+/g, " ").trim();
      const card = document.querySelector(".side-foot .side-card");
      return {
        nav: [...document.querySelectorAll(".nav-item")].map((n) => words(n) + (seen(n) ? "" : " (hidden)")),
        sidebarName: words(card?.querySelector(".t")),
        sidebarSub: words(card?.querySelector(".s")),
        sidebarInitial: words(card?.querySelector(".avatar")),
        // no studio but this one may be named on screen anywhere
        otherStudioOnScreen: [...document.querySelectorAll("*")]
          .filter((n) => seen(n) && !n.children.length && /\b\w+ Studio\b/.test(n.textContent || "") && !/KovStudio/.test(n.textContent || ""))
          .map((n) => words(n).slice(0, 80)),
        sections: [...document.querySelectorAll(".section-title")].filter(seen).map(words),
        // every row in Settings, by the words on it: a row that should be here and is not shows up as a gap
        settingRows: [...document.querySelectorAll(".setrow")].filter(seen).map((r) => words(r.querySelector(".k")) || words(r).slice(0, 60)),
      };
    })()`);
  fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ at: new Date().toISOString(), theme: themeOnScreen, askedForTheme: theme || "(the app's own)", folderSheetOpened, projectSheetClosed, ...checks, errors }, null, 2));
  log(`shots: done, ${errors.length} error(s) reported by the page`);
};
