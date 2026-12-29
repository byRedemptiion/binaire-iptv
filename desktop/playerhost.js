// Lecteur vidéo de Binaire IPTV sur PC (processus principal).
//
// Deux modes :
//  - « intégré » (par défaut) : la vidéo s'affiche DANS la fenêtre Binaire, avec les mêmes boutons que
//    l'appli Android. mpv dessine la vidéo dans une fenêtre sans bord posée exactement sur la zone de
//    l'appli, et nos commandes sont une fenêtre transparente par-dessus (player/). Les deux sont
//    « possédées » par la fenêtre Binaire : elles bougent, se réduisent et se restaurent avec elle.
//    (L'intégration directe de mpv dans la fenêtre — option --wid — donnait un écran noir sous Windows.)
//  - « classique » : l'ancienne fenêtre mpv séparée avec sa barre uosc (au choix, ou en secours).
//
// Si le mode intégré ne peut pas se mettre en place, on repasse tout seul en mode classique pour que
// la lecture marche toujours.
"use strict";

const { BrowserWindow, ipcMain, screen } = require("electron");
const path = require("path");
const fs = require("fs");
const net = require("net");
const { spawn, execFile } = require("child_process");
const W = require("./win32");

const IS_WIN = process.platform === "win32";

// Touches captées par mpv si sa fenêtre a le clavier (sécurité) : renvoyées au lecteur Binaire.
const MPV_KEYS = [
  ["SPACE", "Space"], ["ENTER", "Enter"], ["KP_ENTER", "Enter"], ["ESC", "Escape"], ["BS", "Backspace"],
  ["LEFT", "ArrowLeft"], ["RIGHT", "ArrowRight"], ["UP", "ArrowUp"], ["DOWN", "ArrowDown"],
  ["PGUP", "PageUp"], ["PGDWN", "PageDown"], ["HOME", "Home"], ["END", "End"], ["F11", "F11"], ["TAB", "Tab"],
  ["PLAYPAUSE", "MediaPlayPause"], ["PLAY", "MediaPlayPause"], ["PAUSE", "MediaPlayPause"], ["STOP", "MediaStop"],
  ["NEXT", "MediaTrackNext"], ["PREV", "MediaTrackPrevious"], ["MUTE", "AudioVolumeMute"],
  ["VOLUME_UP", "AudioVolumeUp"], ["VOLUME_DOWN", "AudioVolumeDown"], ["MENU", "ContextMenu"]
];

module.exports = function createPlayerHost({ app, getMainWin, crashLog, resourcesPath, hooks }) {
  const log = (m) => { try { crashLog(m); } catch (e) {} };

  // ---------------------------------------------------------------- mpv : emplacement & capacités
  function mpvPath() {
    if (process.env.BINAIRE_MPV && fs.existsSync(process.env.BINAIRE_MPV)) return process.env.BINAIRE_MPV;
    const packaged = path.join(resourcesPath || "", "mpv.exe");
    if (fs.existsSync(packaged)) return packaged;
    const dev = path.join(__dirname, "resources", IS_WIN ? "mpv.exe" : "mpv");
    if (fs.existsSync(dev)) return dev;
    if (!IS_WIN) for (const p of ["/usr/bin/mpv", "/usr/local/bin/mpv"]) if (fs.existsSync(p)) return p;
    return null;
  }
  function mpvConfigDir() {
    const packaged = path.join(resourcesPath || "", "mpvconf");
    if (fs.existsSync(packaged)) return packaged;
    const dev = path.join(__dirname, "resources", "mpvconf");
    return fs.existsSync(dev) ? dev : null;
  }

  // Options connues de CE mpv : une option inconnue fait quitter mpv aussitôt, et les noms changent
  // d'une version à l'autre. Lu une fois en arrière-plan au démarrage de l'appli.
  let caps = null, capsVersion = "";
  const capsReady = new Promise((resolve) => {
    const bin = mpvPath();
    if (!bin) return resolve();
    execFile(bin, ["--no-config", "--list-options"], { encoding: "utf8", timeout: 20000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, out) => {
      const set = new Set();
      for (const m of String(out || "").matchAll(/^\s*--([a-z0-9][a-z0-9-]*)/gm)) set.add(m[1]);
      if (set.size > 100) caps = set; else log("mpv --list-options illisible : " + (err && err.message));
      execFile(bin, ["--no-config", "--version"], { encoding: "utf8", timeout: 10000, windowsHide: true }, (_e, v) => {
        capsVersion = String(v || "").split("\n")[0].trim();
        resolve();
      });
    });
  });
  const hasOpt = (name) => (caps ? caps.has(name) : true);
  const opt = (name, value) => (hasOpt(name) ? ["--" + name + (value === undefined ? "" : "=" + value)] : []);

  // Fichier de touches pour mpv (voir MPV_KEYS).
  function inputConf() {
    try {
      const f = path.join(app.getPath("userData"), "binaire-player-keys.conf");
      const lines = [];
      for (const [k, name] of MPV_KEYS) {
        lines.push(k + " script-message binaire-key " + name + " 0");
        if (/^(LEFT|RIGHT|UP|DOWN)$/.test(k)) lines.push("Shift+" + k + " script-message binaire-key " + name + " 1");
      }
      for (const c of "abcdefghijklmnopqrstuvwxyz") { lines.push(c + " script-message binaire-key " + c + " 0"); lines.push(c.toUpperCase() + " script-message binaire-key " + c + " 1"); }
      fs.writeFileSync(f, lines.join("\n") + "\n");
      return f;
    } catch (e) { return null; }
  }

  // ---------------------------------------------------------------- état
  const H = {
    mpv: null, sock: null, buf: "",
    opts: null,          // élément en cours : { url, alts, live, start, headers, userAgent, referer, meta }
    mode: null,          // "integrated" | "classic" | null (rien en cours)
    lastReply: 0, restarts: 0, watchdog: null, heartbeat: null, keeper: null,
    st: freshState(),
    overlay: null, overlayReady: false, pending: [], hideTimer: null,
    mpvHwnd: 0, attached: false, attachTimer: null, attachDeadline: 0,
    fsBefore: false, title: "", seq: 0, altIndex: 0, liveReloads: [], lastProgress: 0,
    sendTimer: null, dirty: {}, logPath: null, events: [], launchedAt: 0
  };
  function freshState() {
    return { pos: 0, dur: 0, pause: false, buffering: false, cache: 0, seeking: false, eof: false, vol: 100, mute: false,
      tracks: [], aid: null, sid: null, idle: false, started: false, loaded: false, cacheTime: 0, vw: 0, vh: 0 };
  }

  const mainWin = () => { const w = getMainWin(); return w && !w.isDestroyed() ? w : null; };
  const toMain = (ch, d) => {
    if (hooks && hooks.onToMain) try { hooks.onToMain(ch, d); } catch (e) {}
    const w = mainWin(); if (w) try { w.webContents.send(ch, d); } catch (e) {}
  };
  const ev = (e) => { H.events.push(new Date().toISOString().slice(11, 23) + " " + e); if (H.events.length > 300) H.events.splice(0, 100); };

  // ---------------------------------------------------------------- fenêtre des commandes
  function ensureOverlay() {
    if (H.overlay && !H.overlay.isDestroyed()) return H.overlay;
    const main = mainWin(); if (!main) return null;
    H.overlayReady = false; H.pending = [];
    const o = new BrowserWindow({
      parent: main, show: false, frame: false, transparent: true, backgroundColor: "#00000000",
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      // Pas de focus clavier : la fenêtre Binaire garde le clavier (sa barre de titre reste active)
      // et nous renvoie les touches (voir hookMain).
      focusable: false, skipTaskbar: true, hasShadow: false, thickFrame: false, roundedCorners: false,
      title: "Binaire IPTV — lecteur",
      webPreferences: { preload: path.join(__dirname, "player", "preload.js"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
    });
    o.setMenu(null);
    o.loadFile(path.join(__dirname, "player", "player.html"));
    o.webContents.on("did-finish-load", () => {
      H.overlayReady = true;
      const q = H.pending; H.pending = [];
      for (const [c, d] of q) o.webContents.send(c, d);
    });
    o.webContents.on("render-process-gone", (_e, d) => log("LECTEUR : interface arrêtée " + JSON.stringify(d)));
    // Erreurs de l'interface du lecteur -> journal (diagnostic).
    o.webContents.on("console-message", (_e, level, message, line, source) => {
      if (level >= 2) log("LECTEUR (console) : " + String(message).slice(0, 400) + " @" + String(source || "").split("/").pop() + ":" + line);
    });
    o.webContents.on("preload-error", (_e, p, err) => log("LECTEUR : préchargement en erreur " + (err && err.message)));
    o.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    o.on("closed", () => { if (H.overlay === o) { H.overlay = null; H.overlayReady = false; } });
    H.overlay = o;
    return o;
  }
  function toOverlay(ch, d) {
    const o = H.overlay; if (!o || o.isDestroyed()) return;
    if (!H.overlayReady) { H.pending.push([ch, d]); return; }
    try { o.webContents.send(ch, d); } catch (e) {}
  }
  function showOverlay() {
    const o = H.overlay; if (!o || o.isDestroyed()) return;
    clearTimeout(H.hideTimer);
    layout();
    if (!o.isVisible()) o.showInactive();
  }
  function hideOverlay() {
    const o = H.overlay; if (!o || o.isDestroyed()) return;
    toOverlay("pl-event", { type: "closed" });
    clearTimeout(H.hideTimer);
    // Petit délai : l'interface se vide d'abord (pas d'ancienne image au prochain affichage).
    H.hideTimer = setTimeout(() => { try { if (!H.opts || H.mode !== "integrated") o.hide(); } catch (e) {} }, 90);
  }

  // Zone vidéo = zone de contenu de la fenêtre Binaire.
  function physRect(main, b) {
    try { if (IS_WIN) return screen.dipToScreenRect(main, b); } catch (e) {}
    const f = (screen.getDisplayMatching(b) || {}).scaleFactor || 1;
    return { x: Math.round(b.x * f), y: Math.round(b.y * f), width: Math.round(b.width * f), height: Math.round(b.height * f) };
  }
  function layout() {
    const main = mainWin(); const o = H.overlay;
    if (!main || !o || o.isDestroyed() || H.mode !== "integrated") return;
    if (main.isMinimized()) return;
    const b = main.getContentBounds();
    const cur = o.getBounds();
    if (cur.x !== b.x || cur.y !== b.y || cur.width !== b.width || cur.height !== b.height) { try { o.setBounds(b); } catch (e) {} }
    if (IS_WIN && H.mpvHwnd && H.attached) W.placeBelow(H.mpvHwnd, W.hwndOf(o), physRect(main, b));
  }
  let layoutQueued = false;
  const queueLayout = () => { if (layoutQueued) return; layoutQueued = true; setImmediate(() => { layoutQueued = false; layout(); }); };
  // Toutes les secondes : la vidéo est bien à sa place, juste sous les commandes (au cas où).
  function startKeeper() {
    if (H.keeper) return;
    H.keeper = setInterval(() => {
      if (H.mode !== "integrated" || !H.attached || !IS_WIN) return;
      const main = mainWin(); const o = H.overlay;
      if (!main || !o || o.isDestroyed() || main.isMinimized()) return;
      const want = physRect(main, main.getContentBounds());
      const r = W.rect(H.mpvHwnd);
      const oh = W.hwndOf(o);
      if (!r || r.x !== want.x || r.y !== want.y || r.width !== want.width || r.height !== want.height || W.above(H.mpvHwnd) !== oh) {
        if ((H.keeperFixes = (H.keeperFixes || 0) + 1) <= 20)
          log("LECTEUR : vidéo replacée sous les commandes (au-dessus : " + W.above(H.mpvHwnd) + ", commandes : " + oh +
            ", vidéo " + JSON.stringify(r) + " → " + JSON.stringify(want) + ", premier plan : " + W.foreground() + ")");
        W.placeBelow(H.mpvHwnd, oh, want);
      }
    }, 1000);
  }
  function stopKeeper() { clearInterval(H.keeper); H.keeper = null; }

  let hookedMain = null;
  function hookMain() {
    const main = mainWin(); if (!main || hookedMain === main) return;
    hookedMain = main;
    for (const e of ["move", "moved", "resize", "resized", "maximize", "unmaximize", "restore", "enter-full-screen", "leave-full-screen"]) main.on(e, queueLayout);
    main.on("restore", () => setTimeout(layout, 150));
    // Pendant la lecture, le clavier de la fenêtre Binaire va au lecteur (pas au catalogue derrière).
    main.webContents.on("before-input-event", (e, input) => {
      if (H.mode !== "integrated" || !H.opts) return;
      if (input.type !== "keyDown" && input.type !== "keyUp") return;
      if (input.alt && input.key === "F4") return; // Alt+F4 ferme toujours l'appli
      e.preventDefault();
      if (input.type === "keyDown") toOverlay("pl-key", { key: input.key, code: input.code, shift: !!input.shift, ctrl: !!input.control, alt: !!input.alt, repeat: !!input.isAutoRepeat });
    });
  }

  // ---------------------------------------------------------------- arguments de mpv
  function baseArgs(integrated) {
    const a = [
      "--force-window=immediate",
      "--idle=" + (integrated ? "yes" : "no"),
      "--keep-open=" + (integrated ? "yes" : "no"),
      // Moteur d'affichage CLASSIQUE et stable : "gpu-next" (libplacebo) plante au bout de quelques
      // minutes sur les flux IPTV live aux horodatages irréguliers (.ts).
      "--vo=" + (process.env.BINAIRE_MPV_VO || "gpu"), // (BINAIRE_MPV_VO : tests sur Linux sans carte graphique)
      ...(IS_WIN ? ["--gpu-api=d3d11"] : []),
      ...(process.env.BINAIRE_MPV_AO ? ["--ao=" + process.env.BINAIRE_MPV_AO] : []), // (tests sans carte son)
      "--cache=yes",
      // Reconnexion auto quand le serveur IPTV a un raté réseau.
      "--stream-lavf-o-append=reconnect=1",
      "--stream-lavf-o-append=reconnect_streamed=1",
      "--stream-lavf-o-append=reconnect_on_network_error=1",
      "--stream-lavf-o-append=reconnect_delay_max=30",
      // Plus aucune donnée pendant 20 s : connexion morte, on relance au lieu de rester figé.
      "--stream-lavf-o-append=rw_timeout=20000000",
      "--network-timeout=30",
      // Silence pendant la pause : un casque sans fil en veille bloquait mpv à la reprise.
      ...opt("audio-stream-silence", "yes"),
      // Écran HDR sous Windows : sortie SDR fixe (luminosité stable) ; présentation D3D11 classique
      // (le mode « flip » se figeait avec les pilotes AMD + HDR).
      ...(IS_WIN ? [...opt("d3d11-output-csp", "srgb"), ...opt("d3d11-flip", "no")] : []),
      ...opt("target-colorspace-hint", "no")
    ];
    if (integrated) {
      a.push(
        "--config=no", "--no-border", "--osc=no", "--osd-level=0", "--osd-bar=no", "--title=" + H.title,
        // Langues et sous-titres choisis par le lecteur Binaire (mêmes règles que sur Android).
        "--alang=fr,fra,fre", "--sid=no", "--sub-bold=yes",
        "--no-input-default-bindings", "--cursor-autohide=always",
        ...opt("input-cursor", "no"), ...opt("keepaspect-window", "no"), ...opt("auto-window-resize", "no"),
        ...opt("window-dragging", "no"), ...opt("snap-window", "no"), ...opt("taskbar-progress", "no"),
        ...opt("ytdl", "no"), ...opt("load-scripts", "no"), ...opt("stop-screensaver", "yes"), ...opt("hidpi-window-scale", "no"),
        ...opt("window-corners", "donotround")
      );
      const conf = inputConf(); if (conf) a.push("--input-conf=" + conf);
      const main = mainWin();
      if (main) {
        // Taille et place exactes dès l'ouverture (repositionnée ensuite au pixel près).
        const r = physRect(main, main.getContentBounds());
        a.push("--geometry=" + Math.max(64, r.width) + "x" + Math.max(64, r.height) + "+" + Math.max(0, r.x) + "+" + Math.max(0, r.y));
      }
    } else {
      a.push("--title=Binaire IPTV — ${media-title}", "--geometry=92%x92%+50%+50%", "--alang=fr,fra,fre");
      const cfg = mpvConfigDir();
      if (cfg) a.push("--config-dir=" + cfg); // barre uosc (audio/sous-titres) + Échap pour quitter
      else a.push("--no-config", "--osc=yes");
    }
    return a;
  }
  // Réglages qui dépendent du type de vidéo (direct / film).
  function itemProps(o) {
    if (o && o.live) {
      // Direct : tampon sain (surtout PAS « faible latence », qui désactive le tampon).
      return { "hwdec": "auto-safe", "cache-secs": 20, "demuxer-max-bytes": "192MiB", "demuxer-readahead-secs": 20,
        "demuxer-max-back-bytes": "32MiB", "cache-pause-initial": "no", "cache-pause-wait": 1 };
    }
    // Films / séries : gros tampon contre les à-coups réseau ; décodage matériel en mode « copie »
    // (le mode direct bloquait mpv sur certaines 4K HEVC Dolby Vision).
    return { "hwdec": "auto-copy-safe", "cache-secs": 300, "demuxer-max-bytes": "512MiB", "demuxer-max-back-bytes": "128MiB",
      "demuxer-readahead-secs": 120, "cache-pause-initial": "yes", "cache-pause-wait": 10 };
  }
  function itemArgs(o) {
    const a = [];
    for (const [k, v] of Object.entries(itemProps(o))) a.push(...opt(k, String(v)));
    if (o && o.userAgent) a.push("--user-agent=" + o.userAgent);
    if (o && o.referer) a.push("--referrer=" + o.referer);
    if (o && Array.isArray(o.headers)) for (const h of o.headers) a.push("--http-header-fields-append=" + h);
    if (o && o.start > 0) a.push("--start=+" + Math.floor(o.start));
    return a;
  }
  // Les versions récentes de mpv lisent le http avec libcurl, qui ignore nos réglages réseau
  // (délai max, reconnexion) : « ffmpeg:// » force le lecteur réseau de FFmpeg.
  const mpvUrl = (u) => (/^https?:\/\//i.test(u || "") ? "ffmpeg://" + u : u);
  function currentUrl() {
    const o = H.opts || {};
    const list = [o.url, ...(Array.isArray(o.alts) ? o.alts : [])].filter(Boolean);
    return list[Math.min(H.altIndex, list.length - 1)] || o.url;
  }

  // ---------------------------------------------------------------- lancement / arrêt de mpv
  function launch() {
    const bin = mpvPath();
    const integrated = H.mode === "integrated";
    H.lastReply = 0; H.mpvHwnd = 0; H.attached = false; H.launchedAt = Date.now(); H.failed = false; H.keeperFixes = 0;
    H.title = "Binaire IPTV - video " + process.pid + "-" + (++H.seq);
    const args = baseArgs(integrated).concat(itemArgs(H.opts));
    if (integrated) {
      // Même volume qu'avant (relance, vidéo suivante) ; le lecteur applique ensuite le réglage enregistré.
      if (typeof H.st.vol === "number" && isFinite(H.st.vol)) args.push("--volume=" + Math.round(Math.max(0, Math.min(100, H.st.vol))));
      if (H.st.mute) args.push("--mute=yes");
    }
    const pipe = IS_WIN
      ? "\\\\.\\pipe\\binaire-mpv-" + process.pid + "-" + Date.now()
      : path.join(app.getPath("temp"), "binaire-mpv-" + process.pid + "-" + Date.now() + ".sock");
    args.push("--input-ipc-server=" + pipe);
    try { H.logPath = path.join(app.getPath("userData"), "mpv-last.log"); args.push("--log-file=" + H.logPath); } catch (e) {}
    // Lecteur intégré : mpv démarre à vide et la vidéo est envoyée une fois le canal de commande ouvert
    // (sinon les premiers événements — fichier chargé, erreur d'ouverture — arrivent avant nous).
    if (!integrated) args.push("--", mpvUrl(currentUrl()));
    let child;
    try { child = spawn(bin, args, { windowsHide: false, stdio: "ignore" }); }
    catch (e) { return { ok: false, error: e.message }; }
    H.mpv = child;
    ev("lancement mpv (" + H.mode + ")");
    try {
      fs.writeFileSync(path.join(app.getPath("userData"), "mpv-cmd.log"),
        new Date().toISOString() + " [" + H.mode + "] " + capsVersion + "\n" + bin + "\n" +
        args.map((x) => x.replace(/(\/(?:live|movie|series)\/)[^/]+\/[^/]+\//, "$1***/***/")).join("\n") + "\n");
    } catch (e) {}
    child.on("exit", (code, sig) => onExit(child, code, sig));
    child.on("error", (e) => { log("mpv n'a pas pu démarrer : " + e.message); if (H.mpv === child) { H.mpv = null; closed("erreur au lancement"); } });
    setTimeout(() => connect(pipe, child, 0), 200);
    startWatchdog();
    if (integrated) { H.attachDeadline = Date.now() + 15000; scheduleAttach(); }
    return { ok: true };
  }
  function killMpv() {
    const c = H.mpv; H.mpv = null;
    clearTimeout(H.attachTimer);
    try { if (H.sock) { H.sock.removeAllListeners("close"); H.sock.destroy(); } } catch (e) {}
    H.sock = null; H.mpvHwnd = 0; H.attached = false;
    if (c) {
      try { c.removeAllListeners("exit"); c.on("exit", () => {}); } catch (e) {}
      try { c.kill(); } catch (e) {}
    }
  }
  function onExit(child, code, sig) {
    try { fs.appendFileSync(path.join(app.getPath("userData"), "mpv-cmd.log"), "EXIT code=" + code + " sig=" + sig + " at " + new Date().toISOString() + "\n"); } catch (e) {}
    if (H.mpv !== child) return; // ancien mpv (relancé / arrêté volontairement)
    H.mpv = null;
    ev("mpv terminé code=" + code);
    if (code !== 0 && H.opts) {
      log("mpv s'est arrêté seul : code=" + code + " signal=" + sig);
      // Le mode intégré n'a jamais démarré (option refusée…) : fenêtre classique.
      if (H.mode === "integrated" && !H.st.started && Date.now() - H.launchedAt < 8000) { fallbackClassic("mpv s'est arrêté au démarrage (code " + code + ")"); return; }
      // Fenêtre classique qui n'a jamais rien lu : la vidéo ne s'ouvre pas, inutile de relancer.
      if (H.mode === "classic" && !H.st.started && !H.st.loaded) { closed("ouverture impossible"); return; }
      if (restart("plantage de mpv, code " + code)) return;
    }
    closed("mpv fermé");
  }

  // ---------------------------------------------------------------- canal de commande (IPC mpv)
  const OBS = ["time-pos", "duration", "pause", "paused-for-cache", "cache-buffering-state", "seeking", "eof-reached",
    "track-list", "volume", "mute", "aid", "sid", "idle-active", "window-id", "demuxer-cache-time", "width", "height"];
  function connect(pipe, child, tries) {
    if (H.mpv !== child) return;
    const sock = net.connect(pipe);
    sock.on("connect", () => {
      if (H.mpv !== child) { sock.destroy(); return; }
      H.sock = sock; H.buf = ""; H.lastReply = Date.now();
      ev("IPC connecté");
      OBS.forEach((p, i) => cmd(["observe_property", i + 1, p]));
      if (H.mode === "integrated") {
        applyItemPrefs();
        if (H.opts) cmd(["loadfile", mpvUrl(currentUrl()), "replace"]);
      }
    });
    sock.on("data", (chunk) => {
      H.buf += chunk.toString("utf8");
      let i;
      while ((i = H.buf.indexOf("\n")) >= 0) {
        const line = H.buf.slice(0, i); H.buf = H.buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch (e) { continue; }
        H.lastReply = Date.now();
        onMsg(m);
      }
    });
    sock.on("error", () => {
      if (H.sock === sock || H.mpv !== child) return;
      if (tries < 60) setTimeout(() => connect(pipe, child, tries + 1), 150);
      else if (H.mode === "integrated") fallbackClassic("canal de commande de mpv indisponible");
    });
    sock.on("close", () => { if (H.sock === sock) H.sock = null; });
  }
  let reqId = 1000;
  const waiting = new Map();
  function cmd(c, id) {
    const s = H.sock; if (!s) return false;
    try { s.write(JSON.stringify(id ? { command: c, request_id: id } : { command: c }) + "\n"); return true; } catch (e) { return false; }
  }
  function ask(c, timeout = 3000) {
    return new Promise((resolve) => {
      const id = ++reqId;
      if (!cmd(c, id)) return resolve(null);
      const t = setTimeout(() => { waiting.delete(id); resolve(null); }, timeout);
      waiting.set(id, (m) => { clearTimeout(t); resolve(m); });
    });
  }
  const setProp = (p, v) => cmd(["set_property", p, v]);

  function onMsg(m) {
    if (m.request_id && waiting.has(m.request_id)) { const f = waiting.get(m.request_id); waiting.delete(m.request_id); f(m); return; }
    if (m.event === "property-change") return onProp(m.name, m.data);
    if (!m.event) return;
    switch (m.event) {
      case "client-message":
        if (Array.isArray(m.args) && m.args[0] === "binaire-key") toOverlay("pl-key", { key: m.args[1], shift: m.args[2] === "1", fromMpv: true });
        break;
      case "file-loaded":
        ev("fichier chargé");
        H.st.loaded = true; H.st.eof = false;
        // Vidéo enchaînée après une fin de fichier : mpv a pu se remettre en pause entre-temps
        // (pause automatique de fin de fichier) ; on relance la lecture et on relit l'état réel.
        if (H.unpauseOnLoad) { H.unpauseOnLoad = false; setProp("pause", false); }
        ask(["get_property", "pause"]).then((r) => { if (r && r.error === "success") { H.st.pause = !!r.data; mark("pause", true); } });
        toOverlay("pl-event", { type: "file-loaded" });
        setProp("start", "none"); // le point de reprise ne vaut que pour ce fichier
        break;
      case "playback-restart":
        if (!H.st.started) { H.st.started = true; ev("lecture démarrée"); mark("started", true); }
        break;
      case "end-file":
        ev("fin de fichier : " + m.reason + (m.file_error ? " (" + m.file_error + ")" : ""));
        if (m.reason === "error") onFileError(m.file_error || "erreur");
        else if (m.reason === "eof" && H.opts && H.opts.live) onLiveEnded();
        break;
    }
  }
  function onProp(name, v) {
    const st = H.st;
    switch (name) {
      case "time-pos":
        if (typeof v === "number") {
          st.pos = v;
          if (v > 0.1 && !st.started) { st.started = true; ev("lecture démarrée"); mark("started", true); }
          mark("pos");
          progress();
        }
        break;
      case "duration": st.dur = typeof v === "number" ? v : 0; mark("dur"); break;
      case "pause": st.pause = !!v; mark("pause", true); break;
      case "paused-for-cache": st.buffering = !!v; mark("buffering", true); break;
      case "cache-buffering-state": st.cache = typeof v === "number" ? v : 0; mark("cache"); break;
      case "seeking": st.seeking = !!v; mark("seeking", true); break;
      case "eof-reached": st.eof = !!v; mark("eof", true); if (v && H.opts && H.opts.live) onLiveEnded(); break;
      case "track-list": st.tracks = Array.isArray(v) ? v.map(slimTrack) : []; mark("tracks", true); break;
      case "volume": if (typeof v === "number") { st.vol = v; mark("vol"); } break;
      case "mute": st.mute = !!v; mark("mute", true); break;
      case "aid": st.aid = v; mark("aid", true); break;
      case "sid": st.sid = v; mark("sid", true); break;
      case "idle-active": st.idle = !!v; mark("idle", true); break;
      case "window-id": if (v) gotWindowId(v); break;
      case "demuxer-cache-time": st.cacheTime = typeof v === "number" ? v : 0; mark("cacheTime"); break;
      case "width": st.vw = v || 0; mark("vw"); break;
      case "height": st.vh = v || 0; mark("vh"); break;
    }
  }
  function slimTrack(t) {
    return { id: t.id, type: t.type, lang: t.lang || null, title: t.title || null, codec: t.codec || null,
      channels: t["demux-channel-count"] || t["audio-channels"] || 0, forced: !!t.forced, def: !!t.default,
      sdh: !!t["hearing-impaired"], external: !!t.external, selected: !!t.selected, w: t["demux-w"] || 0, h: t["demux-h"] || 0 };
  }
  // État envoyé au lecteur par petits paquets (au plus ~6 fois/s ; tout de suite pour les changements nets).
  function mark(field, now) {
    H.dirty[field] = true;
    if (now) { flush(); return; }
    if (!H.sendTimer) H.sendTimer = setTimeout(flush, 160);
  }
  function flush() {
    if (H.sendTimer) { clearTimeout(H.sendTimer); H.sendTimer = null; }
    const d = {};
    for (const k of Object.keys(H.dirty)) d[k] = H.st[k];
    H.dirty = {};
    if (Object.keys(d).length) toOverlay("pl-state", d);
  }
  // Reprise enregistrée toutes les minutes (en plus de la fermeture) : rien n'est perdu si le PC s'éteint.
  function progress() {
    if (!H.opts || H.opts.live || !H.st.dur) return;
    const now = Date.now();
    if (now - H.lastProgress < 60000) return;
    H.lastProgress = now;
    toMain("player-progress", { pos: H.st.pos, dur: H.st.dur });
  }

  // Préférences d'image / sous-titres de l'utilisateur, appliquées à chaque (re)lancement de mpv.
  let itemPrefs = {};
  function applyItemPrefs() { for (const [k, v] of Object.entries(itemPrefs)) if (hasOpt(k)) setProp(k, v); }

  // ---------------------------------------------------------------- mise en place dans la fenêtre Binaire
  function gotWindowId(id) {
    const n = Number(id);
    if (!n || H.mpvHwnd === n) return;
    H.mpvHwnd = n;
    ev("fenêtre vidéo " + n);
    if (H.mode === "integrated") attach();
  }
  function scheduleAttach() {
    clearTimeout(H.attachTimer);
    const tick = () => {
      if (H.mode !== "integrated" || !H.mpv || H.attached) return;
      if (!H.mpvHwnd && IS_WIN) { const f = W.findByTitle(H.title); if (f) { H.mpvHwnd = f; ev("fenêtre vidéo trouvée par titre " + f); } }
      if (H.mpvHwnd) { attach(); if (H.attached) return; }
      if (Date.now() > H.attachDeadline) { fallbackClassic("fenêtre vidéo introuvable"); return; }
      H.attachTimer = setTimeout(tick, 120);
    };
    H.attachTimer = setTimeout(tick, 120);
  }
  function attach() {
    const main = mainWin(); const o = H.overlay;
    if (!main || !o || o.isDestroyed() || !H.mpvHwnd || H.attached) return;
    if (IS_WIN) {
      if (!W.isWindow(H.mpvHwnd)) return;
      const mainH = W.hwndOf(main), oH = W.hwndOf(o);
      if (!W.setOwner(H.mpvHwnd, mainH)) {
        ev("liaison refusée : " + (W.lastError || "?"));
        if (Date.now() > H.attachDeadline - 9000) fallbackClassic("Windows refuse de lier la fenêtre vidéo (" + (W.lastError || "?") + ")");
        return;
      }
      H.attached = true;
      W.placeBelow(H.mpvHwnd, oH, physRect(main, main.getContentBounds()));
      W.refreshTaskbar(H.mpvHwnd);
      setTimeout(() => { if (H.attached) W.placeBelow(H.mpvHwnd, W.hwndOf(o), physRect(main, main.getContentBounds())); }, 120);
      // mpv a pris le clavier en s'ouvrant : on le rend à la fenêtre Binaire.
      setTimeout(() => { try { if (H.mode === "integrated") main.focus(); } catch (e) {} }, 60);
      startKeeper();
    } else {
      // Linux / Mac (tests) : la fenêtre des commandes reste simplement au-dessus.
      H.attached = true;
      try { o.setAlwaysOnTop(true, "floating"); o.moveTop(); } catch (e) {}
    }
    layout();
    ev("fenêtre vidéo en place");
    log("LECTEUR intégré : fenêtre vidéo en place");
    toOverlay("pl-event", { type: "attached" });
  }

  // Le mode intégré n'a pas pu se mettre en place : la même vidéo repart dans la fenêtre mpv
  // classique, au même endroit, pour que la lecture marche quand même.
  function fallbackClassic(why) {
    if (H.mode !== "integrated") return;
    log("LECTEUR intégré indisponible (" + why + ") : passage en fenêtre mpv classique");
    ev("repli classique : " + why);
    const pos = H.st.pos || 0;
    killMpv(); stopKeeper();
    H.mode = "classic";
    hideOverlay();
    exitAutoFs();
    if (H.opts && !H.opts.live && pos > 5) H.opts.start = pos;
    launch();
    toMain("player-fallback", { why });
  }
  // En quittant le lecteur, la fenêtre Binaire retrouve son état d'avant (plein écran ou non).
  function exitAutoFs() {
    const main = mainWin();
    if (main && main.isFullScreen() !== !!H.fsBefore) main.setFullScreen(!!H.fsBefore);
  }

  // ---------------------------------------------------------------- surveillance anti-figeage
  function startWatchdog() {
    if (!H.heartbeat) H.heartbeat = setInterval(() => { if (H.mpv && H.sock) cmd(["get_property", "idle-active"], 900); }, 3000);
    if (H.watchdog) return;
    H.watchdog = setInterval(() => {
      if (!H.mpv || !H.sock || !H.lastReply) return;
      if (Date.now() - H.lastReply > 12000) restart("mpv ne répond plus depuis 12 s");
    }, 4000);
  }
  function stopWatchdog() {
    clearInterval(H.watchdog); H.watchdog = null;
    clearInterval(H.heartbeat); H.heartbeat = null;
  }
  // mpv figé ou planté : on relance la même vidéo au même endroit (3 fois max par vidéo).
  function restart(reason) {
    if (!H.opts || H.restarts >= 3) { log("Relance abandonnée (" + reason + ")"); killMpv(); closed("relance abandonnée"); return true; }
    H.restarts++;
    const at = Math.max(0, (H.st.pos || 0) - 3);
    log("Relance auto n°" + H.restarts + " (" + reason + ") à " + Math.round(at) + " s");
    ev("relance " + H.restarts + " : " + reason);
    killMpv();
    if (!H.opts.live) H.opts.start = at;
    const keep = { vol: H.st.vol, mute: H.st.mute, aid: H.st.aid, sid: H.st.sid };
    H.st = Object.assign(freshState(), { vol: keep.vol, mute: keep.mute });
    toOverlay("pl-event", { type: "restarting", keep });
    return launch().ok;
  }

  // ---------------------------------------------------------------- erreurs, direct coupé
  function onFileError(err) {
    const o = H.opts; if (!o || H.failed) return;
    const list = [o.url, ...(Array.isArray(o.alts) ? o.alts : [])].filter(Boolean);
    if (H.altIndex + 1 < list.length) {
      H.altIndex++;
      log("Lecture : format suivant (" + err + ")");
      loadfile(currentUrl(), o, o.live ? 0 : H.st.pos);
      return;
    }
    log("Lecture impossible : " + err);
    H.failed = true; // un seul message par vidéo
    toOverlay("pl-event", { type: "error", error: String(err) });
  }
  // Chaîne en direct coupée par le serveur : on la relance (5 fois max en 2 minutes).
  function onLiveEnded() {
    const now = Date.now();
    H.liveReloads = H.liveReloads.filter((t) => now - t < 120000);
    if (H.liveReloads.length >= 5) { toOverlay("pl-event", { type: "error", error: "le direct s'est arrêté" }); return; }
    H.liveReloads.push(now);
    log("Direct terminé par le serveur : relance de la chaîne");
    loadfile(currentUrl(), H.opts, 0, true);
  }

  // ---------------------------------------------------------------- vidéo suivante dans le même mpv
  function loadfile(url, o, start, keepTracks) {
    for (const [k, v] of Object.entries(itemProps(o))) if (hasOpt(k)) setProp(k, v);
    setProp("user-agent", (o && o.userAgent) || "");
    setProp("referrer", (o && o.referer) || "");
    setProp("http-header-fields", (o && Array.isArray(o.headers)) ? o.headers.join(",") : "");
    setProp("start", start > 0 ? "+" + Math.floor(start) : "none");
    if (!keepTracks) { setProp("aid", "auto"); setProp("sid", "no"); }
    // En fin de vidéo, mpv se met en pause (keep-open) : la suivante doit démarrer en lecture.
    setProp("pause", false); H.unpauseOnLoad = true;
    H.st = Object.assign(freshState(), { vol: H.st.vol, mute: H.st.mute });
    H.lastProgress = Date.now(); H.failed = false;
    H.dirty = {}; Object.keys(H.st).forEach((k) => (H.dirty[k] = true)); flush();
    cmd(["loadfile", mpvUrl(url), "replace"]);
    ev("enchaînement");
  }

  // ---------------------------------------------------------------- ouverture / fermeture
  function canIntegrate() { return IS_WIN ? !!W.load() : true; }
  async function play(opts) {
    await capsReady;
    if (!mpvPath() || !mainWin()) return { ok: false, error: "mpv indisponible" };
    const prev = H.opts ? { pos: H.st.pos || 0, dur: H.st.dur || 0, ended: !!H.st.eof } : null;
    const wantIntegrated = opts.mode !== "classic" && canIntegrate();
    if (opts.mode !== "classic" && !wantIntegrated) log("LECTEUR intégré indisponible (" + (W.lastError || "user32") + ")");
    const item = Object.assign({}, opts);
    delete item.mode;

    // Lecteur intégré déjà ouvert et prêt : on enchaîne dans le même mpv (épisode suivant, autre chaîne…).
    if (H.mode === "integrated" && wantIntegrated && H.mpv && H.sock && H.attached) {
      H.opts = item; H.altIndex = 0; H.restarts = 0; H.liveReloads = [];
      toOverlay("pl-meta", metaOf(item));
      loadfile(currentUrl(), item, item.start || 0);
      return { ok: true, prev, mode: H.mode };
    }

    // Sinon : on arrête la lecture précédente sans prévenir l'appli (elle reçoit `prev`).
    const wasIntegrated = H.mode === "integrated";
    if (H.mpv) { log("Arrêt de mpv (nouvelle lecture)"); killMpv(); }
    H.opts = item; H.altIndex = 0; H.restarts = 0; H.liveReloads = []; H.lastProgress = Date.now();
    H.st = Object.assign(freshState(), { vol: H.st.vol, mute: H.st.mute });
    H.mode = wantIntegrated ? "integrated" : "classic";
    if (H.mode === "integrated") {
      hookMain();
      const main = mainWin();
      const o = ensureOverlay();
      if (!o) H.mode = "classic";
      else {
        // Plein écran comme sur mobile (au choix de l'utilisateur).
        if (!wasIntegrated) H.fsBefore = main.isFullScreen();
        if (item.fullscreen && !main.isFullScreen()) main.setFullScreen(true);
        toOverlay("pl-meta", metaOf(item));
        toOverlay("pl-event", { type: "opening" });
        showOverlay();
      }
    } else if (wasIntegrated) { hideOverlay(); exitAutoFs(); stopKeeper(); }
    const r = launch();
    if (!r.ok) { const was = H.mode; H.opts = null; H.mode = null; if (was === "integrated") { hideOverlay(); exitAutoFs(); } return r; }
    return { ok: true, prev, mode: H.mode };
  }
  function metaOf(o) { return Object.assign({ live: !!o.live, start: o.start || 0 }, o.meta || {}); }

  // Fin de la lecture (bouton Retour, fin du film, mpv fermé…).
  function closed(why) {
    const d = { pos: H.st.pos || 0, dur: H.st.dur || 0, ended: !!H.st.eof, why };
    const had = !!H.opts;
    const wasIntegrated = H.mode === "integrated";
    H.opts = null;
    stopWatchdog(); stopKeeper();
    ev("fermeture : " + why);
    if (wasIntegrated) {
      hideOverlay();
      exitAutoFs();
      const main = mainWin();
      if (main) { try { main.focus(); } catch (e) {} }
    }
    H.mode = null;
    if (had) toMain("mpv-closed", d);
  }
  function stop(why) {
    if (!H.opts && !H.mpv) return;
    log("Arrêt de mpv demandé par l'appli (" + (why || "") + ")");
    const c = H.mpv, s = H.sock;
    H.mpv = null; H.sock = null; // ses messages de fin ne comptent plus
    if (s) { try { s.removeAllListeners("close"); s.write(JSON.stringify({ command: ["quit"] }) + "\n"); s.end(); } catch (e) {} }
    if (c) {
      try { c.removeAllListeners("exit"); c.on("exit", () => {}); } catch (e) {}
      // mpv quitte proprement en quelques ms ; sinon on le ferme de force.
      setTimeout(() => { try { if (c.exitCode === null) c.kill(); } catch (e) {} }, s ? 1500 : 0);
    }
    H.mpvHwnd = 0; H.attached = false; clearTimeout(H.attachTimer);
    closed(why);
  }

  // ---------------------------------------------------------------- commandes venant du lecteur
  const SETTABLE = new Set(["aid", "sid", "volume", "mute", "pause", "keepaspect", "panscan", "video-zoom",
    "sub-font-size", "sub-color", "sub-back-color", "sub-outline-size", "sub-border-size", "sub-outline-color", "sub-border-color",
    "sub-shadow-offset", "sub-border-style", "sub-bold", "sub-pos", "speed", "gamma"]);
  const PERSIST = new Set(["keepaspect", "panscan", "video-zoom", "sub-font-size", "sub-color", "sub-back-color", "sub-outline-size",
    "sub-border-size", "sub-outline-color", "sub-border-color", "sub-shadow-offset", "sub-border-style", "sub-bold", "sub-pos", "gamma"]);
  ipcMain.on("pl-cmd", (e, m) => {
    if (!m || !H.overlay || H.overlay.isDestroyed() || e.sender !== H.overlay.webContents) return;
    switch (m.c) {
      case "ready":
        if (H.opts) { toOverlay("pl-meta", metaOf(H.opts)); const d = {}; for (const k of Object.keys(H.st)) d[k] = H.st[k]; toOverlay("pl-state", d); }
        break;
      case "pause": cmd(["cycle", "pause"]); break;
      case "seek":
        if (typeof m.s === "number" && isFinite(m.s)) cmd(["seek", m.s, m.abs ? "absolute+exact" : "relative+exact"]);
        break;
      case "set":
        if (SETTABLE.has(m.p) && (m.p === "aid" || m.p === "sid" || hasOpt(m.p))) {
          setProp(m.p, m.v);
          if (PERSIST.has(m.p)) itemPrefs[m.p] = m.v;
        }
        break;
      case "props":
        if (m.v && typeof m.v === "object") for (const [k, v] of Object.entries(m.v)) {
          if (!SETTABLE.has(k) || !(k === "aid" || k === "sid" || hasOpt(k))) continue;
          setProp(k, v);
          if (PERSIST.has(k)) itemPrefs[k] = v;
        }
        break;
      case "close": stop(m.why || "bouton Retour"); break;
      case "nav": toMain("player-nav", { delta: m.d | 0, auto: !!m.auto }); break;
      case "fs": {
        const w = mainWin(); if (!w) break;
        const on = !w.isFullScreen();
        w.setFullScreen(on);
        toOverlay("pl-event", { type: "fullscreen", on });
        toMain("player-fs", { on });
        break;
      }
      case "focus": {
        // Seulement si Windows n'a vraiment pas Binaire au premier plan (évite de réactiver pour rien).
        const w = mainWin();
        if (w && !w.isFocused() && !(IS_WIN && W.foreground() === W.hwndOf(w))) {
          log("LECTEUR : clavier rendu à Binaire (premier plan : " + W.foreground() + ", Binaire : " + W.hwndOf(w) + ", commandes : " + W.hwndOf(H.overlay) + ", vidéo : " + H.mpvHwnd + ")");
          try { w.focus(); } catch (x) {}
        }
        break;
      }
      case "retry":
        if (H.opts) { H.altIndex = 0; H.liveReloads = []; H.failed = false; if (H.mpv && H.sock) loadfile(currentUrl(), H.opts, H.opts.live ? 0 : H.st.pos, true); else { H.restarts = 0; restart("bouton Réessayer"); } }
        break;
      case "log": log("LECTEUR : " + String(m.m).slice(0, 500)); break;
    }
  });
  ipcMain.on("pl-fs-state", (e) => { const w = mainWin(); e.returnValue = !!(w && w.isFullScreen()); });
  // Depuis l'appli : infos en plus (guide TV) et erreur pendant un enchaînement.
  ipcMain.on("player-update", (e, u) => { const w = mainWin(); if (!w || e.sender !== w.webContents || !u || typeof u !== "object") return; if (H.opts) { H.opts.meta = Object.assign({}, H.opts.meta, u); toOverlay("pl-meta-update", u); } });
  ipcMain.on("player-error", (e, m) => { const w = mainWin(); if (!w || e.sender !== w.webContents) return; if (H.mode === "integrated") toOverlay("pl-event", { type: "error", error: String(m || "erreur").slice(0, 200) }); });

  // ---------------------------------------------------------------- API vers l'appli
  ipcMain.handle("mpv-available", () => !!mpvPath());
  ipcMain.handle("mpv-play", (_e, opts) => play(opts || {}));
  ipcMain.handle("mpv-stop", () => stop("bouton stop"));
  ipcMain.handle("player-mode", () => ({ integrated: canIntegrate(), error: W.lastError || null }));

  // Fenêtre Binaire fermée : on ferme aussi la fenêtre des commandes.
  function destroy() {
    stop("appli fermée");
    const o = H.overlay; H.overlay = null;
    if (o && !o.isDestroyed()) try { o.destroy(); } catch (e) {}
  }

  return {
    play, stop, destroy, mpvPath, capsReady, toOverlay,
    get hasOpt() { return hasOpt; },
    get state() { return H; },
    ask, cmd,
    // Pour l'autotest : empilement et position des fenêtres.
    debug() {
      const main = mainWin(); const o = H.overlay;
      const mainH = main ? W.hwndOf(main) : 0, oH = o && !o.isDestroyed() ? W.hwndOf(o) : 0;
      return {
        mode: H.mode, attached: H.attached, mpvHwnd: H.mpvHwnd, mainHwnd: mainH, overlayHwnd: oH,
        mpvOwner: W.ownerOf(H.mpvHwnd), overlayOwner: W.ownerOf(oH), aboveMpv: W.above(H.mpvHwnd),
        mpvRect: W.rect(H.mpvHwnd), overlayRect: W.rect(oH), wantRect: main ? physRect(main, main.getContentBounds()) : null,
        mpvVisible: W.isVisible(H.mpvHwnd), overlayVisible: o && !o.isDestroyed() ? o.isVisible() : false,
        foreground: W.foreground(), mainFocused: main ? main.isFocused() : false, fullscreen: main ? main.isFullScreen() : false,
        st: Object.assign({}, H.st, { tracks: H.st.tracks.length }), events: H.events.slice(-80),
        win32: !!W.load(), win32Error: W.lastError || null, restarts: H.restarts, mpvVersion: capsVersion
      };
    }
  };
};
