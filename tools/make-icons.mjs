// Turns brand/logo.svg into every icon the app needs. Run it with Electron (it draws the SVG in a real window
// and captures it), so there is no image library to install:
//   node_modules\electron\dist\electron.exe tools\make-icons.mjs
// Writes: assets/icon.png (512), assets/logo.png (512), assets/icon.ico (16-256), dist/assets/logo-9L1hqsRv.png
// (the one the interface shows in the sidebar; its hashed name comes from the build and must stay).
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const svg = fs.readFileSync(path.join(ROOT, "brand", "logo.svg"), "utf8");
const page = `<!doctype html><meta charset="utf-8"><style>
  html,body{margin:0;padding:0;background:transparent;overflow:hidden}
  svg{display:block;width:1024px;height:1024px}
</style>${svg}`;

/** An .ico holding PNGs, which Windows has read since Vista. */
const icoFrom = (entries) => {
  const dir = Buffer.alloc(6 + entries.length * 16);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2); // 1 = icon
  dir.writeUInt16LE(entries.length, 4);
  let offset = dir.length;
  entries.forEach((e, i) => {
    const at = 6 + i * 16;
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, at); // 0 means 256
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, at + 1);
    dir.writeUInt8(0, at + 2); // colours in palette
    dir.writeUInt8(0, at + 3); // reserved
    dir.writeUInt16LE(1, at + 4); // colour planes
    dir.writeUInt16LE(32, at + 6); // bits per pixel
    dir.writeUInt32LE(e.png.length, at + 8);
    dir.writeUInt32LE(offset, at + 12);
    offset += e.png.length;
  });
  return Buffer.concat([dir, ...entries.map((e) => e.png)]);
};

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    useContentSize: true,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    webPreferences: { offscreen: false, backgroundThrottling: false },
  });
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
  await new Promise((r) => setTimeout(r, 500));
  const shot = await win.webContents.capturePage();
  if (shot.isEmpty()) {
    console.error("the capture came back empty");
    app.exit(1);
    return;
  }
  const at = (size) => (size === shot.getSize().width ? shot : shot.resize({ width: size, height: size, quality: "best" }));

  const write = (file, buf) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    console.log(`${path.relative(ROOT, file)}  ${(buf.length / 1024).toFixed(1)} kB`);
  };

  write(path.join(ROOT, "assets", "icon.png"), at(512).toPNG());
  write(path.join(ROOT, "assets", "logo.png"), at(512).toPNG());
  write(path.join(ROOT, "brand", "logo-1024.png"), shot.toPNG());
  // the interface's own copy: the file name is baked into the built bundle, so it keeps it
  const inDist = fs.readdirSync(path.join(ROOT, "dist", "assets")).find((f) => /^logo-.*\.png$/.test(f));
  if (inDist) write(path.join(ROOT, "dist", "assets", inDist), at(512).toPNG());
  else console.error("no logo-*.png in dist/assets: the sidebar mark was not replaced");

  write(path.join(ROOT, "assets", "icon.ico"), icoFrom([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: at(size).toPNG() }))));
  app.exit(0);
});
