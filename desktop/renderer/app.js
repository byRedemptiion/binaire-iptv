import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, getDocs, getDoc, doc, setDoc, deleteDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { KIND, makeProvider, subTypeLabel } from "./providers.js";
import { AVATARS } from "./avatars-list.js";
import { UNKNOWN, detectCountry, countryName, keptCountries, setKeptCountries, countryAllowed } from "./countries.js";

const fb = initializeApp({
  apiKey: "AIzaSyD4AGPutgrGhmttoeeVuHhJQs8rzqJuQac",
  authDomain: "binaire-iptv.firebaseapp.com",
  projectId: "binaire-iptv",
  storageBucket: "binaire-iptv.firebasestorage.app",
  messagingSenderId: "712562892693",
  appId: "1:712562892693:web:3c4b359ea30a0fff9b209c"
});
const auth = getAuth(fb);
const db = getFirestore(fb);
const $ = (id) => document.getElementById(id);
const ACCENTS = ["#E5203A", "#3B7BF6", "#16A34A", "#EA7A0C", "#8B5CF6", "#DB2777", "#0E9F9A", "#C9A227"];

// Réglages de nettoyage/affichage (locaux au PC)
const ALLQ = { "4K": true, FHD: true, HD: true, SD: true };
function getCfg() {
  let c; try { c = Object.assign({ clean: true, merge: true, adult: false }, JSON.parse(localStorage.getItem("cfg") || "{}")); } catch (e) { c = { clean: true, merge: true, adult: false }; }
  c.q = Object.assign({}, ALLQ, c.q || {});
  return c;
}
// Qualité indiquée dans un nom de catégorie ou de chaîne (null si aucune).
function qualityOf(s) {
  s = s || "";
  if (/(^|[^A-Z0-9])(4K|UHD|2160P?)(?![A-Z0-9])/i.test(s) || /⁴ᴷ|ᵁᴴᴰ/.test(s)) return "4K";
  if (/(^|[^A-Z0-9])(FHD|1080[PI]?)(?![A-Z0-9])/i.test(s) || /ᶠᴴᴰ/.test(s)) return "FHD";
  if (/(^|[^A-Z0-9])(HD|720P?)(?![A-Z0-9])/i.test(s) || /ᴴᴰ/.test(s)) return "HD";
  if (/(^|[^A-Z0-9])(SD|LQ|576P?)(?![A-Z0-9])/i.test(s) || /ˢᴰ|ᴸQ/.test(s)) return "SD";
  return null;
}
function qualityAllowed(s, cfg) { const q = qualityOf(s); return !q || cfg.q[q] !== false; }
function setCfg(c) { localStorage.setItem("cfg", JSON.stringify(c)); }
function cleanName(s) {
  let n = (s || "").trim();
  n = n.replace(/^[[(|]*\s*[A-Z]{2,4}\s*[\])|:\-–>]+\s*/, "");
  n = n.replace(/\b(FHD|UHD|HD|SD|4K|8K|1080p?|720p?|H\.?265|H\.?264|HEVC|MULTI)\b/gi, " ");
  n = n.replace(/\s{2,}/g, " ").replace(/[\s\-|:]+$/, "").replace(/^[\s\-|:]+/, "").trim();
  return n || s;
}
function isAdultName(s) { return /(adult|xxx|porn|\bsex\b|\+?18\+?|hot\b)/i.test(s || ""); }
function applyCleanup(kind, items) {
  const cfg = getCfg();
  let out = items;
  if (kind === KIND.LIVE) out = out.filter((it) => qualityAllowed(it.name, cfg));
  if (cfg.clean) out = out.map((it) => Object.assign({}, it, { name: cleanName(it.name) }));
  if (cfg.merge && kind === KIND.LIVE) {
    const seen = new Set();
    out = out.filter((it) => { const k = (it.name || "").toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  }
  return out;
}
const ASPECTS = [["contain", "Ajusté"], ["cover", "Plein écran"], ["fill", "Étiré"], ["z15", "Zoom +15%"], ["z33", "Zoom cinéma"]];
function applyAspect() {
  const v = $("video"); const m = localStorage.getItem("aspect") || "contain";
  v.style.objectFit = (m === "z15" || m === "z33") ? "contain" : m;
  v.style.transform = "scale(" + (m === "z15" ? 1.15 : m === "z33" ? 1.34 : 1) + ")";
}

let uid = null, subs = [], profiles = [], profile = null;
let sub = null, prov = null;
let curKind = null, curItems = [], player = null, curCatId = null;
const allCache = {}; // "subId:kind" -> tous les éléments (pour la recherche globale)

// Lecteur mpv (moteur VLC) : détecté au démarrage, repli sur le lecteur intégré sinon.
const STB_UA_PLAYER = "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3";
let mpvOk = false;
if (window.binaire && window.binaire.mpvAvailable) window.binaire.mpvAvailable().then((v) => { mpvOk = v; });
// Erreurs de l'interface -> journal de plantage.
window.addEventListener("error", (e) => { try { window.binaire && window.binaire.log && window.binaire.log("erreur : " + e.message + " @" + e.filename + ":" + e.lineno); } catch (x) {} });
window.addEventListener("unhandledrejection", (e) => { try { window.binaire && window.binaire.log && window.binaire.log("promesse : " + (e.reason && e.reason.stack || e.reason)); } catch (x) {} });
// Lecteur : intégré à la fenêtre (mêmes boutons que sur mobile) ou fenêtre mpv séparée.
let mpvCtx = null;   // film/épisode en cours (pour la reprise)
let playQ = null;    // file de lecture : chaînes de la catégorie, épisodes de la saison…
let inPlayer = false; // le lecteur intégré est ouvert
const playerMode = () => (localStorage.getItem("player_mode") === "classic" ? "classic" : "integrated");
const playerFs = () => localStorage.getItem("player_fs") !== "0"; // plein écran par défaut, comme sur mobile
const accentHex = () => (getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || ACCENTS[0]);
function saveProgress(c, d) {
  if (!c || !d || !(d.dur > 0)) return;
  if (!d.ended && !(d.pos > 10)) return;
  saveResumeEntry(Object.assign({}, c, { pos: Math.round((d.ended ? d.dur : d.pos) * 1000), dur: Math.round(d.dur * 1000) }));
}
// ---------- Abonnement à 1 écran : le dernier appareil qui lance une lecture prend la main ----------
// Même jeton que l'appli Android (users/{compte}/live/current) : en lançant une lecture ici, la TV
// coupe la sienne ; si la TV (ou un téléphone) lance une lecture, le PC coupe la sienne et libère
// la connexion au fournisseur. Sans ça, la TV se voyait refuser la lecture tant que le PC regardait.
const PC_DEVICE = (() => {
  let id = localStorage.getItem("pcDeviceId");
  if (!id) { id = "pc-" + (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)); localStorage.setItem("pcDeviceId", id); }
  return id;
})();
let lockUnsub = null, lockAt = 0;
const maxConnCache = {};
async function singleScreen() {
  if (!sub || !prov || !prov.maxConnections) return true;
  if (maxConnCache[sub.id] == null) maxConnCache[sub.id] = await prov.maxConnections();
  return maxConnCache[sub.id] <= 1;
}
async function claimPlayback() {
  if (!uid) return;
  try {
    if (!(await singleScreen())) return;
    lockAt = Date.now();
    const ref = doc(db, "users", uid, "live", "current");
    await setDoc(ref, { device: PC_DEVICE, name: "PC Windows", at: lockAt });
    if (lockUnsub) return; // déjà à l'écoute
    lockUnsub = onSnapshot(ref, (snap) => {
      const d = snap.data();
      if (!d || !d.device || d.device === PC_DEVICE || !(+d.at > lockAt)) return;
      const who = d.name || "un autre appareil";
      releasePlayback();
      if (mpvCtx || inPlayer) window.binaire.mpvStop && window.binaire.mpvStop(); // la reprise est enregistrée à la fermeture
      if (!$("player").classList.contains("hidden")) { saveResume(); stopPlayback(); $("player").classList.add("hidden"); }
      toast("Lecture reprise sur " + who + " : le PC libère la connexion");
    }, () => {});
  } catch (e) { /* hors ligne : la lecture continue */ }
}
function releasePlayback() { if (lockUnsub) { try { lockUnsub(); } catch (e) {} lockUnsub = null; } }

if (window.binaire && window.binaire.onMpvClosed) window.binaire.onMpvClosed((d) => {
  releasePlayback();
  const c = mpvCtx; mpvCtx = null; playQ = null; inPlayer = false;
  saveProgress(c, d);
  if (d && d.why === "ouverture impossible") toast("Lecture impossible : la vidéo ne s'ouvre pas (hors ligne ou trop de connexions)");
  if (specialView) setTimeout(() => { try { specialView(); } catch (e) {} }, 300);
  if (!$("seriesOverlay").classList.contains("hidden") && seriesCtx && seriesCtx.curSeason) renderEpisodes(seriesCtx.curSeason);
});
// Reprise enregistrée aussi toutes les minutes pendant la lecture.
if (window.binaire && window.binaire.onPlayerProgress) window.binaire.onPlayerProgress((d) => { if (mpvCtx) saveProgress(mpvCtx, d); });
// Boutons précédent / suivant du lecteur, fin d'épisode, zapping.
if (window.binaire && window.binaire.onPlayerNav) window.binaire.onPlayerNav((d) => navQueue(d.delta || 0));
if (window.binaire && window.binaire.onPlayerFallback) window.binaire.onPlayerFallback(() => toast("Lecteur intégré indisponible : lecture dans une fenêtre mpv séparée"));
function useMpv() { return mpvOk && localStorage.getItem("mpv") !== "0"; }
function stalkerExtras() {
  if (!sub || !(sub.server || "").startsWith("stalker:")) return {};
  return { userAgent: STB_UA_PLAYER, headers: ["Cookie: mac=" + encodeURIComponent(sub.user)] };
}
async function tryMpv(opts, ctx) {
  const prevCtx = mpvCtx;
  try {
    const r = await window.binaire.mpvPlay(Object.assign({ mode: playerMode(), fullscreen: playerFs() }, opts));
    if (r && r.ok) {
      if (prevCtx && r.prev) saveProgress(prevCtx, r.prev); // vidéo quittée (épisode précédent…)
      mpvCtx = ctx || null; inPlayer = r.mode === "integrated";
      claimPlayback();
      if (r.mode === "classic") toast("Lecture mpv — Échap pour revenir");
      return true;
    }
  } catch (e) {}
  return false;
}
// Erreur pendant que le lecteur est ouvert (chaîne suivante introuvable…) : message dans le lecteur.
function playerFail(msg) { if (inPlayer && window.binaire.playerError) { window.binaire.playerError(msg); return true; } return false; }
async function navQueue(delta) {
  const q = playQ; if (!q || !delta) return;
  if (q.kind === "live") {
    const n = q.items.length; if (!n) return;
    const i = ((q.index + delta) % n + n) % n;
    q.index = i; // zapping rapide : chaque appui avance d'une chaîne
    return playLive(q.items[i], q.items, i);
  }
  if (q.kind === "episode") {
    const i = q.index + delta;
    if (i < 0 || i >= q.items.length) return;
    q.index = i;
    return playEpisode(q.items[i], q.seriesName, Object.assign({}, q.extra, { queue: q.items, index: i }));
  }
}
// Guide TV « en ce moment / ensuite » (Xtream), affiché dans le lecteur comme sur Android.
async function loadEpg(it) {
  if (!prov || !prov.shortEpg) return;
  try {
    const epg = await prov.shortEpg(it.id);
    if (epg && epg.length && window.binaire.playerUpdate) window.binaire.playerUpdate({ key: "live:" + it.id, epg });
  } catch (e) {}
}

const views = ["login", "locked", "who", "home", "browse", "settings"];
const show = (v) => views.forEach((x) => $(x).classList.toggle("hidden", x !== v));
function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("show"), 2400); }
function setAccent(i) { document.documentElement.style.setProperty("--accent", ACCENTS[(+i) || 0] || ACCENTS[0]); }
const esc = (s) => String(s ?? "");

// Fond d'écran (comme l'appli) + horloge
function applyBackground() { document.body.className = "bg-" + (localStorage.getItem("bg") || "binaire"); }
function tickClock() { const el = $("clock"); if (el) { const d = new Date(); el.textContent = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); } }
applyBackground();
// Mises à jour : vérifiées au démarrage puis toutes les 6 h, bandeau « Mettre à jour ».
async function checkUpdate(manual) {
  if (!window.binaire || !window.binaire.updateCheck) return;
  const u = await window.binaire.updateCheck().catch(() => null);
  if (manual === true && !u) return toast("Impossible de vérifier pour l'instant, réessaie plus tard.");
  if (manual === true && !u.newer) return toast("Tu as déjà la dernière version (v" + ((window.binaire && window.binaire.version) || "?") + ")");
  if (!u || !u.newer || document.getElementById("updBar")) return;
  const bar = document.createElement("div"); bar.id = "updBar"; bar.className = "updbar";
  bar.innerHTML = `<span>🎉 Nouvelle version <b>v${esc(u.version)}</b> disponible</span><button id="updGo">Mettre à jour</button><button class="ghost" id="updLater">Plus tard</button>`;
  document.body.appendChild(bar);
  $("updLater").onclick = () => bar.remove();
  $("updGo").onclick = async () => {
    if (u.portable) { window.open("https://byredemptiion.github.io/binaire-iptv/telechargement.html", "_blank"); return; }
    $("updGo").disabled = true; $("updLater").remove();
    bar.querySelector("span").textContent = "Téléchargement de la mise à jour… 0 %";
    window.binaire.onUpdateProgress((p) => { bar.querySelector("span").textContent = "Téléchargement de la mise à jour… " + p + " %"; });
    const r = await window.binaire.updateInstall(u.url);
    bar.querySelector("span").textContent = r && r.ok ? "Installation… l'appli va redémarrer toute seule." : "Échec du téléchargement, réessaie plus tard.";
    if (!(r && r.ok)) $("updGo").disabled = false;
  };
}
setTimeout(checkUpdate, 4000); setInterval(checkUpdate, 6 * 3600e3);
{ const v = document.createElement("div"); v.className = "appver"; v.textContent = "Binaire IPTV PC · v" + ((window.binaire && window.binaire.version) || "?"); document.body.appendChild(v); }
tickClock(); setInterval(tickClock, 15000);

// ---------- Connexion ----------
const DM3U = "m3u:", DSTALKER = "stalker:";
function lmsg(t, ok) { $("l-msg").textContent = t || ""; $("l-msg").className = "msg" + (t ? (ok ? " ok" : " err") : ""); }
function dmsg(t, ok) { $("d-msg").textContent = t || ""; $("d-msg").className = "msg" + (t ? (ok ? " ok" : " err") : ""); }

// Bascule compte / abonnement direct
$("mAccount").onclick = () => setLoginMode("account");
$("mDirect").onclick = () => setLoginMode("direct");
function setLoginMode(m) {
  $("mAccount").setAttribute("aria-selected", m === "account");
  $("mDirect").setAttribute("aria-selected", m === "direct");
  $("f-login").classList.toggle("hidden", m !== "account");
  $("f-direct").classList.toggle("hidden", m !== "direct");
}

// Compte : connexion / création / mot de passe oublié
let accMode = "login";
$("accToggle").onclick = () => {
  accMode = accMode === "login" ? "signup" : "login";
  $("l-go").textContent = accMode === "signup" ? "Créer mon compte" : "Se connecter";
  $("accToggle").textContent = accMode === "signup" ? "Déjà un compte ? Se connecter" : "Pas de compte ? En créer un";
  $("accForgot").classList.toggle("hidden", accMode === "signup");
  $("accLead").textContent = accMode === "signup"
    ? "Crée ton compte : un e-mail de confirmation te sera envoyé."
    : "Connecte-toi pour retrouver tes abonnements et profils sur tous tes appareils.";
  lmsg("");
};
$("f-login").onsubmit = async (e) => {
  e.preventDefault();
  $("l-go").disabled = true; lmsg("");
  try {
    if (accMode === "signup") {
      const cred = await createUserWithEmailAndPassword(auth, $("email").value.trim(), $("pass").value);
      try { await sendEmailVerification(cred.user); } catch (x) {}
      lmsg("Compte créé ! Clique sur le lien reçu par mail, puis connecte-toi.", true);
    } else {
      await signInWithEmailAndPassword(auth, $("email").value.trim(), $("pass").value);
    }
  } catch (err) {
    const c = (err && err.code) || "";
    lmsg(c.includes("email-already-in-use") ? "Un compte existe déjà avec cet e-mail."
      : c.includes("weak-password") ? "Mot de passe trop court (6 caractères min)."
      : c.includes("invalid-email") ? "Adresse e-mail invalide."
      : "E-mail ou mot de passe incorrect.");
  } finally { $("l-go").disabled = false; }
};
$("accForgot").onclick = async () => {
  const em = $("email").value.trim();
  if (!em) return lmsg("Écris d'abord ton e-mail.");
  try { await sendPasswordResetEmail(auth, em); lmsg("E-mail envoyé : suis le lien pour changer ton mot de passe.", true); }
  catch (err) { lmsg("Envoi impossible. Vérifie l'adresse."); }
};

// Abonnement direct (sans compte)
let dType = "x";
for (const [b, t] of [["dX", "x"], ["dM", "m"], ["dS", "s"]]) {
  $(b).onclick = () => {
    dType = t;
    $("dX").setAttribute("aria-selected", t === "x"); $("dM").setAttribute("aria-selected", t === "m"); $("dS").setAttribute("aria-selected", t === "s");
    $("dXfields").classList.toggle("hidden", t !== "x");
    $("dMfields").classList.toggle("hidden", t !== "m");
    $("dSfields").classList.toggle("hidden", t !== "s");
    dmsg("");
  };
}
$("f-direct").onsubmit = (e) => {
  e.preventDefault();
  let server, user, pass, name = $("dName").value.trim() || "Mon abonnement";
  if (dType === "x") {
    server = $("dServer").value.trim(); user = $("dUser").value.trim(); pass = $("dPass").value.trim();
    if (!server || !user || !pass) return dmsg("Remplis le serveur, l'identifiant et le mot de passe.");
    if (!/^https?:\/\//i.test(server)) server = "http://" + server;
    server = server.replace(/\/(player_api\.php|get\.php|c)\/?$/i, "").replace(/\/+$/, "");
  } else if (dType === "m") {
    let link = $("dM3u").value.trim();
    if (!link) return dmsg("Colle le lien de ta liste M3U.");
    if (!/^https?:\/\//i.test(link)) link = "http://" + link;
    server = DM3U + link; user = "m3u"; pass = "m3u";
  } else {
    let portal = $("dPortal").value.trim();
    const mac = $("dMac").value.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    if (!portal) return dmsg("Entre l'adresse du portail.");
    if (!/^https?:\/\//i.test(portal)) portal = "http://" + portal;
    if (mac.length !== 12) return dmsg("La MAC doit faire 12 caractères (ex. 00:1A:79:AA:BB:CC).");
    server = DSTALKER + portal.replace(/\/+$/, ""); user = mac.match(/.{2}/g).join(":"); pass = "";
  }
  const ls = { id: "local", name, server, user, pass };
  localStorage.setItem("localSub", JSON.stringify(ls));
  localStorage.setItem("useLocal", "1");
  startLocal();
};

function startLocal() {
  let ls; try { ls = JSON.parse(localStorage.getItem("localSub") || "null"); } catch (e) { ls = null; }
  if (!ls) return show("login");
  uid = null; subs = [ls]; profiles = [{ id: "p1", name: "Moi", color: 0 }];
  enterProfile(profiles[0]);
}

$("logout").onclick = () => { stopPlayback(); localStorage.removeItem("useLocal"); if (auth.currentUser) signOut(auth); else show("login"); };

onAuthStateChanged(auth, async (user) => {
  if (user) {
    if (!user.emailVerified) { setLoginMode("account"); lmsg("Confirme d'abord ton e-mail (lien reçu par mail), puis reconnecte-toi."); return show("login"); }
    localStorage.removeItem("useLocal");
    uid = user.uid;
    return loadAccount();
  }
  // Version PC = Premium : plus d'accès sans compte Binaire.
  localStorage.removeItem("useLocal");
  show("login");
});

async function loadAccount() {
  const pcVer = (window.binaire && window.binaire.version) || "";
  // Version PC réservée à Premium (essai de 7 jours démarré au premier usage du compte).
  let u = null;
  try { const s = await getDoc(doc(db, "users", uid)); u = s.exists() ? s.data() : {}; } catch (e) { u = null; }
  if (u) {
    if (!u.trialUntil && (!u.plan || u.plan === "free")) {
      const until = Date.now() + 7 * 864e5;
      try { await setDoc(doc(db, "users", uid), { trialUntil: until }, { merge: true }); u.trialUntil = until; } catch (e) {}
    }
    showPlan(u);
    if (!isPremium(u)) {
      $("lockLead").textContent = u.trialUntil ? "Ton essai Premium de 7 jours est terminé. Passe à Premium pour continuer à regarder Binaire IPTV sur ton PC." : "Passe à Premium pour regarder Binaire IPTV sur ton PC.";
      setDoc(doc(db, "users", uid), { pcVersion: pcVer, pcLocked: Date.now() }, { merge: true }).catch(() => {});
      return show("locked");
    }
  }
  // Version PC utilisée + dernière utilisation (panneau admin) — seulement si l'accès est accordé.
  setDoc(doc(db, "users", uid), { pcVersion: pcVer, pcSeen: Date.now() }, { merge: true }).catch(() => {});
  try {
    const sSnap = await getDocs(collection(db, "users", uid, "subs"));
    subs = sSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const pSnap = await getDocs(collection(db, "users", uid, "profiles"));
    profiles = pSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) { subs = []; profiles = []; }
  if (!profiles.length) profiles = [{ id: "p1", name: "Moi", color: 0 }];
  // Même ordre que sur la TV (champ pos synchronisé).
  profiles.sort((a, b) => (a.pos ?? 1e9) - (b.pos ?? 1e9));
  // Choix du profil
  if (profiles.length === 1) return selectProfile(profiles[0]);
  renderWho();
}

// ---------- Formule (à droite du titre) ----------
function isPremium(u) {
  const now = Date.now(), p = u.plan || "free";
  if (["founder", "lifetime", "gift", "tester"].includes(p)) return true;
  if ((p === "monthly" || p === "yearly") && (!u.planUntil || u.planUntil > now)) return true;
  return (u.trialUntil || 0) > now;
}
$("lockSubscribe").onclick = () => window.open("https://byredemptiion.github.io/binaire-iptv/compte.html", "_blank");
$("lockRetry").onclick = () => { $("lock-msg").className = "msg"; loadAccount(); };
$("lockLogout").onclick = () => signOut(auth);
$("setUpdate").onclick = () => checkUpdate(true);
function showPlan(u) {
  const now = Date.now(), p = u.plan || "free";
  let txt = "Gratuit", gold = true;
  if (p === "founder") txt = "👑 Fondateur";
  else if (p === "lifetime") txt = "⭐ À vie";
  else if (p === "gift" || p === "tester") txt = "⭐ Premium";
  else if ((p === "monthly" || p === "yearly") && (!u.planUntil || u.planUntil > now)) txt = p === "monthly" ? "⭐ Mensuel" : "⭐ Annuel";
  else if (u.trialUntil > now) txt = "⭐ Essai · " + Math.ceil((u.trialUntil - now) / 864e5) + " j";
  else gold = false;
  document.querySelectorAll(".planChip").forEach((c) => { c.textContent = txt; c.classList.toggle("gold", gold); c.classList.remove("hidden"); });
}

// ---------- Qui regarde ----------
let manageMode = false;
function faceHtml(p, cls = "av") {
  const color = ACCENTS[(+p.color) || 0] || ACCENTS[0];
  const letter = esc((p.name || "?").trim().charAt(0).toUpperCase());
  return p.avatar
    ? `<div class="${cls} pic"><img src="avatars/${esc(p.avatar)}" alt="" onerror="this.parentNode.textContent='${letter}';this.parentNode.style.background='${color}'"></div>`
    : `<div class="${cls}" style="background:${color}">${letter}</div>`;
}
function renderWho() {
  show("who");
  $("whoTitle").textContent = manageMode ? "Gérer les profils" : "Qui regarde ?";
  $("whoManage").textContent = manageMode ? "Terminé" : "Gérer les profils";
  $("whoManage").classList.toggle("hidden", !uid);
  const box = $("profList"); box.innerHTML = "";
  for (const p of profiles) {
    const el = document.createElement("div"); el.className = "prof" + (manageMode ? " edit" : "");
    el.innerHTML = `${faceHtml(p)}<div class="nm">${esc(p.name || "Profil")}${p.pin ? ' <span class="lock" title="Protégé par un code">🔒</span>' : ""}</div>${p.kid ? '<div class="kid">Profil Enfant</div>' : ""}`;
    el.onclick = () => (manageMode ? openProfileEditor(p) : selectProfile(p));
    box.appendChild(el);
  }
  if (uid && profiles.length < 8) {
    const add = document.createElement("div"); add.className = "prof";
    add.innerHTML = '<div class="av add">+</div><div class="nm">Ajouter</div>';
    add.onclick = () => openProfileEditor(null);
    box.appendChild(add);
  }
}
$("whoManage").onclick = () => { manageMode = !manageMode; renderWho(); };

// Ouvre un profil : code demandé s'il est protégé (comme sur la TV).
function selectProfile(p) {
  if (p.pin) return askPin(`Code de « ${p.name || "Profil"} »`, String(p.pin), () => enterProfile(p));
  enterProfile(p);
}
async function enterProfile(p) {
  manageMode = false;
  setProfile(p);
  await loadProfileData();
  afterProfile();
}
function setProfile(p) { profile = p; const saved = localStorage.getItem("accent:" + p.id); if (saved) document.documentElement.style.setProperty("--accent", saved); else setAccent(p.color); $("profName").textContent = p.name || "Moi";
  const dot = document.querySelector("#profChip .dot");
  if (dot) dot.innerHTML = p.avatar ? `<img src="avatars/${esc(p.avatar)}" alt="">` : "";
  if (dot) dot.classList.toggle("pic", !!p.avatar); }

function afterProfile() {
  // Abonnement : dernier utilisé ou le premier
  const lastSub = localStorage.getItem("lastSub");
  sub = subs.find((s) => s.id === lastSub) || subs[0] || null;
  fillSubPickers();
  openProvider();
  show("home");
}

function fillSubPickers() {
  const opts = subs.map((s) => `<option value="${esc(s.id)}">${esc(s.name || "Abonnement")} · ${subTypeLabel(s)}</option>`).join("");
  for (const sel of [$("subPick"), $("setSub")]) {
    sel.innerHTML = opts || `<option>Aucun abonnement</option>`;
    if (sub) sel.value = sub.id;
  }
  $("setProf").innerHTML = profiles.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  if (profile) $("setProf").value = profile.id;
}
$("subPick").onchange = (e) => switchSub(e.target.value);
$("setSub").onchange = (e) => { switchSub(e.target.value); $("subPick").value = e.target.value; };
function switchSub(id) { sub = subs.find((s) => s.id === id); if (sub) localStorage.setItem("lastSub", sub.id); openProvider(); toast("Abonnement : " + (sub?.name || "")); }
$("setProf").onchange = (e) => { const p = profiles.find((x) => x.id === e.target.value); if (p && p.id !== profile?.id) selectProfile(p); };

function openProvider() { prov = sub ? makeProvider(sub) : null; for (const k in allCache) delete allCache[k]; }

// ---------- Fenêtre modale (code, édition de profil) ----------
function openModal(html) { $("mbox").innerHTML = html; $("modal").classList.remove("hidden"); }
function closeModal() { $("modal").classList.add("hidden"); $("mbox").innerHTML = ""; }
$("modal").addEventListener("click", (e) => { if (e.target === $("modal")) closeModal(); });

function askPin(title, expected, onOk) {
  openModal(`<div class="mtitle">${esc(title)}</div>
    <input id="pinIn" class="pin" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="••••">
    <div class="msg err" id="pinMsg"></div>
    <div class="mrow"><button class="sec" id="pinCancel">Annuler</button><button id="pinOk">Valider</button></div>`);
  const inp = $("pinIn"); inp.focus();
  const check = () => {
    if (inp.value === expected) { closeModal(); onOk(); }
    else { $("pinMsg").textContent = "Code incorrect"; inp.value = ""; inp.focus(); $("mbox").classList.remove("shake"); void $("mbox").offsetWidth; $("mbox").classList.add("shake"); }
  };
  $("pinOk").onclick = check;
  $("pinCancel").onclick = closeModal;
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") check(); if (e.key === "Escape") closeModal(); });
  inp.addEventListener("input", () => { inp.value = inp.value.replace(/\D/g, ""); if (inp.value.length === 4) check(); });
}

const profRef = (id) => doc(db, "users", uid, "profiles", id);
async function saveProfilesOrder() {
  const now = Date.now();
  await Promise.all(profiles.map((p, i) => { p.pos = i; return setDoc(profRef(p.id), { pos: i, updatedAt: now }, { merge: true }); }));
}

function openProfileEditor(p) {
  const isNew = !p;
  const draft = isNew ? { name: "", color: profiles.length % ACCENTS.length, kid: false, pin: "", avatar: "" } : Object.assign({}, p);
  const cats = Object.keys(AVATARS);
  let cat = cats[0];
  const keep = () => { draft.name = $("edName").value; if ($("edPin")) draft._pin = $("edPin").value; };
  const render = () => {
    const idx = isNew ? -1 : profiles.findIndex((x) => x.id === p.id);
    openModal(`<div class="mtitle">${isNew ? "Nouveau profil" : "Modifier le profil"}</div>
      <div class="edtop">${faceHtml(draft, "av big")}
        <div class="edfields">
          <label class="lead">Nom</label><input id="edName" maxlength="20" value="${esc(draft.name).replace(/"/g, "&quot;")}" placeholder="Prénom ou pseudo">
          <label class="lead">Couleur</label><div class="swatches" id="edColors"></div>
        </div></div>
      <label class="lead">Avatar</label>
      <div class="avcats" id="edCats"></div>
      <div class="avgrid" id="edGrid"></div>
      <label class="chk"><input type="checkbox" id="edKid" ${draft.kid ? "checked" : ""}> Profil Enfant (masque les contenus adultes)</label>
      <label class="lead">Code à 4 chiffres</label>
      <div class="mrow left">${draft.pin
        ? '<span class="muted">🔒 Ce profil est protégé.</span><button class="sec" id="edPinOff">Retirer le code</button>'
        : `<input id="edPin" class="pin small" type="password" inputmode="numeric" maxlength="4" placeholder="Facultatif" value="${esc(draft._pin || "")}">`}</div>
      ${isNew ? "" : `<div class="mrow left"><button class="sec" id="edLeft" ${idx <= 0 ? "disabled" : ""}>◀ Déplacer</button><button class="sec" id="edRight" ${idx >= profiles.length - 1 ? "disabled" : ""}>Déplacer ▶</button></div>`}
      <div class="msg err" id="edMsg"></div>
      <div class="mrow">${isNew || profiles.length <= 1 ? "" : '<button class="ghost danger" id="edDel">Supprimer</button>'}<div class="sp"></div><button class="sec" id="edCancel">Annuler</button><button id="edSave">Enregistrer</button></div>`);
    const sw = $("edColors");
    ACCENTS.forEach((c, i) => { const d = document.createElement("div"); d.className = "swatch" + ((+draft.color || 0) === i ? " on" : ""); d.style.background = c; d.onclick = () => { keep(); draft.color = i; render(); }; sw.appendChild(d); });
    const cb = $("edCats");
    const none = document.createElement("button"); none.className = "sec chipbtn" + (!draft.avatar ? " on" : ""); none.textContent = "Initiale"; none.onclick = () => { keep(); draft.avatar = ""; render(); }; cb.appendChild(none);
    for (const c of cats) { const b = document.createElement("button"); b.className = "sec chipbtn" + (c === cat ? " on" : ""); b.textContent = c; b.onclick = () => { keep(); cat = c; render(); }; cb.appendChild(b); }
    const g = $("edGrid");
    for (const a of AVATARS[cat]) { const im = document.createElement("img"); im.src = "avatars/" + a; im.className = draft.avatar === a ? "on" : ""; im.loading = "lazy"; im.onclick = () => { keep(); draft.avatar = a; render(); }; g.appendChild(im); }
    $("edKid").onchange = () => { draft.kid = $("edKid").checked; };
    if ($("edPinOff")) $("edPinOff").onclick = () => { keep(); draft.pin = ""; render(); };
    if ($("edPin")) $("edPin").oninput = () => { $("edPin").value = $("edPin").value.replace(/\D/g, ""); };
    const move = async (d) => {
      const i = profiles.findIndex((x) => x.id === p.id), j = i + d;
      if (j < 0 || j >= profiles.length) return;
      [profiles[i], profiles[j]] = [profiles[j], profiles[i]];
      try { await saveProfilesOrder(); } catch (e) { return toast("Impossible d'enregistrer l'ordre"); }
      render(); renderWho();
    };
    if ($("edLeft")) $("edLeft").onclick = () => move(-1);
    if ($("edRight")) $("edRight").onclick = () => move(1);
    $("edCancel").onclick = closeModal;
    if ($("edDel")) $("edDel").onclick = async () => {
      if (!confirm(`Supprimer le profil « ${p.name} » sur tous tes appareils ? Ses favoris et reprises seront effacés.`)) return;
      try { await deleteDoc(profRef(p.id)); } catch (e) { return toast("Suppression impossible"); }
      profiles = profiles.filter((x) => x.id !== p.id);
      await saveProfilesOrder().catch(() => {});
      if (profile?.id === p.id) profile = null;
      closeModal(); renderWho();
    };
    $("edSave").onclick = async () => {
      const name = $("edName").value.trim();
      if (!name) { $("edMsg").textContent = "Donne un nom au profil."; return; }
      let pin = draft.pin || "";
      if ($("edPin")) { const v = $("edPin").value; if (v && v.length !== 4) { $("edMsg").textContent = "Le code doit faire 4 chiffres."; return; } if (v) pin = v; }
      const fields = { name, color: +draft.color || 0, kid: !!$("edKid").checked, pin, avatar: draft.avatar || "", updatedAt: Date.now() };
      $("edSave").disabled = true;
      try {
        if (isNew) {
          const id = "p" + Date.now().toString(36);
          const np = Object.assign({ id, pos: profiles.length, prefs: "{}", watch: "{}" }, fields);
          await setDoc(profRef(id), np);
          profiles.push(np);
        } else {
          await setDoc(profRef(p.id), fields, { merge: true });
          Object.assign(p, fields);
          if (profile?.id === p.id) setProfile(p);
        }
      } catch (e) { $("edSave").disabled = false; $("edMsg").textContent = "Enregistrement impossible. Vérifie ta connexion."; return; }
      closeModal(); renderWho(); toast("Profil enregistré — il arrive sur tes autres appareils");
    };
  };
  render();
}

// ---------- Accueil ----------
document.querySelectorAll(".tile[data-kind]").forEach((t) => t.onclick = () => openBrowse(t.dataset.kind));
$("tileSettings").onclick = () => openSettings();
$("profChip").onclick = () => renderWho();
$("backHome").onclick = () => show("home");
$("setBack").onclick = () => show("home");
$("tileSettings");

// ---------- Réglages ----------
function openSettings() {
  fillSubPickers();
  const sw = $("swatches"); sw.innerHTML = "";
  const curAccent = localStorage.getItem("accent:" + (profile?.id || "p1"));
  ACCENTS.forEach((c, i) => {
    const d = document.createElement("div");
    d.className = "swatch" + ((curAccent ? curAccent === c : (+(profile?.color) || 0) === i) ? " on" : "");
    d.style.background = c;
    d.onclick = () => { document.documentElement.style.setProperty("--accent", c); localStorage.setItem("accent:" + (profile?.id || "p1"), c); sw.querySelectorAll(".swatch").forEach((x) => x.classList.remove("on")); d.classList.add("on"); };
    sw.appendChild(d);
  });
  $("setBg").value = localStorage.getItem("bg") || "binaire";
  $("setBg").onchange = () => { localStorage.setItem("bg", $("setBg").value); applyBackground(); };
  // Lecteur mpv (affiché seulement s'il est disponible)
  $("mpvRow").style.display = mpvOk ? "" : "none";
  $("mpvChk").style.display = mpvOk ? "" : "none";
  $("cfgMpv").checked = localStorage.getItem("mpv") !== "0";
  $("cfgMpv").onchange = () => { localStorage.setItem("mpv", $("cfgMpv").checked ? "1" : "0"); syncPlayerRows(); };
  // Lecteur intégré (comme sur mobile) ou fenêtre mpv séparée, plein écran à l'ouverture.
  $("cfgPMode").checked = playerMode() === "integrated";
  $("cfgPMode").onchange = () => { localStorage.setItem("player_mode", $("cfgPMode").checked ? "integrated" : "classic"); syncPlayerRows(); };
  $("cfgPFs").checked = playerFs();
  $("cfgPFs").onchange = () => localStorage.setItem("player_fs", $("cfgPFs").checked ? "1" : "0");
  $("cfgPNext").checked = localStorage.getItem("pl_autonext") !== "0";
  $("cfgPNext").onchange = () => localStorage.setItem("pl_autonext", $("cfgPNext").checked ? "1" : "0");
  syncPlayerRows();
  const cfg = getCfg();
  $("cfgClean").checked = cfg.clean; $("cfgMerge").checked = cfg.merge; $("cfgAdult").checked = cfg.adult;
  document.querySelectorAll(".cfgQ").forEach((c) => { c.checked = cfg.q[c.dataset.q] !== false; });
  const saveCfg = () => {
    const q = {}; document.querySelectorAll(".cfgQ").forEach((c) => { q[c.dataset.q] = c.checked; });
    setCfg({ clean: $("cfgClean").checked, merge: $("cfgMerge").checked, adult: $("cfgAdult").checked, q });
  };
  document.querySelectorAll(".cfgQ").forEach((c) => { c.onchange = saveCfg; });
  $("cfgClean").onchange = saveCfg; $("cfgMerge").onchange = saveCfg; $("cfgAdult").onchange = saveCfg;
  updateCountriesInfo();
  $("setCountries").onclick = openCountries;
  $("setInfo").textContent = sub ? `${subTypeLabel(sub)} · profil ${profile?.name || ""}. ` + (uid ? "Favoris, Ma liste et reprises synchronisés avec ton compte (TV, téléphone, PC)." : "Favoris et reprises enregistrés sur ce PC.") : "Aucun abonnement.";
  show("settings");
}
$("setFavs").onclick = () => { curKind = "fav"; openBrowse("fav"); };

// ---------- Pays et langues (comme « Quelles chaînes veux-tu voir ? » sur Android) ----------
function updateCountriesInfo() {
  const k = keptCountries();
  $("countriesInfo").textContent = k.size ? [...k].map(countryName).sort((a, b) => a.localeCompare(b)).slice(0, 4).join(", ") + (k.size > 4 ? ` et ${k.size - 4} autre(s)` : "") : "Tous les pays";
}
async function openCountries() {
  if (!prov) return toast("Aucun abonnement");
  openModal('<div class="mtitle">Quelles chaînes veux-tu voir ?</div><div class="spin">Lecture de tes catégories…</div>');
  // Catégories des 3 sections, regroupées par pays (nombre de catégories par pays).
  const counts = new Map();
  for (const kind of [KIND.LIVE, KIND.MOVIE, KIND.SERIES]) {
    let cats = [];
    try { cats = await prov.categories(kind); } catch (e) {}
    for (const c of cats) { const code = detectCountry(c.name); counts.set(code, (counts.get(code) || 0) + 1); }
  }
  if ($("modal").classList.contains("hidden")) return; // fermé entre-temps
  const kept = keptCountries();
  const codes = [...counts.keys()].sort((a, b) => (a === UNKNOWN) - (b === UNKNOWN) || (counts.get(b) - counts.get(a)) || countryName(a).localeCompare(countryName(b)));
  openModal(`<div class="mtitle">Quelles chaînes veux-tu voir ?</div>
    <div class="lead">Coche les pays et langues à garder dans TV, Films et Séries. Rien de coché : tout est affiché.</div>
    <div class="cgrid">${codes.map((c) => `<label class="chk"><input type="checkbox" class="cty" value="${esc(c)}"${kept.has(c) ? " checked" : ""}><span>${esc(countryName(c))}</span><small>${counts.get(c)}</small></label>`).join("")}</div>
    <div class="mrow"><button class="sec" id="ctyAll">Tout garder</button><button class="sec" id="ctyCancel">Annuler</button><button id="ctyOk">Enregistrer</button></div>`);
  $("ctyAll").onclick = () => document.querySelectorAll(".cty").forEach((x) => { x.checked = false; });
  $("ctyCancel").onclick = closeModal;
  $("ctyOk").onclick = () => {
    const set = new Set([...document.querySelectorAll(".cty")].filter((x) => x.checked).map((x) => x.value));
    // Tout coché revient à tout garder (les nouvelles catégories du fournisseur restent visibles).
    setKeptCountries(set.size === codes.length ? new Set() : set);
    for (const k in allCache) delete allCache[k];
    closeModal(); updateCountriesInfo(); toast("Pays enregistrés");
  };
}
// Catégories autorisées d'une section (pour filtrer la recherche globale).
const okCatCache = {};
async function allowedCatIds(kind) {
  const kept = keptCountries();
  if (!kept.size) return null;
  const key = (sub?.id || "") + ":" + kind + ":" + [...kept].sort().join(",");
  if (!okCatCache[key]) {
    let cats = []; try { cats = await prov.categories(kind); } catch (e) {}
    okCatCache[key] = new Set(cats.filter((c) => countryAllowed(c.name, kept)).map((c) => String(c.id)));
  }
  return okCatCache[key];
}

// ---------- Navigation ----------
const TITLES = { live: "TV", movie: "FILMS", series: "SÉRIES", fav: "FAVORIS" };
async function openBrowse(kind) {
  if (!prov) return toast("Aucun abonnement");
  curKind = kind;
  $("browseTitle").textContent = TITLES[kind] || "";
  $("search").value = "";
  $("cats").innerHTML = ""; $("content").innerHTML = '<div class="spin">Chargement…</div>';
  show("browse");
  if (kind === "fav") return renderFavorites();
  try {
    let cats = await prov.categories(kind);
    if (getCfg().adult || profile?.kid) cats = cats.filter((c) => !isAdultName(c.name));
    if (kind === KIND.LIVE) { const cq = getCfg(); cats = cats.filter((c) => qualityAllowed(c.name, cq)); }
    const kept = keptCountries();
    if (kept.size) cats = cats.filter((c) => countryAllowed(c.name, kept));
    const head = [{ id: "__fav", name: "★ Favoris" }];
    if (kind === KIND.MOVIE || kind === KIND.SERIES) head.unshift({ id: "__resume", name: "▶ En cours" });
    const rows = [...head, ...cats];
    $("cats").innerHTML = "";
    const firstCatIndex = head.length; // 1re vraie catégorie
    rows.forEach((c, i) => {
      const r = document.createElement("div"); r.className = "row"; r.textContent = c.name;
      r.onclick = () => {
        $("cats").querySelectorAll(".row.active").forEach((x) => x.classList.remove("active")); r.classList.add("active");
        if (c.id === "__resume") renderResume(kind); else if (c.id === "__fav") renderFavorites(kind); else loadCategory(kind, c.id);
      };
      $("cats").appendChild(r);
      if (i === firstCatIndex) { r.classList.add("active"); loadCategory(kind, c.id); }
    });
    if (rows.length === head.length) { $("cats").firstChild.classList.add("active"); if (kind === KIND.LIVE) renderFavorites(kind); else renderResume(kind); }
  } catch (err) {
    $("content").innerHTML = `<div class="empty">Impossible de charger : ${esc(err.message)}</div>`;
  }
}

async function loadCategory(kind, catId) {
  specialView = null;
  curCatId = catId;
  $("content").innerHTML = '<div class="spin">Chargement…</div>';
  try {
    curItems = applyCleanup(kind, await prov.streams(kind, catId));
    renderItems(kind, curItems);
  } catch (err) { $("content").innerHTML = `<div class="empty">Erreur : ${esc(err.message)}</div>`; }
}

// Tout le contenu de la section (mis en cache) pour chercher dans toutes les catégories.
const rawCache = {}; // "subId:kind" -> liste brute du fournisseur (favoris venant d'autres appareils)
async function rawAll(kind) {
  // Films / séries : pas de filtre qualité ni de fusion, la liste « propre » suffit (et on évite de garder
  // deux copies de catalogues énormes en mémoire, ce qui pouvait faire planter l'interface).
  if (kind !== KIND.LIVE) return ensureAll(kind);
  const k = (sub?.id || "") + ":" + kind;
  if (!rawCache[k]) rawCache[k] = await prov.allStreams(kind);
  return rawCache[k];
}
async function ensureAll(kind) {
  const k = (sub?.id || "") + ":" + kind;
  if (allCache[k]) return allCache[k];
  const items = applyCleanup(kind, kind === KIND.LIVE ? await rawAll(kind) : await prov.allStreams(kind));
  allCache[k] = items;
  return items;
}

// Recherche globale, en direct (prédictions au fur et à mesure)
let searchTimer = null, searchSeq = 0;
$("search").oninput = () => {
  const q = $("search").value.trim().toLowerCase();
  clearTimeout(searchTimer);
  if (!q) { // champ vidé → on revient à la catégorie sélectionnée
    if (curKind === "fav") renderFavorites(); else if (curCatId != null) loadCategory(curKind, curCatId);
    return;
  }
  if (curKind === "fav") { renderItems(KIND.LIVE, curItems.filter((i) => (i.name || "").toLowerCase().includes(q))); return; }
  const seq = ++searchSeq;
  searchTimer = setTimeout(async () => {
    $("content").innerHTML = '<div class="spin">Recherche…</div>';
    let all;
    try { all = await ensureAll(curKind); } catch (e) { all = curItems; }
    if (seq !== searchSeq) return; // une frappe plus récente a pris le relais
    const okCats = await allowedCatIds(curKind).catch(() => null);
    if (seq !== searchSeq) return;
    const res = all.filter((i) => (i.name || "").toLowerCase().includes(q) && !(profile?.kid && isAdultName(i.name)) && (!okCats || !i.catId || okCats.has(String(i.catId))))
      .sort((a, b) => (a.name || "").toLowerCase().startsWith(q) === (b.name || "").toLowerCase().startsWith(q) ? 0 : ((a.name || "").toLowerCase().startsWith(q) ? -1 : 1));
    if (!res.length) { $("content").className = "content"; $("content").innerHTML = `<div class="empty">Rien trouvé pour « ${esc($("search").value.trim())} ».</div>`; return; }
    renderItems(curKind, sortItems(curKind, res).slice(0, 300));
    if (res.length > 300) { const n = document.createElement("div"); n.className = "empty"; n.textContent = `${res.length} résultats — affine ta recherche pour en voir plus.`; $("content").appendChild(n); }
  }, 180);
};

// Observateur d'« infinite scroll » : on affiche par lots pour ne jamais geler l'interface
// même sur une catégorie de plusieurs milliers d'éléments (ex. 16 000 films).
let renderObs = null;
const PAGE_SIZE = 120;

function makeLiveRow(it) {
  const r = document.createElement("div"); r.className = "row";
  r.innerHTML = `<img loading="lazy" src="${esc(it.icon || "")}" onerror="this.style.visibility='hidden'"><div class="nm">${esc(it.name)}</div><div class="star ${isFav(it) ? "on" : ""}">★</div>`;
  r.querySelector(".nm").onclick = () => playLive(it);
  r.querySelector("img").onclick = () => playLive(it);
  r.querySelector(".star").onclick = (e) => { e.stopPropagation(); toggleFav(it); r.querySelector(".star").classList.toggle("on"); };
  return r;
}

function makePoster(kind, it) {
  const c = document.createElement("div"); c.className = "poster";
  const bg = it.icon ? `style="background-image:url('${esc(it.icon)}')"` : "";
  c.innerHTML = `<div class="ph" ${bg}>${it.icon ? "" : esc(it.name)}</div><div class="star ${isFav(it) ? "on" : ""}">★</div><div class="cap">${esc(it.name)}</div>`;
  const open = () => { const k = it.kind || kind; if (k === KIND.LIVE) playLive(it); else if (k === KIND.SERIES) openSeries(it); else playMovie(it); };
  c.querySelector(".ph").onclick = open;
  c.querySelector(".cap").onclick = open;
  c.querySelector(".star").onclick = (e) => { e.stopPropagation(); toggleFav(it); c.querySelector(".star").classList.toggle("on"); };
  return c;
}

// ---------- Tri des affiches (Films / Séries), comme la mosaïque de l'appli TV ----------
const YEAR_RE = /(?<!\d)(19[3-9]\d|20[0-4]\d)(?!\d)/g;
const yearOf = (n) => { const m = String(n || "").match(YEAR_RE); return m ? +m[m.length - 1] : 0; };
const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
function sortItems(kind, items) {
  if (kind !== KIND.MOVIE && kind !== KIND.SERIES) return items;
  const mode = localStorage.getItem("sort") || "default";
  const a = items.slice();
  switch (mode) {
    case "added": return a.sort((x, y) => (y.added || 0) - (x.added || 0));
    case "az": return a.sort((x, y) => collator.compare(x.name || "", y.name || ""));
    case "za": return a.sort((x, y) => collator.compare(y.name || "", x.name || ""));
    case "year": return a.sort((x, y) => yearOf(y.name) - yearOf(x.name));
    case "rating": return a.sort((x, y) => (parseFloat(y.rating) || -1) - (parseFloat(x.rating) || -1));
    default: return items;
  }
}
$("sortSel").value = localStorage.getItem("sort") || "default";
$("sortSel").onchange = () => {
  localStorage.setItem("sort", $("sortSel").value);
  if (lastRender) renderItems(lastRender.kind, lastRender.items);
};
let lastRender = null;

function renderItems(kind, items) {
  lastRender = { kind, items };
  $("sortSel").classList.toggle("hidden", kind !== KIND.MOVIE && kind !== KIND.SERIES);
  items = sortItems(kind, items);
  const box = $("content");
  if (renderObs) { renderObs.disconnect(); renderObs = null; }
  if (!items.length) { box.className = "content"; box.innerHTML = '<div class="empty">Rien à afficher ici.</div>'; return; }

  let container;
  if (kind === KIND.LIVE) {
    box.className = "content list"; box.innerHTML = ""; container = box;
  } else {
    box.className = "content"; box.innerHTML = "";
    container = document.createElement("div"); container.className = "grid"; box.appendChild(container);
  }

  let shown = 0;
  const appendBatch = () => {
    const end = Math.min(shown + PAGE_SIZE, items.length);
    const frag = document.createDocumentFragment();
    for (; shown < end; shown++) {
      const it = items[shown];
      frag.appendChild(kind === KIND.LIVE ? makeLiveRow(it) : makePoster(kind, it));
    }
    container.appendChild(frag);
  };
  appendBatch();

  // S'il reste des éléments, on charge le lot suivant quand on approche du bas.
  if (shown < items.length) {
    const sentinel = document.createElement("div"); sentinel.className = "sentinel";
    box.appendChild(sentinel);
    renderObs = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      appendBatch();
      if (shown >= items.length) { renderObs.disconnect(); renderObs = null; sentinel.remove(); }
      else box.appendChild(sentinel); // garde la sentinelle en dernier
    }, { root: box, rootMargin: "800px" });
    renderObs.observe(sentinel);
  }
}

// ---------- Données du profil : même format que la TV, synchronisées avec le compte ----------
// prefs.fav = chaînes favorites (ids) · watch.mylist = "MOVIE:id"/"SERIES:id" · watch.resumes = reprises · watch.watched = épisodes vus
let pdata = { prefs: {}, watch: {} };
const parseDump = (x) => { try { const o = JSON.parse(x || "{}"); return (o && typeof o === "object" && !Array.isArray(o)) ? o : {}; } catch (e) { return {}; } };
const sortDump = (o) => { const r = {}; for (const k of Object.keys(o).sort()) r[k] = o[k]; return JSON.stringify(r); };
const dSet = (o, k) => new Set((o[k] && o[k].t === "set" && Array.isArray(o[k].v)) ? o[k].v.map(String) : []);
const dPutSet = (o, k, set) => { o[k] = { t: "set", v: [...set].map(String).sort() }; };
const dStr = (o, k) => (o[k] && o[k].t === "s") ? o[k].v : null;
const dPutStr = (o, k, v) => { o[k] = { t: "s", v }; };
const localDataKey = () => "pdata:" + (profile?.id || "p1");

let dataLoadedAt = 0;
async function loadProfileData(keepOnError = false) {
  dataLoadedAt = Date.now();
  if (!keepOnError) pdata = { prefs: {}, watch: {} };
  if (uid && profile) {
    try {
      const snap = await getDoc(doc(db, "users", uid, "profiles", profile.id));
      pdata = snap.exists() ? { prefs: parseDump(snap.data().prefs), watch: parseDump(snap.data().watch) } : { prefs: {}, watch: {} };
    } catch (e) {}
  } else {
    try { pdata = JSON.parse(localStorage.getItem(localDataKey()) || "null") || pdata; } catch (e) {}
  }
  migrateLocalOnce();
}

// Applique la modification tout de suite, puis dans le compte sur la version la plus récente
// (relue juste avant) : on ne réécrase pas ce que la TV vient d'enregistrer.
let mutQueue = Promise.resolve();
function mutateData(op) {
  op(pdata.prefs, pdata.watch);
  if (!uid || !profile) { try { localStorage.setItem(localDataKey(), JSON.stringify(pdata)); } catch (e) {} return Promise.resolve(); }
  const pid = profile.id, prof = profile;
  // Une écriture après l'autre : deux modifications rapprochées ne s'écrasent pas.
  mutQueue = mutQueue.then(() => writeData(op, pid, prof)).catch(() => {});
  return mutQueue;
}
async function writeData(op, pid, prof) {
  try {
    const ref = doc(db, "users", uid, "profiles", pid);
    const snap = await getDoc(ref);
    const d = snap.exists() ? snap.data() : {};
    const prefs = parseDump(d.prefs), watch = parseDump(d.watch);
    op(prefs, watch);
    if (profile && profile.id === pid) pdata = { prefs, watch }; // profil toujours affiché
    const out = { prefs: sortDump(prefs), watch: sortDump(watch), updatedAt: Date.now() };
    if (!snap.exists()) Object.assign(out, { name: prof.name || "Moi", color: +prof.color || 0, kid: !!prof.kid, pin: "", avatar: prof.avatar || "", pos: 0 });
    await setDoc(ref, out, { merge: true });
  } catch (e) { toast("Synchro impossible pour l'instant"); }
}

// Nom/affiche gardés sur ce PC pour afficher vite les favoris.
function rememberMeta(it) { try { localStorage.setItem(`meta:${it.kind}:${it.id}`, JSON.stringify({ id: String(it.id), name: it.name, icon: it.icon || null, ext: it.ext || null })); } catch (e) {} }
function metaOf(kind, id) { try { return JSON.parse(localStorage.getItem(`meta:${kind}:${id}`) || "null"); } catch (e) { return null; } }

// Anciens favoris du PC (avant la synchro) : versés une fois dans le compte.
function migrateLocalOnce() {
  const pid = profile?.id || "p1", flag = "migrated:" + pid;
  if (localStorage.getItem(flag)) return;
  localStorage.setItem(flag, "1");
  let favs = []; try { favs = JSON.parse(localStorage.getItem("favs:" + pid) || "[]"); } catch (e) {}
  if (!favs.length) return;
  favs.forEach((f) => rememberMeta(f));
  mutateData((prefs, watch) => {
    const fav = dSet(prefs, "fav"), ml = dSet(watch, "mylist");
    for (const f of favs) { if (f.kind === KIND.LIVE) fav.add(String(f.id)); else ml.add((f.kind === KIND.MOVIE ? "MOVIE:" : "SERIES:") + f.id); }
    dPutSet(prefs, "fav", fav); dPutSet(watch, "mylist", ml);
  });
}

// ---------- Favoris / Ma liste ----------
function favTarget(it) {
  return it.kind === KIND.LIVE ? ["prefs", "fav", String(it.id)] : ["watch", "mylist", (it.kind === KIND.MOVIE ? "MOVIE:" : "SERIES:") + it.id];
}
function isFav(it) { const [w, k, v] = favTarget(it); return dSet(pdata[w], k).has(v); }
function toggleFav(it) {
  const [w, k, v] = favTarget(it);
  const add = !dSet(pdata[w], k).has(v);
  rememberMeta(it);
  mutateData((prefs, watch) => { const o = w === "prefs" ? prefs : watch; const st = dSet(o, k); if (add) st.add(v); else st.delete(v); dPutSet(o, k, st); });
  toast(add ? "Ajouté aux favoris" : "Retiré des favoris");
  return add;
}
let specialView = null; // vue « Favoris » ou « En cours » affichée (rafraîchie au retour sur la fenêtre)
async function renderFavorites(kind) {
  specialView = () => renderFavorites(kind);
  const want = (!kind || kind === "fav") ? [KIND.LIVE, KIND.MOVIE, KIND.SERIES] : [kind];
  const box = $("content");
  const ids = { [KIND.LIVE]: [...dSet(pdata.prefs, "fav")], [KIND.MOVIE]: [], [KIND.SERIES]: [] };
  for (const x of dSet(pdata.watch, "mylist")) {
    const i = x.indexOf(":"); const t = x.slice(0, i), id = x.slice(i + 1);
    if (t === "MOVIE") ids[KIND.MOVIE].push(id); else if (t === "SERIES") ids[KIND.SERIES].push(id);
  }
  const items = [];
  for (const k of want) {
    if (!ids[k].length) continue;
    let byId = null;
    if (prov && ids[k].some((id) => !metaOf(k, id))) {
      box.className = "content"; box.innerHTML = '<div class="spin">Chargement des favoris…</div>';
      // Liste complète, SANS filtre qualité ni fusion des doublons : un favori ajouté sur la TV peut être
      // une autre version (FHD, HD…) de la chaîne que ce PC affiche, il doit quand même apparaître.
      try { byId = new Map((await rawAll(k)).map((i) => [String(i.id), i])); } catch (e) {}
    }
    const cfg = getCfg(), seenNames = new Set();
    for (const id of ids[k]) {
      const m = (byId && byId.get(String(id))) || metaOf(k, id);
      if (!m) continue;
      const it = Object.assign({}, m, { kind: k, id: String(id) });
      if (cfg.clean) it.name = cleanName(it.name || "");
      const key = (it.name || "").toLowerCase();
      if (k === KIND.LIVE && cfg.merge && seenNames.has(key)) continue; // même chaîne en plusieurs qualités
      seenNames.add(key);
      if (byId) rememberMeta(it);
      items.push(it);
    }
  }
  curItems = items;
  if (!items.length) { box.className = "content"; box.innerHTML = '<div class="empty">Aucun favori ici. Touche l\'étoile ★ sur une chaîne, un film ou une série.</div>'; return; }
  renderItems(items.every((x) => x.kind === KIND.LIVE) ? KIND.LIVE : KIND.MOVIE, items);
}

// ---------- Reprises « En cours » (format TV, partagées entre appareils) ----------
function resumes() { try { const a = JSON.parse(dStr(pdata.watch, "resumes") || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
const isFinished = (r) => r.dur > 0 && r.pos >= r.dur * 0.95;
function startOf(key) { const r = resumes().find((x) => x.key === key); return (r && !isFinished(r) && r.pos > 5000) ? r.pos / 1000 : 0; }
function saveResumeEntry(e) {
  mutateData((prefs, watch) => {
    let list; try { list = JSON.parse(dStr(watch, "resumes") || "[]"); } catch (x) { list = []; }
    if (!Array.isArray(list)) list = [];
    list = list.filter((r) => r.key !== e.key);
    if (e.kind === "episode") list = list.filter((r) => !(r.kind === "episode" && r.contentId === e.contentId));
    list.unshift(Object.assign({}, e, { updated: Date.now() }));
    dPutStr(watch, "resumes", JSON.stringify(list.slice(0, 60)));
    if (e.kind === "episode" && e.episodeId && isFinished(e)) { const w = dSet(watch, "watched"); w.add(String(e.episodeId)); dPutSet(watch, "watched", w); }
  });
}
function removeResumeEntry(key) {
  mutateData((prefs, watch) => {
    let list; try { list = JSON.parse(dStr(watch, "resumes") || "[]"); } catch (x) { list = []; }
    dPutStr(watch, "resumes", JSON.stringify((Array.isArray(list) ? list : []).filter((r) => r.key !== key)));
  });
}
function renderResume(kind) {
  specialView = () => renderResume(kind);
  lastRender = null;
  const want = kind === KIND.MOVIE ? "movie" : "episode";
  const all = resumes().filter((r) => r.kind === want && !isFinished(r));
  curItems = all;
  const box = $("content");
  if (renderObs) { renderObs.disconnect(); renderObs = null; }
  if (!all.length) { box.className = "content"; box.innerHTML = `<div class="empty">Rien en cours. Lance ${want === "movie" ? "un film" : "un épisode"} : il apparaîtra ici, sur tous tes appareils.</div>`; return; }
  box.className = "content"; const g = document.createElement("div"); g.className = "grid"; box.innerHTML = ""; box.appendChild(g);
  for (const r of all) {
    const c = document.createElement("div"); c.className = "poster";
    const bg = r.image ? `style="background-image:url('${esc(r.image)}')"` : "";
    const cap = r.kind === "episode" ? `${r.title} · S${r.season ?? "?"} É${r.episode ?? "?"}` : r.title;
    const pct = r.dur > 0 ? Math.min(100, Math.round((r.pos / r.dur) * 100)) : 0;
    c.innerHTML = `<div class="ph" ${bg}>${r.image ? "" : esc(r.title)}</div><div class="prog"><i style="width:${pct}%"></i></div><div class="rm" title="Retirer de la reprise">✕</div><div class="cap">${esc(cap)}</div>`;
    c.querySelector(".ph").onclick = () => resumePlay(r);
    c.querySelector(".cap").onclick = () => resumePlay(r);
    c.querySelector(".rm").onclick = (e) => {
      e.stopPropagation();
      if (!confirm(`Enlever « ${cap} » de ta liste en cours ?`)) return;
      removeResumeEntry(r.key); renderResume(kind);
    };
    g.appendChild(c);
  }
}
function resumePlay(r) {
  if (r.kind === "movie") playMovie({ kind: KIND.MOVIE, id: r.contentId, name: r.title, icon: r.image, ext: r.ext });
  else playEpisode({ kind: KIND.SERIES, id: r.episodeId, name: `S${r.season ?? "?"} É${r.episode ?? "?"}`, ext: r.ext, number: r.episode },
    r.title, { seriesId: r.contentId, image: r.image, season: r.season });
}

function syncPlayerRows() {
  const on = mpvOk && $("cfgMpv").checked;
  $("pModeChk").style.display = on ? "" : "none";
  $("pFsChk").style.display = on && $("cfgPMode").checked ? "" : "none";
  $("pNextChk").style.display = on && $("cfgPMode").checked ? "" : "none";
}

// ---------- Lecteur ----------
function openPlayer(title) { claimPlayback(); $("playTitle").textContent = title; $("playHint").classList.add("hidden"); $("player").classList.remove("hidden"); applyAspect(); }
$("playClose").onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); saveResume(); stopPlayback(); releasePlayback(); $("player").classList.add("hidden"); };
function stopPlayback() { try { if (player) { player.destroy(); player = null; } } catch (e) {} const v = $("video"); try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) {} resumeCtx = null; }

// list/index : chaînes de la catégorie affichée (zapping ↑ ↓, CH+/CH−, ⏮ ⏭ dans le lecteur).
async function playLive(it, list, index) {
  let items = Array.isArray(list) ? list : curItems.filter((x) => (x.kind || curKind) === KIND.LIVE);
  let idx = index != null ? index : items.findIndex((x) => String(x.id) === String(it.id));
  if (idx < 0) { items = [it]; idx = 0; }
  try {
    const r = await prov.resolve(KIND.LIVE, it);
    const url = r.ts || r.hls;
    const alts = r.ts && r.hls && r.hls !== r.ts ? [r.hls] : [];
    if (useMpv() && await tryMpv(Object.assign({ url, alts, live: true,
      meta: { key: "live:" + it.id, kind: "live", title: it.name, index: idx, count: items.length, accent: accentHex() } }, stalkerExtras()), null)) {
      playQ = { kind: "live", items, index: idx };
      loadEpg(it);
      return;
    }
    if (playerFail("Chaîne impossible à ouvrir")) return;
    openPlayer(it.name); setPlayerMode(true); playMpegtsOrHls(r.ts, r.hls);
  } catch (err) { if (playerFail(err.message)) return; openPlayer(it.name); hint("Lecture impossible : " + err.message); }
}
async function playMovie(it) {
  const key = "movie:" + it.id;
  const start = startOf(key);
  rememberMeta(Object.assign({ kind: KIND.MOVIE }, it));
  const meta = { key, kind: "movie", title: it.name, image: it.icon || null, contentId: String(it.id), episodeId: null, season: null, episode: null, ext: it.ext || null };
  try {
    const r = await prov.resolve(KIND.MOVIE, it);
    const ctx = Object.assign({ url: r.url }, meta);
    if (useMpv() && await tryMpv(Object.assign({ url: r.url, start,
      meta: { key, kind: "movie", title: it.name, accent: accentHex() } }, stalkerExtras()), ctx)) {
      playQ = null;
      if (start && playerMode() === "classic") toast("Reprise où tu t'étais arrêté");
      return;
    }
    if (playerFail("Film impossible à ouvrir")) return;
    openPlayer(it.name); playVod(r.url, ctx, start);
  } catch (err) { if (playerFail(err.message)) return; openPlayer(it.name); hint("Lecture impossible : " + err.message); }
}
// extra.queue/index : épisodes de la saison (épisode précédent / suivant, enchaînement automatique).
async function playEpisode(ep, seriesName, extra = {}) {
  const key = "ep:" + ep.id;
  const start = startOf(key);
  const season = extra.season ?? ep.season ?? null;
  const meta = { key, kind: "episode", title: seriesName || "", image: extra.image || seriesCtx?.icon || ep.image || null,
    contentId: String(extra.seriesId ?? seriesCtx?.id ?? ""), episodeId: String(ep.id), season: season != null ? String(season) : null,
    episode: ep.number != null ? String(ep.number) : null, ext: ep.ext || null };
  const queue = Array.isArray(extra.queue) && extra.queue.length ? extra.queue : [ep];
  let index = extra.index != null ? extra.index : queue.findIndex((x) => String(x.id) === String(ep.id));
  if (index < 0) index = 0;
  // Même titre que sur Android : « Série — S1 · É3  Titre ».
  const epTitle = (ep.name && !/^S\S*\s*É/.test(ep.name) && !/^Épisode \d+$/.test(ep.name)) ? ep.name : "";
  const title = `${seriesName || ""} — S${season ?? "?"} · É${ep.number ?? "?"}${epTitle ? "  " + epTitle : ""}`;
  try {
    const r = await prov.resolve(KIND.SERIES, ep);
    const ctx = Object.assign({ url: r.url }, meta);
    if (useMpv() && await tryMpv(Object.assign({ url: r.url, start,
      meta: { key, kind: "episode", title, index, count: queue.length, hasPrev: index > 0, hasNext: index < queue.length - 1, accent: accentHex() } }, stalkerExtras()), ctx)) {
      playQ = { kind: "episode", items: queue, index, seriesName, extra: { season, seriesId: meta.contentId, image: meta.image } };
      if (start && playerMode() === "classic") toast("Reprise où tu t'étais arrêté");
      return;
    }
    if (playerFail("Épisode impossible à ouvrir")) return;
    openPlayer(`${seriesName} · ${ep.name}`); playVod(r.url, ctx, start);
  } catch (err) { if (playerFail(err.message)) return; openPlayer(`${seriesName} · ${ep.name}`); hint("Lecture impossible : " + err.message); }
}

function hint(t) { $("playHint").textContent = t; $("playHint").classList.remove("hidden"); }

function playMpegtsOrHls(tsUrl, hlsUrl) {
  stopPlaybackKeepPlayer();
  setPlayerMode(true);
  const v = $("video");
  if (window.mpegts && mpegts.isSupported()) {
    player = mpegts.createPlayer({ type: "mpegts", isLive: true, url: tsUrl }, { enableWorker: true, liveBufferLatencyChasing: true });
    player.attachMediaElement(v); player.on(mpegts.Events.ERROR, () => playHls(hlsUrl));
    player.load(); v.play().catch(() => {});
  } else playHls(hlsUrl);
}
function playHls(url) {
  stopPlaybackKeepPlayer();
  const v = $("video");
  if (window.Hls && Hls.isSupported()) { player = new Hls({ lowLatencyMode: true }); player.loadSource(url); player.attachMedia(v); v.play().catch(() => {}); }
  else { v.src = url; v.play().catch(() => {}); }
}
function stopPlaybackKeepPlayer() { try { if (player) { player.destroy(); player = null; } } catch (e) {} }

// Reprise pour films/épisodes (lecteur intégré) : enregistrée dans le compte à la fermeture et toutes les minutes.
let resumeCtx = null, lastResumeSave = 0;
function playVod(url, ctx, saved) {
  stopPlaybackKeepPlayer();
  setPlayerMode(false);
  const v = $("video"); resumeCtx = ctx; lastResumeSave = Date.now();
  if (url.toLowerCase().includes(".m3u8") && window.Hls && Hls.isSupported()) { player = new Hls(); player.loadSource(url); player.attachMedia(v); }
  else v.src = url;
  const onMeta = () => { if (saved > 5 && saved < (v.duration || 1e9) - 10) { v.currentTime = saved; toast("Reprise où tu t'étais arrêté"); } v.removeEventListener("loadedmetadata", onMeta); };
  v.addEventListener("loadedmetadata", onMeta);
  v.play().catch(() => {});
}
function saveResume() {
  const v = $("video");
  if (resumeCtx && v.currentTime > 10 && v.duration > 0 && isFinite(v.duration)) {
    saveResumeEntry(Object.assign({}, resumeCtx, { pos: Math.round(v.currentTime * 1000), dur: Math.round(v.duration * 1000) }));
    lastResumeSave = Date.now();
  }
}
$("video").addEventListener("timeupdate", () => { if (resumeCtx && Date.now() - lastResumeSave > 60000) saveResume(); });

// ---------- Détail série ----------
let seriesCtx = null;
async function openSeries(it) {
  $("seriesTitle").textContent = it.name; $("seasons").innerHTML = ""; $("eplist").innerHTML = '<div class="spin">Chargement…</div>';
  $("seriesOverlay").classList.remove("hidden");
  try {
    const info = await prov.seriesInfo(it.id);
    seriesCtx = { name: it.name, info, id: String(it.id), icon: it.icon || info.cover || null };
    if (!info.seasons || !info.seasons.length) { $("eplist").innerHTML = '<div class="empty">Aucun épisode trouvé.</div>'; return; }
    info.seasons.forEach((s, i) => {
      const b = document.createElement("button"); b.className = "sec"; b.textContent = "Saison " + s.season; b.setAttribute("aria-sel", i === 0);
      b.onclick = () => { $("seasons").querySelectorAll("button").forEach((x) => x.setAttribute("aria-sel", false)); b.setAttribute("aria-sel", true); renderEpisodes(s); };
      $("seasons").appendChild(b);
    });
    renderEpisodes(info.seasons[0]);
  } catch (err) { $("eplist").innerHTML = `<div class="empty">Erreur : ${esc(err.message)}</div>`; }
}
function renderEpisodes(season) {
  const box = $("eplist"); box.innerHTML = "";
  if (seriesCtx) seriesCtx.curSeason = season;
  season.episodes.forEach((ep, i) => {
    const r = document.createElement("div"); r.className = "row";
    const seen = dSet(pdata.watch, "watched").has(String(ep.id));
    r.textContent = `${seen ? "✓ " : ""}Épisode ${ep.number} — ${ep.name}`;
    if (seen) r.classList.add("seen");
    r.onclick = () => playEpisode(ep, seriesCtx.name, { season: season.season, queue: season.episodes, index: i });
    box.appendChild(r);
  });
}
$("seriesClose").onclick = () => $("seriesOverlay").classList.add("hidden");

// ---------- Barre de lecture (toujours visible) ----------
let seeking = false;
function fmt(t) { if (!isFinite(t) || t < 0) return "0:00"; const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60); return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0"); }
function setPlayerMode(live) {
  $("pLive").classList.toggle("hidden", !live);
  $("pSeek").classList.toggle("hidden", live);
  $("pCur").classList.toggle("hidden", live);
  $("pDur").classList.toggle("hidden", live);
  $("pBack").classList.toggle("hidden", live);
  $("pFwd").classList.toggle("hidden", live);
}
const SVG_PLAY = '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z"/></svg>';
const SVG_PAUSE = '<svg viewBox="0 0 24 24"><rect x="7" y="5" width="3.3" height="14" rx="1"/><rect x="13.7" y="5" width="3.3" height="14" rx="1"/></svg>';
const SVG_SND = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9.2a4 4 0 0 1 0 5.6" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
const SVG_MUTE = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9l5 6M21 9l-5 6" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
(function initPlayerBar() {
  const v = $("video");
  $("pPlay").onclick = () => { v.paused ? v.play() : v.pause(); };
  v.addEventListener("play", () => { $("pPlay").innerHTML = SVG_PAUSE; });
  v.addEventListener("pause", () => { $("pPlay").innerHTML = SVG_PLAY; });
  $("pBack").onclick = () => { v.currentTime = Math.max(0, v.currentTime - 10); };
  $("pFwd").onclick = () => { v.currentTime = Math.min((v.duration || 1e9), v.currentTime + 30); };
  $("pSeek").addEventListener("input", () => { seeking = true; $("pCur").textContent = fmt((+$("pSeek").value / 1000) * (v.duration || 0)); });
  $("pSeek").addEventListener("change", () => { if (v.duration) v.currentTime = (+$("pSeek").value / 1000) * v.duration; seeking = false; });
  v.addEventListener("timeupdate", () => {
    if (!seeking && v.duration) { $("pSeek").value = String((v.currentTime / v.duration) * 1000); $("pCur").textContent = fmt(v.currentTime); }
  });
  v.addEventListener("loadedmetadata", () => { $("pDur").textContent = fmt(v.duration); });
  $("pMute").onclick = () => { v.muted = !v.muted; $("pMute").innerHTML = v.muted ? SVG_MUTE : SVG_SND; };
  $("pVol").addEventListener("input", () => { v.volume = +$("pVol").value; v.muted = false; $("pMute").innerHTML = v.volume ? SVG_SND : SVG_MUTE; });
  $("pAspect").onclick = () => { const cur = localStorage.getItem("aspect") || "contain"; const i = ASPECTS.findIndex((a) => a[0] === cur); const nx = ASPECTS[(i + 1) % ASPECTS.length]; localStorage.setItem("aspect", nx[0]); applyAspect(); toast("Format : " + nx[1]); };
  $("pFs").onclick = toggleFullscreen;
  $("video").addEventListener("dblclick", toggleFullscreen);
})();
function toggleFullscreen() {
  const el = $("player");
  if (!document.fullscreenElement) el.requestFullscreen && el.requestFullscreen();
  else document.exitFullscreen && document.exitFullscreen();
}

// Retour sur la fenêtre : on relit le profil (favoris, reprises faits sur la TV ou le téléphone entre-temps).
window.addEventListener("focus", async () => {
  if (!uid || !profile || Date.now() - dataLoadedAt < 20_000) return;
  const before = JSON.stringify(pdata);
  await loadProfileData(true);
  if (JSON.stringify(pdata) !== before && specialView) specialView();
});
