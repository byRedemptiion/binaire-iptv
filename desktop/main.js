const { app, BrowserWindow, shell, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const https = require("https");
const { spawn } = require("child_process");
const net = require("net");

let mainWin = null;
let mpv = null;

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

// ---------- Lecteur mpv (moteur de VLC) : son AC3/DTS, pistes audio & sous-titres ----------
function mpvPath() {
  const packaged = path.join(process.resourcesPath || "", "mpv.exe");
  if (fs.existsSync(packaged)) return packaged;
  const dev = path.join(__dirname, "resources", "mpv.exe");
  return fs.existsSync(dev) ? dev : null;
}
ipcMain.handle("mpv-available", () => !!mpvPath());

// Position de lecture suivie via le canal IPC de mpv (pour les reprises).
let mpvState = { pos: 0, dur: 0 }, mpvSock = null, mpvLastReply = 0;
function mpvClosed() {
  const d = { pos: mpvState.pos || 0, dur: mpvState.dur || 0 };
  try { if (mpvSock) mpvSock.destroy(); } catch (e) {}
  mpvSock = null; mpvState = { pos: 0, dur: 0 };
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("mpv-closed", d);
}
function watchMpv(pipe, tries = 0) {
  const sock = net.connect(pipe);
  let poll = null;
  sock.on("connect", () => {
    mpvSock = sock; mpvLastReply = Date.now();
    // Interrogation toutes les 5 s (léger) au lieu d'un message à chaque image.
    const ask = () => {
      try {
        sock.write(JSON.stringify({ command: ["get_property", "time-pos"], request_id: 1 }) + "\n");
        sock.write(JSON.stringify({ command: ["get_property", "duration"], request_id: 2 }) + "\n");
      } catch (e) {}
    };
    ask(); poll = setInterval(ask, 5000);
  });
  sock.on("close", () => { if (poll) clearInterval(poll); poll = null; });
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line);
        if (m.request_id === 1 || m.request_id === 2) mpvLastReply = Date.now();
        if (typeof m.data === "number" && m.error === "success") {
          if (m.request_id === 1) mpvState.pos = m.data;
          if (m.request_id === 2) mpvState.dur = m.data;
        }
      } catch (e) {}
    }
  });
  sock.on("error", () => { if (mpvSock !== sock && tries < 25 && mpv) setTimeout(() => watchMpv(pipe, tries + 1), 200); });
}

function stopMpv(why = "") { mpvOpts = null; if (mpv) { crashLog("Arrêt de mpv demandé par l'appli " + why); try { mpv.removeAllListeners("exit"); mpv.kill(); } catch (e) {} mpv = null; mpvClosed(); } }

ipcMain.handle("mpv-stop", () => stopMpv("(bouton stop)"));

function mpvConfigDir() {
  const packaged = path.join(process.resourcesPath || "", "mpvconf");
  if (fs.existsSync(packaged)) return packaged;
  const dev = path.join(__dirname, "resources", "mpvconf");
  return fs.existsSync(dev) ? dev : null;
}

// Surveillance anti-figeage : si mpv ne répond plus (ou plante), on relance le même film
// au même endroit, sans action de l'utilisateur. 3 relances max par lecture.
let mpvOpts = null, mpvRestarts = 0, mpvWatchdog = null;
function restartMpv(reason) {
  if (!mpvOpts || mpvRestarts >= 3) { crashLog("Relance abandonnée (" + reason + ")"); return false; }
  mpvRestarts++;
  const at = Math.max(0, (mpvState.pos || 0) - 3);
  crashLog("Relance auto n°" + mpvRestarts + " (" + reason + ") à " + Math.round(at) + " s");
  const old = mpv; mpv = null;
  try { if (old) { old.removeAllListeners("exit"); old.kill(); } } catch (e) {}
  try { if (mpvSock) mpvSock.destroy(); } catch (e) {}
  mpvSock = null;
  const o = Object.assign({}, mpvOpts, mpvOpts.live ? {} : { start: at });
  return launchMpv(o, true).ok;
}
function startWatchdog() {
  if (mpvWatchdog) return;
  mpvWatchdog = setInterval(() => {
    if (!mpv || !mpvSock || !mpvLastReply) return;
    if (Date.now() - mpvLastReply > 12000) restartMpv("mpv ne répond plus depuis 12 s");
  }, 5000);
}

ipcMain.handle("mpv-play", (_e, opts) => {
  if (!mpvPath() || !mainWin) return { ok: false, error: "mpv indisponible" };
  stopMpv();
  mpvRestarts = 0;
  return launchMpv(opts, false);
});

function launchMpv(opts, isRestart) {
  const bin = mpvPath();
  mpvOpts = opts; mpvLastReply = 0;
  // mpv en fenêtre propre (l'intégration --wid rend un écran noir sous Windows).
  const cfg = mpvConfigDir();
  const args = [
    "--force-window=immediate",
    "--keep-open=no",
    // Moteur d'affichage CLASSIQUE et stable : "gpu-next" (libplacebo) plante au bout
    // de quelques minutes sur les flux IPTV live aux horodatages irréguliers (.ts).
    "--vo=gpu",
    "--gpu-api=d3d11",
    "--cache=yes",
    "--title=Binaire IPTV — ${media-title}",
    "--geometry=92%x92%+50%+50%",
    // Reconnexion auto quand le serveur IPTV a un raté réseau (réduit les coupures).
    "--stream-lavf-o-append=reconnect=1",
    "--stream-lavf-o-append=reconnect_streamed=1",
    "--stream-lavf-o-append=reconnect_on_network_error=1",
    "--stream-lavf-o-append=reconnect_delay_max=30",
    // Délai de lecture : si plus aucune donnée n'arrive pendant 20 s, on considère la
    // connexion morte et on relance (au lieu de rester figé indéfiniment).
    "--stream-lavf-o-append=rw_timeout=20000000",
    "--network-timeout=30",
    // Pendant une pause, on continue d'envoyer du silence à la carte son : un casque sans fil
    // (ex. Logitech G733) se met en veille et mpv restait bloqué à la reprise de la lecture.
    "--audio-stream-silence=yes",
    // Écran en mode HDR sous Windows : mpv choisissait une sortie HDR (BT.2020/PQ) même pour une vidéo
    // normale, et Windows changeait la luminosité selon que la souris était sur la fenêtre ou non
    // (image plus sombre). Sortie SDR fixe = luminosité stable (les vidéos HDR sont converties proprement).
    "--d3d11-output-csp=srgb",
    // Les blocages arrivent pile quand mpv redessine l'affichage (sous-titre qui apparaît, reprise après
    // pause) : avec les pilotes AMD + écran HDR, le mode « flip » de Direct3D 11 peut se figer.
    // Mode de présentation classique, plus ancien mais beaucoup plus tolérant.
    "--d3d11-flip=no",
    "--target-colorspace-hint=no"
  ];
  const pipe = process.platform === "win32" ? "\\\\.\\pipe\\binaire-mpv-" + process.pid + "-" + Date.now() : path.join(app.getPath("temp"), "binaire-mpv-" + process.pid + "-" + Date.now() + ".sock");
  args.push("--input-ipc-server=" + pipe);
  if (cfg) args.push("--config-dir=" + cfg);        // barre uosc (audio/sous-titres) + ESC pour quitter
  else args.push("--no-config", "--osc=yes");
  // Journal de diagnostic : mpv écrit tout ici (fonctionne même pour la version fenêtrée).
  let logPath = null;
  try {
    logPath = path.join(app.getPath("userData"), "mpv-last.log");
    args.push("--log-file=" + logPath);
  } catch (e) {}
  if (opts && opts.live) {
    // Direct : cache sain (surtout PAS low-latency, qui désactive le tampon).
    args.push("--hwdec=auto-safe", "--cache-secs=20", "--demuxer-max-bytes=192MiB", "--demuxer-readahead-secs=20");
  } else {
    // Films / séries (gros fichiers 4K) : gros tampon pour absorber les à-coups réseau.
    // Décodage matériel en mode « copie » : évite le blocage de mpv observé sur les 4K
    // HEVC Dolby Vision avec le décodage matériel direct (d3d11va).
    args.push("--hwdec=auto-copy-safe", "--cache-secs=300", "--demuxer-max-bytes=512MiB", "--demuxer-max-back-bytes=128MiB", "--demuxer-readahead-secs=120",
      // Pré-chargement au démarrage + après une coupure, on attend 10 s d'avance avant de repartir
      // (au lieu de 1 s) : moins de micro-coupures quand le serveur peine à suivre (4K lourdes).
      "--cache-pause-initial=yes", "--cache-pause-wait=10");
  }
  if (opts && opts.userAgent) args.push("--user-agent=" + opts.userAgent);
  if (opts && opts.referer) args.push("--referrer=" + opts.referer);
  if (opts && Array.isArray(opts.headers)) for (const h of opts.headers) args.push("--http-header-fields-append=" + h);
  if (opts && opts.start > 0) args.push("--start=+" + Math.floor(opts.start));
  // Les versions récentes de mpv lisent le http avec libcurl, qui ignore nos réglages réseau
  // (délai max, reconnexion) : un serveur qui ne répond plus figeait mpv. « ffmpeg:// » force le lecteur
  // réseau de FFmpeg, avec reconnexion et délai de 20 s (comme avant).
  const url = /^https?:\/\//i.test(opts.url || "") ? "ffmpeg://" + opts.url : opts.url;
  args.push("--", url);
  try {
    mpv = spawn(bin, args, { windowsHide: false });
  } catch (e) { mpv = null; return { ok: false, error: e.message }; }
  mpvState = { pos: (opts && opts.start) || 0, dur: (isRestart && mpvState.dur) || 0 };
  setTimeout(() => watchMpv(pipe), 300);
  startWatchdog();
  // Trace côté app : commande + code de sortie (utile si mpv quitte tout de suite).
  try {
    if (logPath) fs.writeFileSync(logPath.replace(/mpv-last\.log$/, "mpv-cmd.log"),
      new Date().toISOString() + "\n" + bin + "\n" + args.join("\n") + "\n");
  } catch (e) {}
  mpv.on("exit", (code, sig) => {
    try {
      if (logPath) fs.appendFileSync(logPath.replace(/mpv-last\.log$/, "mpv-cmd.log"),
        "EXIT code=" + code + " sig=" + sig + " at " + new Date().toISOString() + "\n");
    } catch (e) {}
    if (code !== 0) {
      crashLog("mpv s'est arrêté seul : code=" + code + " signal=" + sig);
      mpv = null;
      if (restartMpv("plantage de mpv, code " + code)) return; // relancé au même endroit
    }
    mpv = null; mpvOpts = null; mpvClosed();
  });
  mpv.on("error", () => { mpv = null; mpvOpts = null; mpvClosed(); });
  return { ok: true };
}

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
  mainWin.on("closed", () => { crashLog("Fenêtre principale fermée"); stopMpv("(fenêtre fermée)"); mainWin = null; });
  mainWin.webContents.on("unresponsive", () => crashLog("INTERFACE ne répond plus"));
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { stopMpv("(appli fermée)"); if (process.platform !== "darwin") app.quit(); });
