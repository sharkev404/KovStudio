// KovStudio — the layer this app adds on top of its built interface.
//
// The interface itself ships built and minified, so it cannot be edited line by line. Instead this script runs
// beside it and works on the finished page: it hides what this app has no use for, puts our own rows
// into Settings, and shows the welcome the first time the app opens.
//
// Two rules keep it safe next to React:
//   · never remove a node the interface made — hide it, so React still finds it where it left it;
//   · never assume a change sticks — every patch is written so running it twice does nothing, and an observer
//     runs them again after each re-render.

const api = window.studio;
const call = (channel, ...args) => api.call(channel, ...args);

let settings = null; // what kov:get last returned
const MARK = "kovDone"; // dataset flag: this node has already been dealt with

// ── small helpers ──────────────────────────────────────────────────────────────────────────────────────────
const words = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();

const make = (tag, className, text) => {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
};

/** Every settings row on the page, by the title in its .k */
const rowNamed = (name) =>
  [...document.querySelectorAll(".setrow")].find((r) => {
    const k = words(r.querySelector(".k"));
    return typeof name === "string" ? k === name : name.test(k);
  });

const sectionNamed = (name) => [...document.querySelectorAll(".section-title")].find((s) => words(s) === name);

const hide = (node) => {
  if (!node || node.dataset[MARK] === "hidden") return;
  node.style.display = "none";
  node.dataset[MARK] = "hidden";
};

const ICON = {
  folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>`,
  sparkle: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>`,
};

// ── 1. what this app has no use for ──────────────────────────────────────────────────────────────
const removeTheOldApp = () => {
  // the Help page: its answers are about a membership and a licence this app does not have
  for (const item of document.querySelectorAll(".nav-item")) if (words(item) === "Help") hide(item);

  // the three rows about the membership this app does not have
  hide(rowNamed("Signed in"));
  hide(rowNamed(/^Signed in as /));
  hide(rowNamed("Sign out of your account"));
  hide(rowNamed(/^Show me as online/));

  // anything else still inviting you to a group: banners and notes, never a card of settings rows
  // (the rows above live in one, and the name row in it is ours to keep)
  for (const card of document.querySelectorAll(".card")) {
    if (card.dataset[MARK] || card.querySelector(".setrow")) continue;
    if (/Post it in the community/.test(words(card))) hide(card);
  }

  // the row that offered to update this app: it looked somewhere this app does not publish to
  for (const row of document.querySelectorAll(".setrow")) if (/Check for updates/.test(words(row))) hide(row);

  // the sidebar card said "Member · Shown as offline"; it says who you are and opens your settings
  const card = document.querySelector(".side-foot .side-card");
  if (card) {
    const name = settings?.name || "";
    const sub = card.querySelector(".s");
    if (sub && words(sub) !== "Your studio") sub.textContent = "Your studio";
    const shown = card.querySelector(".t");
    if (shown && name && words(shown) !== name) shown.textContent = name;
    // the letter in the circle is the first of that name, and nothing else
    const avatar = card.querySelector(".avatar");
    if (avatar && name) {
      const letter = name.trim().slice(0, 1).toUpperCase();
      const first = [...avatar.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
      if (first) {
        if (first.nodeValue !== letter) first.nodeValue = letter;
      } else avatar.prepend(document.createTextNode(letter));
    }
    card.title = "Your settings";
  }
};

// ── 2. keeping what the interface says true ────────────────────────────────────────────────────────────────
// The Connectors page promises that nothing is spent until you press Approve. That is still the rule, but
// this app lets you hand an action over for one project, and a promise that does not mention it is a promise
// that is not quite true. The sentence is finished rather than softened.

const ADDED = () =>
  `Where you have handed an action over for a project, that standing decision takes the place of the card for that one action, and ${engineName} says afterwards what it cost.`;

const keepTextTrue = () => {
  // no flag is kept: the two tests below are enough, and they still hold after React has put its own text back
  for (const p of document.querySelectorAll("div, p")) {
    if (p.children.length) continue;
    const t = words(p);
    if (!/Nothing is spent until you press Approve/.test(t) || t.includes("handed an action over")) continue;
    p.textContent = `${t} ${ADDED()}`;
  }
};

// ── 3. our own rows in Settings ────────────────────────────────────────────────────────────────────────────

/** A settings row in the interface's own shape: title, explanation, and a control on the right. */
const settingsRow = (title, detail, control) => {
  const row = make("div", "setrow");
  const left = make("div", "grow");
  left.append(make("div", "k", title), make("div", "d", detail));
  row.append(left, control);
  return row;
};

/**
 * A control of a fixed width, for the right-hand side of a settings row.
 * A text field is 100 % wide by default, which in a row would squeeze the words beside it to one per line.
 */
const sized = (node, width) => {
  const box = make("div");
  box.style.cssText = `width:${width}px;flex:none;display:flex;gap:8px;align-items:center`;
  box.append(node);
  return box;
};

// The app drives the person's own AI program, and Settings lets them pick which one. Everything this layer
// writes on screen therefore names the engine they chose, not "Claude" always: being told that "Claude decides"
// when the work is done by Codex is the kind of small lie that makes a person stop trusting the rest.
let engineName = "Claude";
const readEngine = async () => {
  try {
    engineName = (await call("settings:get")).engine === "codex" ? "Codex" : "Claude";
  } catch {}
};
// While Settings is open the choice is right there on the page, and reading it costs nothing: the labels then
// follow the moment the person switches, without waiting to be told.
const readEngineFromPage = () => {
  const on = rowNamed("Who makes your videos")?.querySelector(".seg button.on");
  const t = words(on);
  if (t === "Claude" || t === "Codex") engineName = t;
};

/** The Ask / <engine> decides pair, in the interface's own segmented style. */
const askOrAuto = (value, onPick) => {
  const seg = make("div", "seg");
  for (const [level, label] of [
    ["ask", "Ask me"],
    ["auto", `${engineName} decides`],
  ]) {
    const b = make("button", level === value ? "on" : "", label);
    b.onclick = () => onPick(level);
    seg.append(b);
  }
  return seg;
};

const renderYouSection = () => {
  const section = sectionNamed("Community") || sectionNamed("You");
  if (!section) return;
  if (words(section) !== "You") section.textContent = "You";

  // the name row keeps working; only its explanation mentioned the other app
  const nameRow = rowNamed("Name shown in the app");
  const d = nameRow?.querySelector(".d");
  if (d && !/greets you/.test(words(d))) d.textContent = "How the app greets you on Home and in the sidebar. Handy when you record your screen.";
  const input = nameRow?.querySelector("input");
  if (input && input.placeholder !== "Your name") input.placeholder = "Your name";

  const card = section.nextElementSibling;
  if (!card || !card.classList.contains("card")) return;

  // ── what Claude may do by itself ──
  let block = document.getElementById("kov-autonomy");
  if (!block) {
    block = make("div", "section-title");
    block.id = "kov-autonomy";
    const body = make("div", "card card-pad");
    body.id = "kov-autonomy-card";
    card.insertAdjacentElement("afterend", body);
    card.insertAdjacentElement("afterend", block);
  }
  block.textContent = `What ${engineName} may do by itself`;
  const autoCard = document.getElementById("kov-autonomy-card");
  if (!autoCard) return;
  const asDrawn = JSON.stringify([settings.autonomy, engineName]);
  if (autoCard.dataset.kovFor !== asDrawn) {
    autoCard.dataset.kovFor = asDrawn;
    autoCard.replaceChildren();
    for (const [key, action] of Object.entries(settings.actions)) {
      autoCard.append(
        settingsRow(
          action.label,
          // the actions are written for Claude, which is the usual engine; with Codex chosen they say so
          engineName === "Claude" ? action.detail : action.detail.replace(/\bClaudes?\b/g, (m) => (m === "Claudes" ? "Codex agents" : "Codex")),
          askOrAuto(settings.autonomy[key], async (level) => {
            settings = await call("kov:set", { autonomy: { [key]: level } });
            patch();
          }),
        ),
      );
    }
    const note = make(
      "div",
      "kov-note",
      "These are your defaults. Any project can be set differently from its own page, and a project that says nothing follows what you choose here.",
    );
    autoCard.append(note);
  }

  // ── where finished videos go ──
  let out = document.getElementById("kov-export");
  if (!out) {
    out = make("div", "section-title");
    out.id = "kov-export";
    out.textContent = "Finished videos";
    const body = make("div", "card card-pad");
    body.id = "kov-export-card";
    autoCard.insertAdjacentElement("afterend", body);
    autoCard.insertAdjacentElement("afterend", out);
  }
  const outCard = document.getElementById("kov-export-card");
  if (!outCard) return;
  if (outCard.dataset.kovFor !== settings.exportRoot) {
    outCard.dataset.kovFor = settings.exportRoot;
    outCard.replaceChildren();

    const path = make("div", "kov-path", settings.exportRoot);
    const change = make("button", "btn kov-row-act");
    change.innerHTML = ICON.folder + "<span>Change</span>";
    change.onclick = async () => {
      const picked = await call("kov:pickFolder", "Where finished videos go");
      if (!picked) return;
      settings = await call("kov:set", { exportRoot: picked });
      patch();
    };
    const right = make("div", "row gap8");
    right.append(path, change);
    outCard.append(
      settingsRow("Where finished videos go", "Each project can send its own somewhere else. This is where the rest land.", right),
    );

    const again = make("button", "btn kov-row-act");
    again.innerHTML = ICON.sparkle + "<span>Run it again</span>";
    again.onclick = () => showWelcome(true);
    outCard.append(settingsRow("The welcome", "The few questions the app asked the first time it opened.", again));
  }
};

// ── 3b. the folder every style and every film lives in ─────────────────────────────────────────────────────
// Settings → Folders used to only open the folder. On a second computer
// the films are rarely in the same place, so here it can be moved. The sheet says plainly that nothing is
// copied: a person who expects a move and gets a redirect would think the app had lost their work.

let folderSheetOpen = false;

const openFolderSheet = async () => {
  if (folderSheetOpen) return;
  folderSheetOpen = true;
  // if this fails the sheet never gets built, so the flag has to come back down or the button dies for good
  let now;
  try {
    now = await call("kov:folder");
  } catch (err) {
    folderSheetOpen = false;
    alert(`The app could not read where your projects live.\n\n${String(err?.message || err)}`);
    return;
  }

  const root = make("div", "kov-welcome");
  const box = make("div", "kov-welcome-box kov-sheet");
  root.append(box);
  const shut = () => {
    folderSheetOpen = false;
    root.remove();
  };
  root.onclick = (e) => {
    if (e.target === root) shut();
  };
  document.addEventListener("keydown", function esc(e) {
    if (e.key !== "Escape") return;
    document.removeEventListener("keydown", esc);
    shut();
  });
  document.body.append(root);

  let problem = "";
  const draw = () => {
    box.replaceChildren();
    box.append(make("h2", null, "Where your work lives"));
    box.append(
      make(
        "div",
        "kov-sub",
        "One folder holds every style you install and every film you make. This is the folder the app reads and writes.",
      ),
    );

    const body = make("div", "kov-step-body");
    const card = make("div", "card card-pad");
    const where = make("div", "kov-path", now.path);
    where.style.maxWidth = "100%";
    card.append(
      settingsRow(
        now.isDefault ? "The folder the app picked" : "The folder you chose",
        now.styles
          ? `${now.styles} ${now.styles === 1 ? "style folder" : "style folders"} in it right now.`
          : "Nothing in it yet. The app fills it as you install styles.",
        where,
      ),
    );
    body.append(card);
    body.append(
      make(
        "div",
        "kov-note",
        "Choosing another folder does not move or copy anything. The app simply looks in the new place; everything in this one stays on disk, and choosing it again brings it all back.",
      ),
    );
    if (problem) {
      const bad = make("div", "kov-note", problem);
      bad.style.color = "var(--bad)";
      body.append(bad);
    }
    box.append(body);

    const move = async (dir) => {
      problem = "";
      try {
        now = await call("kov:setFolder", dir);
        // every style, project and render on screen was worked out from the old folder, so the page is read again
        location.reload();
      } catch (err) {
        problem = String(err?.message || err);
        draw();
      }
    };

    const foot = make("div", "kov-welcome-foot");
    const right = make("div", "row gap8");
    if (!now.isDefault) {
      const back = make("button", "btn");
      back.textContent = "Use the default again";
      back.onclick = () => move("");
      right.append(back);
    }
    const pick = make("button", "btn primary");
    pick.innerHTML = ICON.folder + "<span>Choose a folder</span>";
    pick.onclick = async () => {
      const picked = await call("kov:pickFolder", "Where your styles and films live");
      if (picked) move(picked);
    };
    const done = make("button", "btn");
    done.textContent = "Close";
    done.onclick = shut;
    right.append(pick);
    foot.append(done, right);
    box.append(foot);
  };
  draw();
};

const addFolderButton = () => {
  const row = rowNamed("Your projects");
  if (!row || row.querySelector("#kov-move-projects")) return;
  const open = row.querySelector("button");
  if (!open) return;
  const b = make("button", "btn kov-row-act");
  b.id = "kov-move-projects";
  b.innerHTML = ICON.folder + "<span>Change</span>";
  b.onclick = openFolderSheet;
  open.insertAdjacentElement("beforebegin", b);
};

// ── 4. one project's own settings ──────────────────────────────────────────────────────────────────────────
// The editor's top bar gets a button that opens this. What is set here beats the defaults in Settings, and an
// action left on "Default" simply follows them.

const GEAR = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.14.35.4.63.73.8H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`;

const addProjectButton = () => {
  const bar = document.querySelector(".ed-top");
  if (!bar || bar.querySelector("#kov-project-btn")) return;
  const b = make("button", "ed-panel-btn");
  b.id = "kov-project-btn";
  b.title = `What ${engineName} may do in this project, and where its videos go`;
  b.innerHTML = `${GEAR}<span>Project</span>`;
  b.onclick = openProjectSheet;
  bar.append(b);
};

let sheetOpen = false;

const openProjectSheet = async () => {
  if (sheetOpen) return;
  const id = await call("kov:current");
  if (!id) return;
  sheetOpen = true;

  let own = await call("kov:project", id);
  const kind = own.kind || "";
  const thumb = { title: words(document.querySelector(".ed-title")) || "", place: "auto", made: null, error: "" };
  let made = null; // the video just started in this series
  let madeError = "";
  const root = make("div", "kov-welcome");
  const box = make("div", "kov-welcome-box kov-sheet");
  root.append(box);
  root.onclick = (e) => {
    if (e.target === root) shut();
  };
  const shut = () => {
    sheetOpen = false;
    root.remove();
  };
  document.addEventListener("keydown", function esc(e) {
    if (e.key !== "Escape") return;
    document.removeEventListener("keydown", esc);
    shut();
  });
  document.body.append(root);

  const draw = () => {
    box.replaceChildren();
    box.append(make("h2", null, "This project"));
    box.append(
      make(
        "div",
        "kov-sub",
        "What you set here holds for this project only. Anything left on Default follows your settings for the whole app.",
      ),
    );

    const body = make("div", "kov-step-body");

    // ── the series this video belongs to ──
    body.append(make("div", "section-title", "Series"));
    const seriesCard = make("div", "card card-pad");
    const seriesField = make("input", "input");
    seriesField.placeholder = "No series";
    seriesField.maxLength = 60;
    seriesField.value = own.series || "";
    seriesField.onchange = async () => {
      own = await call("kov:setProject", id, { series: seriesField.value });
      draw();
    };
    seriesCard.append(
      settingsRow(
        "This video is part of",
        `${engineName} keeps videos in a series looking and sounding like one another: the same voice, the same pace, the same way of opening and ending.`,
        sized(seriesField, 240),
      ),
    );
    const another = make("button", "btn kov-row-act");
    another.innerHTML = ICON.plus + "<span>Start another one</span>";
    another.onclick = async () => {
      another.disabled = true;
      another.querySelector("span").textContent = "Starting…";
      try {
        made = await call("kov:newInSeries", id, "");
        madeError = "";
      } catch (err) {
        madeError = String(err.message || err);
      }
      draw();
    };
    seriesCard.append(
      settingsRow(
        "Another video in this series",
        "Same style, same shape, same settings — and its own chat, its own preview and its own folder, so nothing here is disturbed.",
        another,
      ),
    );
    if (made) seriesCard.append(make("div", "kov-note", `“${made.title}” is ready and waiting in Projects.`));
    if (madeError) seriesCard.append(make("div", "kov-note", madeError));
    body.append(seriesCard);

    body.append(make("div", "section-title", `What ${engineName} may do here`));
    const card = make("div", "card card-pad");
    for (const [key, action] of Object.entries(settings.actions)) {
      const chosen = own.own?.autonomy?.[key] || "inherit";
      const seg = make("div", "seg");
      const globalWord = settings.autonomy[key] === "auto" ? `${engineName} decides` : "Ask me";
      for (const [level, label] of [
        ["inherit", `Default · ${globalWord}`],
        ["ask", "Ask me"],
        ["auto", `${engineName} decides`],
      ]) {
        const b = make("button", level === chosen ? "on" : "", label);
        b.onclick = async () => {
          own = await call("kov:setProject", id, { autonomy: { [key]: level } });
          draw();
        };
        seg.append(b);
      }
      card.append(settingsRow(action.label, action.detail, seg));
    }
    body.append(card);

    body.append(make("div", "section-title", "Where this project's videos go"));
    const outCard = make("div", "card card-pad");
    const path = make("div", "kov-path", own.exportDir || settings.exportRoot);
    const right = make("div", "row gap8");
    const pick = make("button", "btn kov-row-act");
    pick.innerHTML = ICON.folder + "<span>Change</span>";
    pick.onclick = async () => {
      const picked = await call("kov:pickFolder", "Where this project's videos go");
      if (!picked) return;
      own = await call("kov:setProject", id, { exportDir: picked });
      draw();
    };
    right.append(path, pick);
    if (own.exportDir) {
      const clear = make("button", "btn", "Use the default");
      clear.onclick = async () => {
        own = await call("kov:setProject", id, { exportDir: "" });
        draw();
      };
      right.append(clear);
    }
    outCard.append(
      settingsRow(
        own.exportDir ? "This project's own folder" : "The folder for everything",
        own.exportDir ? "Finished videos from this project are copied here." : "This project has no folder of its own, so its videos go where the rest do.",
        right,
      ),
    );
    body.append(outCard);

    // ── the thumbnail ──
    body.append(make("div", "section-title", "Thumbnail"));
    const thumbCard = make("div", "card card-pad");
    const field = make("input", "input");
    field.placeholder = "The words on the thumbnail";
    field.maxLength = 120;
    field.value = thumb.title;
    field.oninput = () => (thumb.title = field.value);
    // where the words sit. Left alone, the app puts them wherever the picture is quietest.
    const where = make("select", "input");
    where.style.width = "132px";
    for (const [value, label] of [
      ["auto", "Words: auto"],
      ["left", "Words: left"],
      ["right", "Words: right"],
      ["top", "Words: top"],
      ["bottom", "Words: bottom"],
    ]) {
      const o = make("option", null, label);
      o.value = value;
      where.append(o);
    }
    where.value = thumb.place || "auto";
    where.onchange = () => (thumb.place = where.value);
    const makeBtn = make("button", "btn primary kov-row-act");
    makeBtn.innerHTML = ICON.sparkle + "<span>Make it</span>";
    makeBtn.onclick = async () => {
      makeBtn.disabled = true;
      makeBtn.querySelector("span").textContent = "Making…";
      try {
        thumb.made = await call("kov:thumbnail", { projectId: id, title: thumb.title || "", place: thumb.place || "auto" });
        thumb.error = "";
      } catch (err) {
        thumb.error = String(err.message || err);
      }
      draw();
    };
    field.style.width = "260px";
    const line = make("div");
    line.style.cssText = "display:flex;gap:8px;align-items:center;flex:none";
    line.append(field, where, makeBtn);
    thumbCard.append(
      settingsRow(
        "A picture made to be clicked",
        `Built in the style of this video — its own liveliest still, its own colour — with the words over it, ${/vertical|tall|short/i.test(kind) ? "1080 × 1920 for a Short, clear of the buttons a phone puts on top" : "1280 × 720 for YouTube, clear of the duration badge"}. It is written beside the video and copied where your finished videos go.`,
        line,
      ),
    );
    if (thumb.error) thumbCard.append(make("div", "kov-note", thumb.error));
    if (thumb.made) {
      const img = make("img", "kov-thumb");
      img.src = thumb.made.url;
      thumbCard.append(img);
      thumbCard.append(make("div", "kov-note", `Written to ${thumb.made.path}${thumb.made.copiedTo ? `, and copied to ${thumb.made.copiedTo}` : ""}.`));
    }
    body.append(thumbCard);

    box.append(body);

    const foot = make("div", "kov-welcome-foot");
    const done = make("button", "btn primary", "Done");
    done.onclick = shut;
    foot.append(done);
    box.append(foot);
  };

  draw();
};

// ── 5. the welcome ─────────────────────────────────────────────────────────────────────────────────────────
const PRESETS = {
  careful: {
    k: "Ask me everything",
    d: "Nothing that spends your credits or starts a long render happens until you have seen it and said yes.",
    autonomy: { "voice.generate": "ask", "music.generate": "ask", "image.generate": "ask", "render.draft": "ask", "render.final": "ask", helpers: "ask" },
  },
  // {who} is the engine the person picked a step earlier: Claude, or Codex
  balanced: {
    k: "Ask me about money and the final render",
    d: "{who} works through drafts on its own and stops at anything that costs credits or takes an hour. A good place to start.",
    autonomy: { "voice.generate": "ask", "music.generate": "ask", "image.generate": "ask", "render.draft": "auto", "render.final": "ask", helpers: "auto" },
  },
  handsoff: {
    k: "Let {who} work",
    d: "Voices, music and pictures get made when a step needs them, and {who} tells you what each one cost. Only the final render still waits for you.",
    autonomy: { "voice.generate": "auto", "music.generate": "auto", "image.generate": "auto", "render.draft": "auto", "render.final": "ask", helpers: "auto" },
  },
};

let welcomeOpen = false;

const showWelcome = async (again = false) => {
  if (welcomeOpen) return;
  welcomeOpen = true;

  let engineNow = "claude";
  try {
    engineNow = (await call("settings:get")).engine === "codex" ? "codex" : "claude";
  } catch {}
  const answers = { name: settings.name || "", engine: engineNow, preset: "balanced", exportRoot: settings.exportRoot };
  // what is actually on this computer, asked for once and filled in as the answers come back
  const found = { claude: null, codex: null };
  const look = () => {
    for (const id of ["claude", "codex"]) {
      call(`${id}:status`)
        .then((s) => {
          found[id] = s;
          if (welcomeOpen) draw();
        })
        .catch(() => {
          found[id] = { installed: false, loggedIn: false };
          if (welcomeOpen) draw();
        });
    }
  };
  look();
  let step = 0;

  const root = make("div", "kov-welcome");
  const box = make("div", "kov-welcome-box");
  root.append(box);
  document.body.append(root);

  const close = () => {
    welcomeOpen = false;
    root.remove();
  };

  const steps = [
    // 0 — the name
    () => {
      const mark = make("div", "kov-welcome-mark");
      mark.innerHTML = `<img src="./assets/logo-9L1hqsRv.png" alt="">`;
      const body = make("div", "kov-step-body");
      const input = make("input", "input");
      input.placeholder = "Your name";
      input.maxLength = 40;
      input.value = answers.name;
      input.oninput = () => (answers.name = input.value);
      input.onkeydown = (e) => {
        if (e.key === "Enter") go(1);
      };
      body.append(input);
      setTimeout(() => input.focus(), 60);
      return {
        mark,
        title: again ? "Let's go over your setup" : "Welcome to KovStudio",
        sub: "This is your own studio for making narrated videos. Five short questions and it is yours.\n\nWhat should the app call you?",
        body,
        next: "Continue",
      };
    },

    // 1 — which AI program does the work: the person's own Claude Code, or their own Codex
    () => {
      const body = make("div", "kov-step-body");
      const WHO = {
        claude: { k: "Claude", d: "Runs on your own Claude plan. You sign in with Claude, not with this app.", what: "Claude Code" },
        codex: { k: "Codex", d: "Runs on your own ChatGPT plan. You sign in with ChatGPT, not with this app.", what: "Codex" },
      };
      for (const [id, w] of Object.entries(WHO)) {
        const s = found[id];
        const state = !s
          ? "Looking on this computer…"
          : s.loggedIn
            ? `Found${s.version ? ` ${s.version}` : ""} · signed in`
            : s.installed
              ? `${w.what} is here, but not signed in yet. Home signs you in.`
              : `Not on this computer yet. Home installs ${w.what} for you.`;
        const b = make("button", `kov-choice${answers.engine === id ? " on" : ""}`);
        b.innerHTML = `<span class="kov-tick"></span><span class="grow"><span class="kov-k">${w.k}</span><div class="kov-d">${w.d}</div><div class="kov-d">${state}</div></span>`;
        b.onclick = () => {
          answers.engine = id;
          draw();
        };
        body.append(b);
      }
      return {
        title: "Who makes your videos?",
        sub: "The app does not have an AI of its own: it drives yours, on your own plan. Pick the one you pay for. You can change it later in Settings, and nothing is lost when you do.",
        body,
        next: "Continue",
      };
    },

    // 2 — how much Claude may do by itself
    () => {
      const body = make("div", "kov-step-body");
      const who = answers.engine === "codex" ? "Codex" : "Claude";
      const said = (s) => s.replace(/\{who\}/g, who);
      for (const [id, p] of Object.entries(PRESETS)) {
        const b = make("button", `kov-choice${answers.preset === id ? " on" : ""}`);
        b.innerHTML = `<span class="kov-tick"></span><span class="grow"><span class="kov-k">${said(p.k)}</span><div class="kov-d">${said(p.d)}</div></span>`;
        b.onclick = () => {
          answers.preset = id;
          draw();
        };
        body.append(b);
      }
      return {
        title: `How much should ${who} do on its own?`,
        sub: `Making a video takes dozens of steps. Choose how often ${who} stops to check with you. You can change any of this later, for the whole app or for one project.`,
        body,
        next: "Continue",
      };
    },

    // 3 — where the finished videos go
    () => {
      const body = make("div", "kov-step-body");
      const path = make("div", "kov-path", answers.exportRoot);
      path.style.maxWidth = "100%";
      const pick = make("button", "btn kov-row-act");
      pick.innerHTML = ICON.folder + "<span>Choose a folder</span>";
      pick.onclick = async () => {
        const picked = await call("kov:pickFolder", "Where finished videos go");
        if (picked) {
          answers.exportRoot = picked;
          draw();
        }
      };
      body.append(path, make("div", "kov-note", "The app creates the folder if it is not there yet."), pick);
      return {
        title: "Where should finished videos go?",
        sub: "When a video is done the app copies it here, so you never have to go looking for the file.",
        body,
        next: "Continue",
      };
    },

    // 4 — what happens next
    () => {
      const body = make("div", "kov-step-body");
      const list = make("div", "card card-pad");
      for (const [n, line] of [
        ["1", "Home checks what your computer still needs and installs it for you."],
        ["2", "Styles is where you pick how your videos look. Install the ones you want."],
        ["3", `New project, and tell ${answers.engine === "codex" ? "Codex" : "Claude"} the video you want. It writes, shoots and renders it.`],
      ]) {
        const row = make("div", "setrow");
        const num = make("b", null, n);
        num.style.cssText = "width:18px;flex:none";
        row.append(num, make("div", "grow", line));
        list.append(row);
      }
      body.append(list);
      return { title: `You're set${answers.name ? `, ${answers.name.split(" ")[0]}` : ""}.`, sub: "Here is the shortest way to your first video.", body, next: "Open the app" };
    },
  ];

  const go = async (to) => {
    if (to >= steps.length) {
      const chosen = PRESETS[answers.preset];
      await call("kov:set", { name: answers.name, autonomy: chosen.autonomy, exportRoot: answers.exportRoot, onboarded: true });
      // the interface greets you by the name it already knows about, and runs the engine chosen here
      try {
        await call("settings:set", { nickname: answers.name, engine: answers.engine });
      } catch {}
      settings = await call("kov:get");
      await readEngine();
      close();
      patch();
      return;
    }
    step = Math.max(0, to);
    draw();
  };

  const draw = () => {
    const s = steps[step]();
    box.replaceChildren();
    if (s.mark) box.append(s.mark);
    box.append(make("h2", null, s.title));
    const sub = make("div", "kov-sub");
    sub.style.whiteSpace = "pre-line";
    sub.textContent = s.sub;
    box.append(sub, s.body);

    const foot = make("div", "kov-welcome-foot");
    const dots = make("div", "kov-dots");
    steps.forEach((_, i) => {
      const d = make("i", i === step ? "on" : "");
      dots.append(d);
    });
    foot.append(dots);
    if (step > 0) {
      const back = make("button", "btn", "Back");
      back.onclick = () => go(step - 1);
      foot.append(back);
    }
    const next = make("button", "btn primary", s.next);
    next.onclick = () => go(step + 1);
    foot.append(next);
    box.append(foot);
  };

  draw();
};

// ── keeping it applied ─────────────────────────────────────────────────────────────────────────────────────
let queued = false;
const patch = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!settings) return;
    try {
      removeTheOldApp();
      keepTextTrue();
      readEngineFromPage();
      renderYouSection();
      addFolderButton();
      addProjectButton();
    } catch (err) {
      console.error("KovStudio layer:", err);
    }
  });
};

const start = async () => {
  settings = await call("kov:get");
  await readEngine();
  new MutationObserver(patch).observe(document.body, { childList: true, subtree: true });
  patch();
  if (!settings.onboarded) setTimeout(() => showWelcome(false), 400);
};

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
else start();
