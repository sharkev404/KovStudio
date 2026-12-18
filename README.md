<div align="center">

<img src="brand/logo-1024.png" alt="KovStudio" width="120" />

# KovStudio

### Narrated animated videos, made by your own AI. Free. Always.

Tools like this are sold for **$50 and up**. KovStudio does the same job and costs nothing.<br/>
No subscription, no account, no AI bundled in: it drives the **Claude Code** or **Codex** you already use.

<br/>

<img src="shots/10-home.png" alt="KovStudio home" width="860" />

</div>

---

## What it does

You describe the video in plain words. Your agent does the rest:

- **writes the script** and casts the voices,
- **builds the scenes** in the visual style you picked,
- **times every cut** to the narration, word by word,
- **renders the video** and makes a **designed thumbnail** for it,

while a live preview beside the chat keeps up with each change.

<div align="center">

| | |
|:---:|:---:|
| <img src="shots/20-editor.png" alt="The editor" /> | <img src="shots/12-styles.png" alt="The styles" /> |
| **A chat per video**, beside the live preview | **Seven styles**, installed from inside the app |
| <img src="shots/thumbnail-example.png" alt="A thumbnail" /> | <img src="shots/17-settings.png" alt="Settings" /> |
| **Thumbnails** built in the video's own style | **Settings**: everything about how it works, in one page |

</div>

---

## The seven styles

Each style is a kit in [`styles/`](styles). The app installs a kit the first time you use it, and fetches only
what that kit needs.

| Style | What you get | Adds |
|---|---|---|
| **Documentary** | Archival evidence-wall documentaries: a camera over a night-teal map, photographs pinned with red string, documents with pen circles and stamps | 140 MB |
| **Block Story** | Vertical story shorts in a bright blocky 3D world, made in Blender | 275 MB |
| **Realistic 3D** | Realistic 3D shorts with game-CG people who walk, gesture, blink and react | 590 MB |
| **2D Explainer** | Glowing flat 2D explainers, every cut timed to your voice, from 30 seconds to 12 minutes | 145 MB |
| **Story Animation** | Two named 2D styles drawn in code: a stickman "what if…" explainer and a dark inner-voice short | 80 MB |
| **3D Cartoon** | Toon-lit 3D stories with an original flat-drawn cast and thick ink outlines | 95 MB |
| **Paper Collage** | Paper-collage motion graphics, torn, stamped and springy | 25 MB |

On top of those, **Style Lab** takes 1 to 5 videos of a look you like, works out how it is drawn, lit and
animated, and rebuilds it as a style of your own.

Every style shares one engine (about 110 MB) and one render browser (about 200 MB), downloaded once.

---

## Why it is different

- **Free, with nothing hidden.** No license key, no tier, no credits to buy from anyone.
- **Your AI, not ours.** There is no bundled model. The welcome asks whether your videos are made by Claude or
  by Codex, and the app drives that one.
- **You stay in charge.** Nothing that spends your credits runs without your yes, unless you handed that action
  over for one project in its own panel. You choose what the agent may do without asking, per project and
  overall.
- **Installs itself.** No administrator password and nothing system-wide: every tool lands in the app's own
  folder, and only the ones your styles use.
- **Your computers, your videos.** Finished videos are copied to the folder you choose.

---

## Install it with your agent

Open **Claude Code** or **Codex** on the computer where you want it, and say:

> **Set up KovStudio for me** — `https://github.com/sharkev404/KovStudio`

The agent clones the repository and follows the instructions it finds in it: [`CLAUDE.md`](CLAUDE.md) for Claude
Code, [`AGENTS.md`](AGENTS.md) for Codex. A few minutes later it tells you to open KovStudio from the Desktop
shortcut. It needs nothing on the computer beforehand.

> The computer needs access to this repository. If it asks, sign in to GitHub once
> (`winget install --id GitHub.cli -e`, then `gh auth login`).

### Or do it yourself

```powershell
git clone https://github.com/sharkev404/KovStudio KovStudio
cd KovStudio
powershell -ExecutionPolicy Bypass -File setup.ps1
```

`setup.ps1` finds Node.js or fetches its own copy, installs Electron, checks that the Electron program really
unpacked (its own installer fails quietly often enough to be worth checking), and leaves you `KovStudio.cmd`
plus a shortcut on the Desktop.

### First launch

Open KovStudio from the Desktop shortcut. It asks four short questions:

1. your name,
2. **which agent makes your videos: Claude or Codex**,
3. what it may do without asking,
4. where finished videos go.

Then **Home** lists what that computer still needs, with a button for each. The app installs ffmpeg, Node.js and
uv into its own folder. Blender (about 400 MB) is fetched the same way, but only when you install a style that
draws with it, or from Settings → System, and never otherwise. If a tool is already on the computer the app
uses it and never replaces it.

> **Agents:** do not install ffmpeg, Blender, Python or uv yourself. The app installs what it needs from its own
> Home page.

### Updates

New versions land here. On any computer:

```powershell
git pull
powershell -ExecutionPolicy Bypass -File setup.ps1
```

`setup.ps1` does nothing twice, so running it again is safe.

---

## What is where

| | |
|---|---|
| [`electron/`](electron) | the app itself: windows, jobs, the chat with the agent, the kits' bridge |
| [`dist/`](dist) | the interface, built; `dist/kov/` is the layer that works on top of it |
| [`styles/`](styles) | the seven style kits, installed from inside the app |
| [`assets/`](assets), [`brand/`](brand) | the icons, and the drawing they are made from |
| [`tools/`](tools) | `make-icons.mjs` — rebuilds every icon from `brand/logo.svg` |
| [`shots/`](shots) | the screenshots in this page |
| `setup.ps1` | installing it on a computer |
| `CLAUDE.md`, `AGENTS.md` | the instructions Claude Code and Codex read to set it up |

`setup.ps1` makes `node_modules/`, `.runtime/` and `KovStudio.cmd` on each computer; they are not kept here.

Your videos do **not** live in the repository. They live in `%USERPROFILE%\KovStudio\<style>\`, one folder per
style, or wherever you point the app in Settings → Your projects.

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
