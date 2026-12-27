const { app, BrowserWindow, shell, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const https = require("https");
const { spawn } = require("child_process");

let mainWin = null;

// Journal de plantage : qui s'arrête, quand et pourquoi (userData/binaire-crash.log).
function crashLog(msg) {
  try {
    const f = path.join(app.getPath("userData"), "binaire-crash.log");
    try { if (fs.statSync(f).size > 512 * 1024) fs.unlinkSync(f); } catch (e) {}
    fs.appendFileSync(f, new Date().toISOString() + " " + msg + "\n");
  } catch (e) {}
}
process.on("uncaughtException", (e) => crashLog("ERREUR processus principal : " + (e && e.stack || e)));
process.on("unhandledRejection", (e) => crashLog("PROMESSE rejetée (principal) : " + (e && e.stack || e)));
app.on("render-process-gone", (_e, _wc, d) => crashLog("INTERFACE arrêtée : " + JSON.stringify(d)));
app.on("child-process-gone", (_e, d) => crashLog("PROCESSUS Electron arrêté : " + JSON.stringify(d)));
app.on("before-quit", () => crashLog("Fermeture de l'appli"));
ipcMain.on("rlog", (_e, m) => crashLog("INTERFACE : " + String(m).slice(0, 2000)));

// Requête HTTP côté Node : contrôle total des en-têtes (Cookie/UA pour Stalker), pas de CORS.
function httpGet(url, headers = {}, redirects = 0) {
  return new Promise((resolve) => {
    let lib, u;
    try { u = new URL(url); } catch (e) { return resolve({ ok: false, status: 0, body: "", error: "URL invalide" }); }
    lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, { method: "GET", headers, timeout: 20000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 5) {
        res.resume();
        return resolve(httpGet(new URL(res.headers.location, u).toString(), headers, redirects + 1));
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, status: 0, body: "", error: "timeout" }); });
    req.on("error", (e) => resolve({ ok: false, status: 0, body: "", error: e.message }));
    req.end();
  });
}
ipcMain.on("app-version", (e) => { e.returnValue = app.getVersion(); });

// ---------- Mises à jour : release GitHub « windows-latest » (version dans la description) ----------
const RELEASE_API = "https://api.github.com/repos/byRedemptiion/binaire-iptv/releases/tags/windows-latest";
const newer = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
ipcMain.handle("update-check", async () => {
  const r = await httpGet(RELEASE_API, { "User-Agent": "Binaire-IPTV", Accept: "application/vnd.github+json" });
  if (!r.ok) return null;
  try {
    const j = JSON.parse(r.body);
    const m = /version\s*:?\s*v?(\d+\.\d+\.\d+)/i.exec(j.body || "");
    const asset = (j.assets || []).find((a) => /Installeur\.exe$/i.test(a.name));
    if (!m || !asset) return null;
    return { version: m[1], url: asset.browser_download_url, newer: newer(m[1], app.getVersion()),
      portable: !!process.env.PORTABLE_EXECUTABLE_FILE || !app.isPackaged };
  } catch (e) { return null; }
});
function download(url, dest, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "Binaire-IPTV" } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 6) {
        res.resume(); return resolve(download(new URL(res.headers.location, url).toString(), dest, onProgress, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error("HTTP " + res.statusCode)); }
      const total = +res.headers["content-length"] || 0; let got = 0;
      const out = fs.createWriteStream(dest);
      res.on("data", (c) => { got += c.length; if (total) onProgress(Math.round(got * 100 / total)); });
      res.pipe(out); out.on("finish", () => out.close(() => resolve(dest))); out.on("error", reject);
    }).on("error", reject);
  });
}
ipcMain.handle("update-install", async (e, url) => {
  try {
    const dest = path.join(app.getPath("temp"), "Binaire-IPTV-Installeur.exe");
    await download(url, dest, (p) => { try { e.sender.send("update-progress", p); } catch (_) {} });
    crashLog("MAJ : installation de " + url);
    // Installation silencieuse puis relance automatique de l'appli.
    spawn(dest, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" }).unref();
    setTimeout(() => app.quit(), 500);
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle("http-get", (_e, url, headers) => httpGet(url, headers || {}));

// ---------- Lecteur (mpv) : intégré dans la fenêtre avec les mêmes boutons que l'appli Android ----------
const createPlayerHost = require("./playerhost");
// Autotest du lecteur (utilisé par la compilation automatique) : `Binaire IPTV.exe --selftest`.
const SELFTEST = process.argv.includes("--selftest");
const selftestHooks = {};
const player = createPlayerHost({ app, getMainWin: () => mainWin, crashLog, resourcesPath: process.resourcesPath, hooks: selftestHooks });

function createWindow() {
  mainWin = new BrowserWindow({
    width: 1320, height: 840, minWidth: 1000, minHeight: 640,
    backgroundColor: "#070912", autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true, nodeIntegration: false,
      webSecurity: false
    }
  });
  mainWin.maximize();
  mainWin.loadFile(path.join(__dirname, "renderer", "index.html"));
  mainWin.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  mainWin.on("closed", () => { crashLog("Fenêtre principale fermée"); player.destroy(); mainWin = null; });
  mainWin.webContents.on("unresponsive", () => crashLog("INTERFACE ne répond plus"));
}

app.whenReady().then(() => {
  createWindow();
  if (SELFTEST) require("./selftest")({ app, player, getMainWin: () => mainWin, hooks: selftestHooks });
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { player.stop("appli fermée"); if (process.platform !== "darwin") app.quit(); });
