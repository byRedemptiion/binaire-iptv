// Autotest du lecteur intégré, lancé par la compilation automatique (GitHub Actions, Windows) :
//   "Binaire IPTV.exe" --selftest   (BINAIRE_SELFTEST_MEDIA = vidéo de test, BINAIRE_SELFTEST_OUT = dossier des résultats)
// Il lit une vidéo de test servie en http local et vérifie, comme le ferait quelqu'un devant l'écran :
// image visible dans la fenêtre, commandes par-dessus, choix automatique des pistes, menus, enchaînement
// de l'épisode suivant, plein écran, relance après plantage, fermeture, direct + zapping, mode classique,
// message d'erreur. Captures d'écran + résultats dans results.json. Ne fait rien sans --selftest.
"use strict";

const { desktopCapturer, screen, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const { execFile } = require("child_process");

module.exports = async function selftest({ app, player, getMainWin, hooks }) {
  const out = process.env.BINAIRE_SELFTEST_OUT || path.join(app.getPath("temp"), "binaire-selftest");
  const media = process.env.BINAIRE_SELFTEST_MEDIA || path.join(__dirname, "selftest", "test.mkv");
  fs.mkdirSync(out, { recursive: true });
  const results = [];
  const t0 = Date.now();
  const logLines = [];
  const note = (m) => { const l = ((Date.now() - t0) / 1000).toFixed(1) + "s " + m; logLines.push(l); try { fs.appendFileSync(path.join(out, "selftest.log"), l + "\n"); } catch (e) {} };
  const R = (name, ok, info, soft) => { results.push({ name, ok: !!ok, soft: !!soft, info: info === undefined ? null : info }); note((ok ? "OK   " : soft ? "WARN " : "FAIL ") + name + (info !== undefined ? " — " + JSON.stringify(info) : "")); return !!ok; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, ms, step = 100) { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) {} await sleep(step); } return null; }
  let finished = false;
  function finish(code, why) {
    if (finished) return; finished = true;
    const hard = results.filter((r) => !r.ok && !r.soft).length;
    const exit = code != null ? code : (hard ? 1 : 0);
    let dbg = null; try { dbg = player.debug(); } catch (e) {}
    try { fs.writeFileSync(path.join(out, "results.json"), JSON.stringify({ exit, why: why || null, passed: results.filter((r) => r.ok).length, failed: hard, warnings: results.filter((r) => !r.ok && r.soft).length, results, debug: dbg }, null, 2)); } catch (e) {}
    note("FIN code=" + exit + (why ? " (" + why + ")" : ""));
    try { player.stop("fin de l'autotest"); } catch (e) {}
    setTimeout(() => app.exit(exit), 800);
  }
  const killer = setTimeout(() => finish(2, "délai dépassé"), 300000);
  killer.unref && killer.unref();

  // ---------- vidéo de test servie en http local (avec « Range » pour les sauts) ----------
  const size = fs.existsSync(media) ? fs.statSync(media).size : 0;
  if (!size) { R("vidéo de test présente", false, media); return finish(); }
  const server = http.createServer((req, res) => {
    if (!/^\/test\.mkv/.test(req.url)) { res.writeHead(404); return res.end(); }
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    let a = 0, b = size - 1;
    if (m) { if (m[1]) a = +m[1]; if (m[2]) b = Math.min(+m[2], size - 1); }
    res.writeHead(m ? 206 : 200, { "Content-Type": "video/x-matroska", "Accept-Ranges": "bytes", "Content-Length": b - a + 1, ...(m ? { "Content-Range": `bytes ${a}-${b}/${size}` } : {}) });
    fs.createReadStream(media, { start: a, end: b }).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const URL = "http://127.0.0.1:" + server.address().port + "/test.mkv";
  note("vidéo de test : " + URL);

  // ---------- messages du lecteur vers l'appli ----------
  const got = [];
  hooks.onToMain = (ch, d) => { got.push({ ch, d, at: Date.now() }); note("→ appli : " + ch + " " + JSON.stringify(d)); };
  const waitMsg = (ch, since, ms) => waitFor(() => got.find((g) => g.ch === ch && g.at >= since), ms);

  // ---------- captures d'écran ----------
  const main = getMainWin();
  await waitFor(() => main && !main.webContents.isLoading(), 20000);
  await sleep(2500);
  // Compteur de touches reçues par la page du catalogue (doit rester à 0 pendant la lecture).
  await main.webContents.executeJavaScript(`window.__keysSeen = 0; window.addEventListener("keydown", () => { window.__keysSeen++; }, true); true`, true);
  const content = () => { const b = main.getContentBounds(); const d = screen.getDisplayMatching(b); return { b, d }; };
  async function capture(name) {
    const { b, d } = content();
    const sf = d.scaleFactor || 1;
    const rect = { x: Math.round((b.x - d.bounds.x) * sf), y: Math.round((b.y - d.bounds.y) * sf), width: Math.round(b.width * sf), height: Math.round(b.height * sf) };
    let img = null;
    try {
      const srcs = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: Math.round(d.bounds.width * sf), height: Math.round(d.bounds.height * sf) } });
      const s = srcs.find((x) => String(x.display_id) === String(d.id)) || srcs[0];
      if (s && !s.thumbnail.isEmpty()) {
        const full = s.thumbnail, fs2 = full.getSize();
        const k = fs2.width / (d.bounds.width * sf);
        img = full.crop({ x: Math.round(rect.x * k), y: Math.round(rect.y * k), width: Math.round(rect.width * k), height: Math.round(rect.height * k) });
      }
    } catch (e) { note("capture (Electron) impossible : " + e.message); }
    // Capture Windows classique en secours (et pour comparer).
    if (process.platform === "win32") {
      const file = path.join(out, name + "-gdi.png");
      const ps = `Add-Type -AssemblyName System.Drawing; Add-Type -AssemblyName System.Windows.Forms; ` +
        `$b = New-Object System.Drawing.Bitmap ${Math.round(b.width * sf)}, ${Math.round(b.height * sf)}; $g = [System.Drawing.Graphics]::FromImage($b); ` +
        `$g.CopyFromScreen(${Math.round(b.x * sf)}, ${Math.round(b.y * sf)}, 0, 0, $b.Size); $b.Save('${file.replace(/'/g, "''")}'); $g.Dispose(); $b.Dispose()`;
      await new Promise((r) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 20000, windowsHide: true }, () => r()));
      if ((!img || isBlank(img)) && fs.existsSync(file)) { const g = nativeImage.createFromPath(file); if (!g.isEmpty()) img = g; }
    }
    if (img && !img.isEmpty()) fs.writeFileSync(path.join(out, name + ".png"), img.toPNG());
    return img;
  }
  function stats(img, region) {
    // Luminosité moyenne + pixels identiques à une image de référence, sur une grille.
    const { width, height } = img.getSize();
    const bmp = img.toBitmap();
    const r = region || { x: 0, y: 0, w: 1, h: 1 };
    const x0 = Math.floor(r.x * width), y0 = Math.floor(r.y * height), x1 = Math.floor((r.x + r.w) * width), y1 = Math.floor((r.y + r.h) * height);
    let n = 0, lum = 0;
    const px = [];
    for (let y = y0; y < y1; y += 6) for (let x = x0; x < x1; x += 6) {
      const i = (y * width + x) * 4;
      const B = bmp[i], G = bmp[i + 1], Rr = bmp[i + 2];
      lum += 0.2126 * Rr + 0.7152 * G + 0.0722 * B; n++;
      px.push([Rr, G, B]);
    }
    return { lum: n ? lum / n : 0, px };
  }
  function isBlank(img) { const s = stats(img); return s.lum < 1; }
  function sameFrac(a, b) {
    const n = Math.min(a.px.length, b.px.length); if (!n) return 1;
    let same = 0;
    for (let i = 0; i < n; i++) { const p = a.px[i], q = b.px[i]; if (Math.abs(p[0] - q[0]) < 12 && Math.abs(p[1] - q[1]) < 12 && Math.abs(p[2] - q[2]) < 12) same++; }
    return same / n;
  }
  const VIDEO = { x: 0.2, y: 0.25, w: 0.6, h: 0.5 }; // centre de l'écran (hors boutons)

  // ---------- outils sur l'interface du lecteur ----------
  const H = () => player.state;
  const ov = () => H().overlay;
  const js = (code) => ov().webContents.executeJavaScript(code, true);
  const key = (k, shift) => player.toOverlay("pl-key", { key: k, shift: !!shift });
  const prop = async (p) => { const m = await player.ask(["get_property", p]); return m && m.error === "success" ? m.data : undefined; };
  const near = (a, b, tol = 3) => a && b && Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.width - b.width) <= tol && Math.abs(a.height - b.height) <= tol;
  const meta = (o) => Object.assign({ accent: "#E5203A" }, o);

  try {
    note("mpv : " + (player.mpvPath() || "introuvable"));
    await player.capsReady;
    const base = await capture("0-avant-lecture");
    R("capture d'écran possible", base && !isBlank(base), base ? base.getSize() : null, true);

    // ===== 1. Épisode en mode intégré =====
    let since = Date.now();
    const r1 = await player.play({ url: URL, live: false, start: 0, fullscreen: false,
      meta: meta({ key: "ep:1", kind: "episode", title: "Autotest · S1 É1 — Pilote", index: 0, count: 2, hasPrev: false, hasNext: true }) });
    R("lecture lancée (mode intégré)", r1 && r1.ok && r1.mode === "integrated", r1);
    R("vidéo démarrée", await waitFor(() => H().st.started, 45000), { pos: H().st.pos });
    R("fenêtre vidéo mise en place", await waitFor(() => H().attached, 15000), player.debug().events.slice(-8));
    await sleep(800);
    let dbg = player.debug();
    if (process.platform === "win32") {
      R("vidéo rattachée à la fenêtre Binaire", dbg.mpvOwner === dbg.mainHwnd, { owner: dbg.mpvOwner, main: dbg.mainHwnd });
      R("vidéo exactement sur la zone de l'appli", near(dbg.mpvRect, dbg.wantRect), { mpv: dbg.mpvRect, want: dbg.wantRect });
      R("vidéo juste sous les commandes", dbg.aboveMpv === dbg.overlayHwnd, { above: dbg.aboveMpv, overlay: dbg.overlayHwnd });
      R("clavier sur la fenêtre Binaire", await waitFor(() => { const d = player.debug(); return d.foreground === d.mainHwnd || d.mainFocused; }, 3000), { fg: player.debug().foreground }, true);
    }
    R("commandes affichées", dbg.overlayVisible);
    await sleep(1500);
    dbg = player.debug();
    R("audio français choisi automatiquement", dbg.st.aid === 2, { aid: dbg.st.aid });
    R("sous-titres forcés FR activés (audio VF)", dbg.st.sid === 1, { sid: dbg.st.sid });
    R("titre et pastilles", await js(`[document.querySelector('#info .t').textContent, document.getElementById('bAudio').textContent, document.getElementById('bSubs').textContent, document.getElementById('bFormat').textContent].join(' | ')`).then((t) => { note("interface : " + t); return /Pilote/.test(t) && /Audio\s+VF/.test(t) && /ST\s+VF/.test(t) && /Ajusté/.test(t); }));
    R("barre épisode précédent/suivant", await js(`!document.getElementById('epBar').classList.contains('hidden') && !document.getElementById('eNext').classList.contains('hidden') && document.getElementById('ePrev').classList.contains('hidden')`));

    // Commandes masquées toutes seules -> l'image doit être visible dans la fenêtre.
    R("commandes masquées après 3 s", await waitFor(() => js(`document.body.classList.contains('idle')`), 8000));
    await sleep(300);
    const shot1 = await capture("1-video");
    if (base && shot1) {
      const f = sameFrac(stats(base, VIDEO), stats(shot1, VIDEO));
      R("image vidéo visible dans la fenêtre", f < 0.5, { identiqueAvant: +f.toFixed(3) }, true);
    }
    // Volume au clavier (affiche aussi les commandes).
    key("ArrowDown");
    R("volume au clavier (−5)", await waitFor(async () => Math.round(await prop("volume")) === 95, 3000), { volume: await prop("volume") });
    await sleep(400);
    const shot2 = await capture("2-commandes");
    if (shot1 && shot2) {
      const l1 = stats(shot1, VIDEO).lum, l2 = stats(shot2, VIDEO).lum;
      R("commandes dessinées par-dessus la vidéo (voile sombre)", l2 < l1 * 0.75, { sans: Math.round(l1), avec: Math.round(l2) }, true);
    }
    key("ArrowUp");

    // Menu audio : changement de piste.
    key("a");
    R("menu audio ouvert", await waitFor(() => js(`!document.getElementById('dlg').classList.contains('hidden') && document.querySelector('#dlg .dt').textContent === 'Langue audio'`), 3000));
    await sleep(300); await capture("3-menu-audio");
    note("menu audio : " + await js(`[...document.querySelectorAll('#dlg .item')].map(b => b.textContent).join(' / ')`));
    await js(`document.querySelectorAll('#dlg .item')[0].click()`);
    R("piste audio anglaise choisie", await waitFor(async () => (await prop("aid")) === 1, 3000), { aid: await prop("aid") });
    key("a"); await sleep(300); await js(`document.querySelectorAll('#dlg .item')[1].click()`);
    R("retour à la piste française", await waitFor(async () => (await prop("aid")) === 2, 3000));
    // Menu sous-titres : « Français » (complets).
    key("s");
    R("menu sous-titres ouvert", await waitFor(() => js(`document.querySelector('#dlg .dt').textContent === 'Sous-titres' && document.querySelectorAll('#dlg .item').length === 4`), 3000),
      await js(`[...document.querySelectorAll('#dlg .item')].map(b => b.textContent).join(' / ')`));
    await js(`document.querySelectorAll('#dlg .item')[2].click()`);
    R("sous-titres FR complets choisis", await waitFor(async () => (await prop("sid")) === 2, 3000), { sid: await prop("sid") });
    // Échap ferme d'abord les commandes, sans quitter.
    key("Escape"); await sleep(300);
    R("Échap masque les commandes sans quitter", H().opts && await js(`document.body.classList.contains('idle')`));
    // Format d'image.
    key("z");
    R("format « Plein écran » (recadré)", await waitFor(async () => (await prop("panscan")) === 1, 3000), { panscan: await prop("panscan") });
    for (let i = 0; i < 4; i++) { key("z"); await sleep(120); }
    R("retour au format « Ajusté »", await waitFor(async () => (await prop("panscan")) === 0 && (await prop("video-zoom")) === 0, 3000));
    // Style des sous-titres (taille grande puis normale).
    await js(`localStorage.setItem('pl_sub_size','large')`); await js(`applySubStyle()`);
    R("style des sous-titres appliqué", await waitFor(async () => Math.round(await prop("sub-font-size")) === 49, 3000), { size: await prop("sub-font-size") });
    await js(`localStorage.setItem('pl_sub_size','normal'); applySubStyle()`);
    // Luminosité (écran HDR).
    await js(`pickBright(); document.querySelectorAll('#dlg .item')[1].click(); true`);
    R("luminosité « Plus claire »", await waitFor(async () => Math.round(await prop("gamma")) === 12, 3000), { gamma: await prop("gamma") });
    await js(`pickBright(); document.querySelectorAll('#dlg .item')[0].click(); true`);
    R("luminosité « Normale »", await waitFor(async () => Math.round(await prop("gamma")) === 0, 3000));
    key("Escape"); await sleep(4000);
    await capture("4-sous-titres");

    // Fin d'épisode : bouton « Épisode suivant dans X s », puis enchaînement automatique.
    const dur = H().st.dur;
    player.cmd(["seek", Math.max(0, dur - 8), "absolute+exact"]);
    R("bouton « Épisode suivant dans X s »", await waitFor(() => js(`!document.getElementById('nextCard').classList.contains('hidden') ? document.getElementById('ncGo').textContent : ''`), 6000),
      await js(`document.getElementById('ncGo').textContent`));
    await capture("5-episode-suivant");
    since = Date.now();
    const navMsg = await waitMsg("player-nav", since - 8000, 20000);
    R("épisode suivant demandé à la fin", navMsg && navMsg.d.delta === 1 && navMsg.d.auto === true, navMsg && navMsg.d);
    const pid1 = H().mpv && H().mpv.pid;
    const r2 = await player.play({ url: URL, live: false, start: 0, fullscreen: false,
      meta: meta({ key: "ep:2", kind: "episode", title: "Autotest · S1 É2 — Suite", index: 1, count: 2, hasPrev: true, hasNext: false }) });
    R("épisode suivant enchaîné dans le même lecteur", r2 && r2.ok && r2.mode === "integrated" && H().mpv && H().mpv.pid === pid1, { prev: r2 && r2.prev, pid1, pid2: H().mpv && H().mpv.pid });
    R("épisode précédent noté comme terminé", r2 && r2.prev && r2.prev.ended === true, r2 && r2.prev);
    R("épisode 2 démarré", await waitFor(() => H().st.started, 20000));
    const e2 = H().st.pos;
    await sleep(2500);
    R("épisode 2 en lecture (pas resté en pause)", H().st.pos > e2 + 1.5 && !H().st.pause, { avant: e2, après: H().st.pos, pause: H().st.pause });
    R("pistes rechoisies pour l'épisode 2", H().st.aid === 2, { aid: H().st.aid, sid: H().st.sid });

    // Plein écran.
    main.setFullScreen(true);
    await waitFor(() => main.isFullScreen(), 5000); await sleep(1800);
    dbg = player.debug();
    if (process.platform === "win32") R("plein écran : vidéo à la bonne taille", near(dbg.mpvRect, dbg.wantRect), { mpv: dbg.mpvRect, want: dbg.wantRect });
    await capture("6-plein-ecran");
    main.setFullScreen(false);
    await waitFor(() => !main.isFullScreen(), 5000); await sleep(1500);
    dbg = player.debug();
    if (process.platform === "win32") R("sortie du plein écran : vidéo suit la fenêtre", near(dbg.mpvRect, dbg.wantRect), { mpv: dbg.mpvRect, want: dbg.wantRect });

    // Vraies touches tapées dans la fenêtre Binaire : elles vont au lecteur (M = couper le son).
    main.webContents.sendInputEvent({ type: "keyDown", keyCode: "M" });
    main.webContents.sendInputEvent({ type: "char", keyCode: "m" });
    main.webContents.sendInputEvent({ type: "keyUp", keyCode: "M" });
    R("touche M dans la fenêtre Binaire = couper le son", await waitFor(async () => (await prop("mute")) === true, 3000), { mute: await prop("mute") });
    main.webContents.sendInputEvent({ type: "keyDown", keyCode: "M" });
    main.webContents.sendInputEvent({ type: "keyUp", keyCode: "M" });
    R("touche M à nouveau = son rétabli", await waitFor(async () => (await prop("mute")) === false, 3000));
    R("le catalogue derrière ne reçoit pas les touches", await main.webContents.executeJavaScript(`(window.__keysSeen || 0) === 0`, true));

    // Fenêtre réduite puis restaurée, puis déplacée / redimensionnée : la vidéo suit.
    if (process.platform === "win32") {
      main.minimize();
      await waitFor(() => main.isMinimized(), 4000); await sleep(800);
      R("fenêtre réduite : vidéo cachée avec elle", !player.debug().mpvVisible, { mpvVisible: player.debug().mpvVisible, commandes: ov().isVisible() });
      main.restore();
      await waitFor(() => !main.isMinimized(), 4000); await sleep(1200);
      dbg = player.debug();
      R("fenêtre restaurée : vidéo revenue à sa place", dbg.mpvVisible && near(dbg.mpvRect, dbg.wantRect), { mpv: dbg.mpvRect, want: dbg.wantRect });
      main.unmaximize(); await sleep(500);
      main.setBounds({ x: 60, y: 40, width: 820, height: 560 }); await sleep(900);
      dbg = player.debug();
      R("fenêtre déplacée / redimensionnée : vidéo suit", near(dbg.mpvRect, dbg.wantRect), { mpv: dbg.mpvRect, want: dbg.wantRect });
      await capture("6b-fenetre-reduite");
      main.maximize(); await sleep(900);
      dbg = player.debug();
      R("fenêtre agrandie : vidéo suit", near(dbg.mpvRect, dbg.wantRect), { mpv: dbg.mpvRect, want: dbg.wantRect });
    }

    // Souris (événements envoyés à l'interface) : clic sur « reculer », double-clic = plein écran.
    {
      const at = await js(`(() => { const r = document.getElementById('cRew').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
      const wc = ov().webContents;
      const z = wc.getZoomFactor();
      note("bouton reculer à " + JSON.stringify(at) + " (zoom " + z + ") — " + await js(`JSON.stringify({ w: innerWidth, h: innerHeight, zoom: document.documentElement.style.zoom, idle: document.body.classList.contains('idle'), ici: (document.elementFromPoint(${at.x}, ${at.y}) || {}).id || (document.elementFromPoint(${at.x}, ${at.y}) || {}).tagName })`) + " fenêtre " + JSON.stringify(ov().getBounds()));
      const mouse = (type, x, y, extra) => wc.sendInputEvent(Object.assign({ type, x, y, button: "left", clickCount: 1 }, extra || {}));
      player.cmd(["seek", 30, "absolute+exact"]); await waitFor(() => H().st.pos >= 29, 3000);
      mouse("mouseMove", 20, 20); await sleep(150);
      await waitFor(() => js(`!document.body.classList.contains('idle')`), 2000);
      const p0 = H().st.pos;
      // sendInputEvent attend des coordonnées de fenêtre (= coordonnées de la page × zoom).
      const bx = Math.round(at.x * z), by = Math.round(at.y * z);
      await js(`window.__ev = []; ['mousemove','mousedown','click'].forEach((t) => document.addEventListener(t, (e) => { if (window.__ev.length < 30) window.__ev.push(t + ':' + (e.target.id || e.target.tagName) + '@' + e.clientX + ',' + e.clientY + (document.body.classList.contains('idle') ? ' idle' : '')); }, true)); true`);
      mouse("mouseMove", bx, by); mouse("mouseDown", bx, by); mouse("mouseUp", bx, by);
      await sleep(300);
      note("souris : " + await js(`JSON.stringify(window.__ev)`));
      R("clic sur « reculer de 10 s »", await waitFor(() => H().st.pos < p0 - 5, 3000), { avant: p0, après: H().st.pos });
      const fs0 = main.isFullScreen();
      const p1 = H().st.pause;
      mouse("mouseMove", 40, 300);
      mouse("mouseDown", 40, 300, { clickCount: 1 }); mouse("mouseUp", 40, 300, { clickCount: 1 });
      mouse("mouseDown", 40, 300, { clickCount: 2 }); mouse("mouseUp", 40, 300, { clickCount: 2 });
      R("double-clic = plein écran", await waitFor(() => main.isFullScreen() !== fs0, 4000));
      await sleep(1200);
      R("pas de pause sur un double-clic", H().st.pause === p1, { avant: p1, après: H().st.pause });
      // Clic simple sur l'image = pause, puis reprise.
      mouse("mouseDown", 40, 300); mouse("mouseUp", 40, 300);
      R("clic sur l'image = pause", await waitFor(() => H().st.pause === true, 2000));
      mouse("mouseMove", 44, 302); mouse("mouseDown", 44, 302); mouse("mouseUp", 44, 302);
      R("nouveau clic = reprise", await waitFor(() => H().st.pause === false, 2000));
      main.setFullScreen(fs0); await waitFor(() => main.isFullScreen() === fs0, 4000); await sleep(1000);
    }

    // Plantage de mpv : relance automatique au même endroit.
    player.cmd(["seek", 10, "absolute+exact"]); await sleep(1200);
    try { process.kill(H().mpv.pid); } catch (e) { note("kill : " + e.message); }
    R("relance automatique après plantage", await waitFor(() => H().restarts === 1 && H().st.started && H().attached, 30000), { restarts: H().restarts, pos: H().st.pos });
    R("reprise au même endroit après la relance", H().st.pos >= 5, { pos: H().st.pos });

    // Bouton Retour : fermeture propre.
    since = Date.now();
    await js(`document.getElementById('back').click()`);
    const closedMsg = await waitMsg("mpv-closed", since, 6000);
    R("fermeture par « Retour »", !!closedMsg, closedMsg && closedMsg.d);
    await sleep(600);
    R("interface du lecteur masquée", !ov().isVisible());
    R("mpv arrêté", !H().mpv && !H().opts);
    await capture("7-apres-fermeture");

    // ===== 2. Direct + zapping =====
    const r3 = await player.play({ url: URL, live: true, fullscreen: false, meta: meta({ key: "live:2", kind: "live", title: "Chaîne test 2", index: 1, count: 3 }) });
    R("direct lancé", r3 && r3.ok && r3.mode === "integrated");
    R("direct démarré", await waitFor(() => H().st.started, 30000));
    R("interface « EN DIRECT »", await js(`document.body.classList.contains('live') && getComputedStyle(document.getElementById('bar')).display === 'none' && !document.getElementById('cNext').classList.contains('hidden')`));
    R("numéro de chaîne affiché", await js(`document.querySelector('#info .t').textContent`).then((t) => /^2\/3/.test(t)));
    await capture("8-direct");
    await waitFor(() => js(`document.body.classList.contains('idle')`), 8000);
    since = Date.now();
    key("ArrowDown");
    const zap = await waitMsg("player-nav", since, 4000);
    R("zapping ↓ (commandes masquées) = chaîne suivante", zap && zap.d.delta === 1, zap && zap.d);
    const r4 = await player.play({ url: URL, live: true, fullscreen: false, meta: meta({ key: "live:3", kind: "live", title: "Chaîne test 3", index: 2, count: 3 }) });
    R("chaîne suivante enchaînée", r4 && r4.ok && await waitFor(() => H().st.started, 20000));
    player.stop("autotest");
    await sleep(800);

    // ===== 3. Message d'erreur =====
    const r5 = await player.play({ url: URL.replace("test.mkv", "absent.mkv"), live: false, fullscreen: false, meta: meta({ key: "movie:x", kind: "movie", title: "Film introuvable" }) });
    R("vidéo introuvable : lecteur ouvert", r5 && r5.ok);
    R("message « Lecture impossible »", await waitFor(() => js(`document.querySelector('#dlg .dt').textContent === 'Lecture impossible' && !document.getElementById('dlg').classList.contains('hidden')`), 15000));
    await capture("9-erreur");
    player.stop("autotest");
    await sleep(800);

    // ===== 4. Mode classique (fenêtre mpv séparée) =====
    const r6 = await player.play({ url: URL, live: false, mode: "classic", meta: meta({ key: "movie:1", kind: "movie", title: "Classique" }) });
    R("mode classique lancé", r6 && r6.ok && r6.mode === "classic", r6);
    R("mode classique : lecture démarrée", await waitFor(() => H().st.started, 30000));
    R("mode classique : interface intégrée cachée", !ov() || !ov().isVisible());
    await capture("10-classique");
    player.stop("autotest");
    await sleep(800);
  } catch (e) {
    R("exception pendant l'autotest", false, String(e && e.stack || e));
  }
  try { fs.writeFileSync(path.join(out, "events.txt"), player.debug().events.join("\n")); } catch (e) {}
  for (const f of ["mpv-last.log", "mpv-cmd.log", "binaire-crash.log"]) {
    try { fs.copyFileSync(path.join(app.getPath("userData"), f), path.join(out, f)); } catch (e) {}
  }
  server.close();
  finish();
};
