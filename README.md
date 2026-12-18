# KovStudio

A desktop app for making narrated animated videos with your own Claude or your own Codex.

You write what you want in plain words. The agent writes the script, casts it, builds the sets, times every cut
to the narration and renders the video, while the preview beside the chat keeps up with it. The app has no AI
of its own and no subscription: it drives the one you already pay for, and the welcome asks which.

![Home](shots/10-home.png)

| | |
|---|---|
| ![Styles](shots/12-styles.png) | ![Settings](shots/17-settings.png) |
| Seven styles, installed from inside the app | Everything about how it works, in one page |
| ![The editor](shots/20-editor.png) | ![A thumbnail](shots/thumbnail-example.png) |
| A chat per video, beside the live preview | Thumbnails built in the video's own style, not grabbed from it |

> **This repository is private and stays private.** It carries the app and the style kits it installs, so one
> person can carry their own studio between their own computers. Nothing in it is meant to be shared, published
> or handed to anyone else.

---

## How it works

1. **You describe the video** in the chat, in plain words.
2. **Your agent does the work.** It is the Claude Code or Codex you already have, chosen at the welcome. It
   writes the script, casts the voices, builds the scenes in the style you picked and times every cut to the
   narration.
3. **The preview keeps up.** It sits beside the chat and updates as the agent works.
4. **You render and collect.** Finished videos are copied to the folder you chose, and the app builds a
   thumbnail in the video's own style.

The app is a shell around your agent. It has no AI of its own, no account and no subscription, and nothing that
spends your credits runs without your yes, unless you handed that action over for one project in its own panel.

**Styles.** Each style is a kit in `styles/` (story animation, explainer 2D, cartoon 3D, realistic 3D, dossier
documentary, paper collage, block story). The app installs a kit the first time you use it and fetches only the
tools that kit needs.

**Autonomy.** For each project, and overall, you choose what the agent may do without asking.

---

## Install it on another computer

### 1. Let your agent do it

Open Claude Code or Codex on the new computer and say:

> Set up KovStudio for me — `https://github.com/<your-user>/<this-repo>`

The agent clones the repository and follows the instructions it finds in it: `CLAUDE.md` for Claude Code,
`AGENTS.md` for Codex. At the end it tells you to open KovStudio from the Desktop shortcut.

Because the repository is **private**, the new computer has to be signed in to your GitHub first. Either:

- sign in once with GitHub CLI (`winget install --id GitHub.cli -e`, then `gh auth login`), or
- let `git clone` open the browser sign-in the first time (Git for Windows: `winget install --id Git.Git -e`).

The agent can install either of those for you, but the sign-in itself is yours to do.

### 2. Do it yourself

```powershell
git clone https://github.com/<your-user>/<this-repo> KovStudio
cd KovStudio
powershell -ExecutionPolicy Bypass -File setup.ps1
```

It needs nothing on the computer beforehand. It finds Node.js or fetches its own copy into `.runtime\node`,
installs Electron, checks the Electron program really unpacked (its own installer fails quietly often enough to
be worth checking), and leaves you `KovStudio.cmd` plus a shortcut on the Desktop.

### 3. First launch

Open KovStudio from the Desktop shortcut. It asks four short questions: your name, **which agent makes your
videos (Claude or Codex)**, what it may do without asking, and where finished videos go. Then Home lists what
that computer still needs, with a button for each.

The app installs ffmpeg, Node.js and uv into its own folder — no administrator password, nothing system-wide.
Blender is fetched the same way (about 400 MB), but only when you install a style that draws with it, or from
Settings → System, and never otherwise. If a tool is already on the computer the app uses it and never replaces
it. A computer where the app has run before is quicker still: it copies the tools already in its own data folder
across instead of downloading them again.

> **Agents:** do not install ffmpeg, Blender, Python or uv yourself. The app installs what it needs from its own
> Home page.

### Updating a computer

```powershell
git pull
powershell -ExecutionPolicy Bypass -File setup.ps1
```

`setup.ps1` does nothing twice, so running it again is safe.

---

## What is where

| | |
|---|---|
| `electron/` | the app itself: windows, jobs, the chat with the agent, the kits' bridge |
| `dist/` | the interface, built; `dist/kov/` is the layer that works on top of it |
| `styles/` | the seven style kits, installed from inside the app |
| `assets/`, `brand/` | the icons, and the drawing they are made from |
| `tools/` | `make-icons.mjs` — rebuilds every icon from `brand/logo.svg` |
| `shots/` | the screenshots in this README |
| `setup.ps1` | installing it on a computer |
| `CLAUDE.md`, `AGENTS.md` | the instructions Claude Code and Codex read to set it up |

Not in the repository, on purpose: `node_modules/`, `.runtime/`, `.shots/`, `KovStudio.cmd` and `*.log`.
`setup.ps1` makes them on each computer.

Your videos do **not** live here. They live in `%USERPROFILE%\KovStudio\<style>\`, one folder per style — or
wherever you point the app in Settings → Your projects — and finished ones are copied wherever you choose.

---

## Working on it

```powershell
npm start
```

Photograph every screen, to see what a change did without clicking through it:

```powershell
node_modules\electron\dist\electron.exe . --kov-shots=.shots\light
```

It walks the sidebar, opens a project, opens the project panel, makes a thumbnail, and writes a PNG per screen
plus a `report.json` listing anything the page reported as broken.

Rebuild the icons after changing `brand/logo.svg`:

```powershell
node_modules\electron\dist\electron.exe tools\make-icons.mjs
```
