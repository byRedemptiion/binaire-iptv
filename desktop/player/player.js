// Lecteur PC de Binaire IPTV : mêmes boutons et même fonctionnement que le lecteur de l'appli Android.
// L'image est dessinée par mpv juste sous cette fenêtre transparente ; ici on ne fait que l'interface
// et on envoie les commandes au processus principal (window.pl).
"use strict";

const $ = (id) => document.getElementById(id);
const B = document.body;
const api = window.pl || { send() {}, on() {}, isFullScreen: () => false };

// ---------------------------------------------------------------- préférences (gardées sur le PC)
const P = {
  get(k, d) { try { const v = localStorage.getItem("pl_" + k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("pl_" + k, String(v)); } catch (e) {} }
};

// ---------------------------------------------------------------- textes & tables (comme l'appli)
const FORMATS = [
  ["fit", "Ajusté", "Ajusté (image entière)"],
  ["zoom", "Plein écran", "Plein écran (recadré)"],
  ["fill", "Étiré", "Étiré"],
  ["z115", "Zoom +15 %", "Zoom léger (+15 %)"],
  ["z133", "Zoom cinéma", "Zoom cinéma (enlève les bandes noires)"]
];
// Luminosité (PC) : écran HDR sous Windows, l'image d'une vidéo normale peut paraître plus sombre.
const BRIGHTS = [["0", "Normale", 0], ["1", "Plus claire", 12], ["2", "Très claire", 24]];
const curBright = () => BRIGHTS.find((b) => b[0] === P.get("bright", "0")) || BRIGHTS[0];
const SUB_SIZES = [["small", "Petite"], ["normal", "Normale"], ["large", "Grande"], ["xlarge", "Très grande"]];
const SUB_COLORS = [["white", "Blanc"], ["yellow", "Jaune"], ["cyan", "Cyan"], ["green", "Vert"]];
const SUB_BGS = [["none", "Aucun"], ["semi", "Semi-transparent"], ["black", "Noir"]];
const SUB_EDGES = [["outline", "Contour noir"], ["shadow", "Ombre"], ["none", "Aucun"]];
const ISO3 = {
  eng: "en", ger: "de", deu: "de", spa: "es", ita: "it", por: "pt", ara: "ar", tur: "tr", rus: "ru", jpn: "ja", kor: "ko",
  chi: "zh", zho: "zh", hin: "hi", pol: "pl", dut: "nl", nld: "nl", swe: "sv", nor: "no", nob: "no", dan: "da", fin: "fi",
  gre: "el", ell: "el", heb: "he", hun: "hu", cze: "cs", ces: "cs", rum: "ro", ron: "ro", ukr: "uk", vie: "vi", tha: "th",
  ind: "id", may: "ms", msa: "ms", per: "fa", fas: "fa", bul: "bg", hrv: "hr", srp: "sr", slv: "sl", slo: "sk", slk: "sk",
  cat: "ca", baq: "eu", eus: "eu", glg: "gl", alb: "sq", sqi: "sq", tam: "ta", tel: "te", ben: "bn", urd: "ur", fre: "fr", fra: "fr"
};
const CODECS = { ac3: "AC3", eac3: "E-AC3", dts: "DTS", "dts-hd": "DTS", truehd: "TrueHD", mlp: "TrueHD", aac: "AAC", aac_latm: "AAC", mp3: "MP3", mp2: "MP2", opus: "Opus", flac: "FLAC", vorbis: "Vorbis" };
const FR_RE = /\b(vf|vff|vfq|vfi|french|fran[cç]ais)\b/i;
const NAMES = (() => { try { return new Intl.DisplayNames(["fr"], { type: "language" }); } catch (e) { return null; } })();

// ---------------------------------------------------------------- état
let M = {};          // élément en cours (titre, direct, file de lecture…)
let S = blankState(); // état de mpv
let uiShown = false, hideTimer = 0, hoverCtl = false;
let tracksDecided = false, fileLoaded = false, keepTracks = null, endHandled = false;
let ncShown = false, ncDismissed = false;
let dragging = false, dragFrac = 0;
let dlg = null; // menu ouvert
function blankState() { return { pos: 0, dur: 0, pause: false, buffering: false, eof: false, vol: 100, mute: false, tracks: [], started: false, cacheTime: 0 }; }

// ---------------------------------------------------------------- outils
function fmt(t) {
  if (!isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function setAccent(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const c = m ? m[1] : "E5203A";
  const r = parseInt(c.slice(0, 2), 16), g = parseInt(c.slice(2, 4), 16), b = parseInt(c.slice(4, 6), 16);
  document.documentElement.style.setProperty("--accent", "#" + c);
  document.documentElement.style.setProperty("--soft", `rgba(${r},${g},${b},.6)`);
}
let toastT = 0;
function toast(t) {
  const el = $("toast"); el.textContent = t; el.classList.remove("hidden");
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.add("hidden"), 2000);
}
const isEpisode = () => M.kind === "episode";
const autoNextOn = () => P.get("autonext", "1") !== "0";

// Interface plus grande sur les grands écrans (mêmes proportions que sur la TV).
// Zoom CSS de la page (et non zoom du navigateur, partagé avec la fenêtre de l'appli).
let zoom = 1;
function applyZoom() {
  const z = clamp(window.innerHeight / 1000, 0.75, 1.4);
  if (Math.abs(z - zoom) > 0.005) { zoom = z; document.documentElement.style.zoom = String(z); }
}
window.addEventListener("resize", applyZoom);

// ---------------------------------------------------------------- pistes audio / sous-titres
const audioTracks = () => S.tracks.filter((t) => t.type === "audio");
const subTracks = () => S.tracks.filter((t) => t.type === "sub");
function code2(lang) { const l = (lang || "").toLowerCase(); if (!l || l === "und") return ""; return l.length === 2 ? l : (ISO3[l.slice(0, 3)] || l); }
function langName(lang) {
  const c = code2(lang); if (!c) return null;
  try { const n = NAMES && NAMES.of(c); if (n && n.toLowerCase() !== c) return n.charAt(0).toUpperCase() + n.slice(1); } catch (e) {}
  return lang;
}
function isFrench(t) { const l = (t.lang || "").toLowerCase(); return l.startsWith("fr") || l === "fre" || l === "fra" || FR_RE.test(t.title || ""); }
/** Étiquette courte : VF pour le français, sinon le code langue (EN, DE…). */
function shortLang(t, n) {
  if (isFrench(t)) return "VF";
  const l = (t.lang || "").toLowerCase();
  if (!l || l === "und") return "#" + n;
  if (l.length === 2) return l.toUpperCase();
  return (ISO3[l.slice(0, 3)] || l.slice(0, 3)).toUpperCase();
}
function longLang(t, n) { return [...new Set([t.title, langName(t.lang)].filter(Boolean))].join(" · ") || ("Piste " + n); }
function audioDetails(t) {
  const c = CODECS[(t.codec || "").toLowerCase()] || null;
  const n = t.channels || 0;
  const ch = n === 1 ? "Mono" : n === 2 ? "Stéréo" : n === 6 ? "5.1" : n === 8 ? "7.1" : n > 0 ? n + " canaux" : null;
  return [c, ch].filter(Boolean).join(" · ");
}
function subKind(t) { return [t.forced ? "forcés" : null, t.sdh ? "sourds et malentendants" : null].filter(Boolean).join(" · "); }
function setAid(id) { api.send("set", { p: "aid", v: id }); }
function setSid(id) { api.send("set", { p: "sid", v: id }); }
function rememberSubs(t) { P.set("subs_on", "1"); P.set("subs_lang", ((t.lang || t.title || "") + "").toLowerCase().slice(0, 20)); }

/** Choix automatique, comme l'appli : audio français d'abord, VOSTFR → sous-titres FR, sous-titres retenus. */
function decideTracks() {
  const audio = audioTracks(), subs = subTracks();
  if (!audio.length && !S.tracks.some((t) => t.type === "video")) return;
  tracksDecided = true;
  if (keepTracks) { // relance après un blocage : mêmes pistes qu'avant
    const k = keepTracks; keepTracks = null;
    if (k.aid && audio.some((t) => t.id === k.aid)) setAid(k.aid);
    setSid(k.sid && subs.some((t) => t.id === k.sid) ? k.sid : "no");
    return;
  }
  const fa = audio.find(isFrench);
  if (fa && !fa.selected) setAid(fa.id);
  const ft = subs.find((t) => isFrench(t) && !t.forced);
  let sid = null;
  if (!fa && audio.length && ft) sid = ft.id; // VOSTFR
  if (P.get("subs_on", "0") === "1" && !M.live) {
    const want = P.get("subs_lang", "").slice(0, 2);
    const plain = subs.filter((t) => !t.forced);
    const match = want ? plain.find((t) => ((t.lang || t.title || "") + "").toLowerCase().startsWith(want)) : null;
    const pick = match || ft || plain[0];
    if (pick) sid = pick.id;
  }
  if (sid == null) {
    // Sinon, seulement les sous-titres « forcés » de la langue écoutée (panneaux, dialogues étrangers).
    const a = fa || audio.find((t) => t.selected) || audio[0];
    const al = a ? code2(a.lang) : "";
    const forced = subs.find((t) => t.forced && (al ? code2(t.lang) === al : true) && (!a || !isFrench(a) || isFrench(t)));
    if (forced) sid = forced.id;
  }
  setSid(sid == null ? "no" : sid);
  const ta = audio.find((t) => t.id === (fa ? fa.id : (audio.find((x) => x.selected) || {}).id));
  const ts = subs.find((t) => t.id === sid);
  api.send("log", { m: "pistes : audio " + (ta ? longLang(ta, 0) : "—") + " · sous-titres " + (ts ? longLang(ts, 0) + (ts.forced ? " (forcés)" : "") : "désactivés") + " · " + audio.length + " audio / " + subs.length + " ST" });
}

function refreshQuick() {
  const audio = audioTracks(), subs = subTracks();
  const ia = audio.findIndex((t) => t.selected);
  $("bAudio").classList.toggle("hidden", audio.length < 2);
  $("bAudio").textContent = "Audio  " + (ia >= 0 ? shortLang(audio[ia], ia + 1) : "—");
  const is = subs.findIndex((t) => t.selected);
  $("bSubs").classList.toggle("hidden", !subs.length);
  $("bSubs").textContent = "ST  " + (is >= 0 ? shortLang(subs[is], is + 1) : "Off");
  $("bFormat").textContent = (FORMATS.find((f) => f[0] === curFormat()) || FORMATS[0])[1];
}

// ---------------------------------------------------------------- format d'image & style des sous-titres
const curFormat = () => { const f = P.get("fmt", "fit"); return FORMATS.some((x) => x[0] === f) ? f : "fit"; };
function formatProps(k) {
  switch (k) {
    case "zoom": return { keepaspect: true, panscan: 1, "video-zoom": 0 };
    case "fill": return { keepaspect: false, panscan: 0, "video-zoom": 0 };
    case "z115": return { keepaspect: true, panscan: 0, "video-zoom": Math.log2(1.15) };
    case "z133": return { keepaspect: true, panscan: 0, "video-zoom": Math.log2(1.34) };
    default: return { keepaspect: true, panscan: 0, "video-zoom": 0 };
  }
}
function applyFormat() { api.send("props", { v: formatProps(curFormat()) }); refreshQuick(); }
function pickBright() {
  openDialog({
    title: "Luminosité de l'image", radio: true, actions: [{ label: "Fermer" }],
    message: "Utile si l'image paraît sombre (écran HDR). Le réglage « Luminosité du contenu SDR » de Windows fait aussi effet.",
    items: BRIGHTS.map((b) => ({ label: b[1], on: b[0] === curBright()[0], act: () => { P.set("bright", b[0]); api.send("set", { p: "gamma", v: b[2] }); toast("Luminosité : " + b[1]); } }))
  });
}
function cycleFormat() {
  const i = FORMATS.findIndex((f) => f[0] === curFormat());
  const nx = FORMATS[(i + 1) % FORMATS.length];
  P.set("fmt", nx[0]); applyFormat();
  toast("Format d'image : " + nx[1]);
  showUI();
}
const sub = (k, list) => { const v = P.get("sub_" + k, list[k === "size" ? 1 : 0][0]); return list.some((x) => x[0] === v) ? v : list[k === "size" ? 1 : 0][0]; };
function subStyleProps() {
  const size = sub("size", SUB_SIZES), color = sub("color", SUB_COLORS), bg = sub("bg", SUB_BGS), edge = sub("edge", SUB_EDGES);
  const scale = { small: 0.8, normal: 1, large: 1.3, xlarge: 1.6 }[size] || 1;
  const p = {
    "sub-font-size": Math.round(38 * scale),
    "sub-bold": true,
    "sub-color": { white: "1/1/1/1", yellow: "1/0.882/0.302/1", cyan: "0.361/0.882/0.902/1", green: "0.486/0.988/0.541/1" }[color],
    "sub-outline-color": "0/0/0/1"
  };
  if (bg === "none") {
    p["sub-border-style"] = "outline-and-shadow";
    if (edge === "outline") { p["sub-outline-size"] = 2; p["sub-shadow-offset"] = 0; }
    else if (edge === "shadow") { p["sub-outline-size"] = 0; p["sub-shadow-offset"] = 1.8; p["sub-back-color"] = "0/0/0/0.9"; }
    else { p["sub-outline-size"] = 0; p["sub-shadow-offset"] = 0; }
  } else {
    // Fond derrière le texte (la marge du fond est réglée par le décalage d'ombre).
    p["sub-border-style"] = "background-box";
    p["sub-back-color"] = bg === "semi" ? "0/0/0/0.6" : "0/0/0/1";
    p["sub-shadow-offset"] = 4;
    p["sub-outline-size"] = edge === "outline" ? 2 : 0;
  }
  return p;
}
function applySubStyle() { api.send("props", { v: subStyleProps() }); }

// ---------------------------------------------------------------- affichage des commandes
function showUI() {
  if (!M.title && !S.started) return;
  if (!uiShown) { uiShown = true; B.classList.remove("idle"); }
  armHide();
}
function hideUI() {
  if (dlg || dragging) return;
  uiShown = false; B.classList.add("idle");
  document.querySelectorAll(".kf").forEach((e) => e.classList.remove("kf"));
}
function armHide() {
  clearTimeout(hideTimer);
  if (dlg || dragging || hoverCtl) return;
  if (S.pause && S.started) return; // en pause, les commandes restent
  hideTimer = setTimeout(hideUI, 3000);
}
// Souris posée sur la barre du bas ou les pastilles du haut : les commandes restent (pas au centre de
// l'image, où la souris reste souvent).
["bottom", "topRight", "back", "nextCard"].forEach((id) => {
  const el = $(id);
  el.addEventListener("mouseenter", () => { hoverCtl = true; clearTimeout(hideTimer); });
  el.addEventListener("mouseleave", () => { hoverCtl = false; armHide(); });
});

function renderButtons() {
  const live = !!M.live, ep = isEpisode();
  B.classList.toggle("live", live);
  // Séries : « Épisode précédent / suivant » en bas remplacent ⏮ ⏭ (pas de doublon), comme sur Android.
  const showNav = live ? (M.count || 0) > 1 : !ep && (M.hasPrev || M.hasNext);
  $("cPrev").classList.toggle("hidden", !showNav || (!live && !M.hasPrev));
  $("cNext").classList.toggle("hidden", !showNav || (!live && !M.hasNext));
  $("epBar").classList.toggle("hidden", !(ep && (M.count || 0) > 1));
  $("ePrev").classList.toggle("hidden", !M.hasPrev);
  $("eNext").classList.toggle("hidden", !M.hasNext);
}

function renderTime() {
  if (M.live) return;
  const dur = S.dur || 0;
  const pos = dragging ? dragFrac * dur : (S.pos || 0);
  $("tPos").textContent = fmt(pos);
  $("tDur").textContent = fmt(dur);
  const f = dur > 0 ? clamp(pos / dur, 0, 1) : 0;
  const bar = $("bar");
  bar.querySelector(".played").style.width = (f * 100) + "%";
  bar.querySelector(".knob").style.left = (f * 100) + "%";
  const cf = dur > 0 && S.cacheTime > 0 ? clamp(S.cacheTime / dur, 0, 1) : 0;
  bar.querySelector(".buf").style.width = (Math.max(cf, f) * 100) + "%";
}
function renderVolume() {
  const v = clamp(S.vol || 0, 0, 100);
  $("vol").querySelector(".vfill").style.width = v + "%";
  $("vol").querySelector(".vknob").style.left = v + "%";
  B.classList.toggle("muted", !!S.mute || v === 0);
}
function renderLoading() {
  const loading = !dlg && (!S.started || S.buffering) && !!M.title;
  B.classList.toggle("loading", loading);
  $("spinner").classList.toggle("hidden", !loading);
}

// ---------------------------------------------------------------- infos (titre, reprise, programme)
let infoT = 0;
function showInfo(title, subText, ms) {
  const el = $("info");
  el.querySelector(".t").textContent = title || "";
  el.querySelector(".s").textContent = subText || "";
  el.classList.remove("hidden");
  clearTimeout(infoT); infoT = setTimeout(() => el.classList.add("hidden"), ms || 4500);
}
function epgText(list) {
  if (!Array.isArray(list) || !list.length) return "";
  const hm = (t) => (t > 0 ? new Date(t * 1000).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "--:--");
  const now = list[0], nx = list[1];
  return `${hm(now.start)}–${hm(now.end)}  ${now.title || ""}` + (nx ? `\nEnsuite ${hm(nx.start)}  ${nx.title || ""}` : "");
}
function itemInfo() {
  const prefix = M.live && (M.count || 0) > 1 ? `${(M.index || 0) + 1}/${M.count}   ` : "";
  let s = "";
  if (M.start > 0) s = `Reprise à ${Math.floor(M.start / 60)} min`;
  else if (M.epg) s = epgText(M.epg);
  showInfo(prefix + (M.title || ""), s);
}

// ---------------------------------------------------------------- « Épisode suivant dans X s »
const NEXT_WINDOW = 10;
function tickNext() {
  if (M.live || !isEpisode() || !autoNextOn() || !M.hasNext || dlg) { if (ncShown) hideNext(); return; }
  const dur = S.dur || 0;
  if (dur < 60) return;
  const left = dur - (S.pos || 0);
  if (ncShown) {
    // Retour en arrière : le bouton s'en va (il reviendra dans les 10 dernières secondes).
    if (left > NEXT_WINDOW + 2) { hideNext(); ncDismissed = false; return; }
    $("ncGo").textContent = `Épisode suivant dans ${Math.max(1, Math.ceil(left))} s`;
    return;
  }
  if (!ncDismissed && left > 0 && left <= NEXT_WINDOW) {
    ncShown = true;
    $("ncGo").textContent = `Épisode suivant dans ${Math.max(1, Math.ceil(left))} s`;
    $("nextCard").classList.remove("hidden");
  }
}
function hideNext() { ncShown = false; $("nextCard").classList.add("hidden"); }

// Fin de la vidéo : épisode suivant aussitôt (ou on sort), comme sur Android.
function onEnded() {
  if (endHandled || M.live || !S.started) return;
  endHandled = true;
  hideNext();
  if (M.hasNext && autoNextOn() && !(isEpisode() && ncDismissed)) nav(1, true);
  else close("fin de la vidéo");
}

// ---------------------------------------------------------------- actions
function togglePause() { if (!M.title) return; api.send("pause"); }
function seekBy(s) { if (M.live || !S.dur) return; api.send("seek", { s }); S.pos = clamp((S.pos || 0) + s, 0, S.dur); renderTime(); showUI(); }
function seekTo(t) { if (M.live || !S.dur) return; api.send("seek", { s: clamp(t, 0, S.dur - 0.5), abs: true }); S.pos = t; renderTime(); }
function setVolume(v, quiet) {
  v = Math.round(clamp(v, 0, 100));
  api.send("set", { p: "volume", v });
  if (S.mute) api.send("set", { p: "mute", v: false });
  S.vol = v; S.mute = false; P.set("volume", v); renderVolume();
  if (!quiet) toast("Volume : " + v + " %");
}
function toggleMute() { const m = !S.mute; api.send("set", { p: "mute", v: m }); S.mute = m; renderVolume(); toast(m ? "Son coupé" : "Son : " + Math.round(S.vol) + " %"); }
function toggleFs() { api.send("fs"); }
function nav(d, auto) {
  closeDialog(); hideNext();
  B.classList.add("loading"); $("spinner").classList.remove("hidden");
  api.send("nav", { d, auto: !!auto });
}
function zap(d) { if (M.live && (M.count || 0) > 1) nav(d); }
function prevItem() {
  if (M.live) return zap(-1);
  // Comme partout : au-delà de 5 s, « précédent » revient au début de la vidéo.
  if (!isEpisode() && S.pos > 5 && !M.hasPrev) return seekTo(0);
  if (M.hasPrev) nav(-1);
}
function nextItem() { if (M.live) return zap(1); if (M.hasNext) nav(1); }
function close(why) { closeDialog(); api.send("close", { why: why || "bouton Retour" }); }
/** Retour / Échap : ferme d'abord le menu, puis « Épisode suivant », puis les commandes, puis le lecteur. */
function goBack() {
  if (dlg) return closeDialog();
  if (ncShown) { ncDismissed = true; hideNext(); return; }
  if (uiShown) { hideUI(); return; }
  close();
}

// ---------------------------------------------------------------- menus (boîtes de dialogue)
function openDialog(o) {
  closeDialog(true);
  const root = $("dlg");
  root.querySelector(".dt").textContent = o.title || "";
  const dm = root.querySelector(".dm");
  dm.textContent = o.message || ""; dm.classList.toggle("hidden", !o.message);
  const list = root.querySelector(".list"); list.innerHTML = "";
  const focusables = [];
  if (o.html) { const d = document.createElement("div"); d.innerHTML = o.html; list.appendChild(d); }
  (o.items || []).forEach((it) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "item" + (it.on ? " on" : "");
    if (o.radio) { const r = document.createElement("span"); r.className = "radio"; b.appendChild(r); }
    const t = document.createElement("span"); t.textContent = it.label; b.appendChild(t);
    if (it.sub) { const s = document.createElement("span"); s.className = "sub"; s.textContent = it.sub; t.appendChild(s); }
    b.onclick = (e) => { e.stopPropagation(); if (o.radio || !it.keep) closeDialog(true); it.act && it.act(); };
    list.appendChild(b); focusables.push(b);
  });
  const acts = root.querySelector(".actions"); acts.innerHTML = "";
  (o.actions || [{ label: "Fermer" }]).forEach((a) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = a.label; if (a.primary) b.className = "primary";
    b.onclick = (e) => { e.stopPropagation(); closeDialog(true); a.act && a.act(); };
    acts.appendChild(b); focusables.push(b);
  });
  focusables.forEach((b, i) => b.addEventListener("mouseenter", () => dlgFocus(i)));
  dlg = { o, focusables, idx: -1 };
  root.classList.remove("hidden");
  // Élément coché (ou le premier) déjà sélectionné pour le clavier.
  const on = (o.items || []).findIndex((x) => x.on);
  dlgFocus(on >= 0 ? on : (o.focus != null ? o.focus : 0), true);
  clearTimeout(hideTimer);
  if (!uiShown) { uiShown = true; B.classList.remove("idle"); }
  renderLoading();
}
function dlgFocus(i, scroll) {
  if (!dlg) return;
  const f = dlg.focusables; if (!f.length) return;
  i = (i + f.length) % f.length;
  f.forEach((b) => b.classList.remove("kf"));
  f[i].classList.add("kf"); dlg.idx = i;
  if (scroll) f[i].scrollIntoView({ block: "nearest" });
}
function closeDialog(silent) {
  if (!dlg) return;
  const o = dlg.o; dlg = null;
  $("dlg").classList.add("hidden");
  if (!silent && o.onClose) o.onClose();
  renderLoading(); armHide();
}
$("dlg").addEventListener("click", (e) => { if (e.target === $("dlg")) closeDialog(); });
function dialogKey(k) {
  const key = k.key;
  if (key === "ArrowDown" || (key === "Tab" && !k.shift)) dlgFocus(dlg.idx + 1, true);
  else if (key === "ArrowUp" || (key === "Tab" && k.shift)) dlgFocus(dlg.idx - 1, true);
  else if (key === "Enter" || key === " " || key === "Space") { const b = dlg.focusables[dlg.idx]; if (b) b.click(); }
  else if (key === "Escape" || key === "Backspace" || key === "BrowserBack") closeDialog();
}

function pickAudio() {
  const audio = audioTracks(); if (!audio.length) return;
  openDialog({
    title: "Langue audio", radio: true, actions: [{ label: "Fermer" }],
    items: audio.map((t, i) => {
      const d = audioDetails(t);
      return { label: longLang(t, i + 1), sub: d ? "(" + d + ")" : "", on: t.selected,
        act: () => { setAid(t.id); toast("Audio : " + longLang(t, i + 1)); } };
    })
  });
}
function pickSubs() {
  const subs = subTracks(); if (!subs.length) return;
  const cur = subs.findIndex((t) => t.selected);
  openDialog({
    title: "Sous-titres", radio: true, actions: [{ label: "Fermer" }],
    items: [{ label: "Désactivés", on: cur < 0, act: () => { setSid("no"); P.set("subs_on", "0"); toast("Sous-titres : Désactivés"); } }]
      .concat(subs.map((t, i) => {
        const k = subKind(t);
        return { label: longLang(t, i + 1), sub: k ? "(" + k + ")" : "", on: t.selected,
          act: () => { setSid(t.id); rememberSubs(t); toast("Sous-titres : " + longLang(t, i + 1)); } };
      }))
  });
}
function pickResize() {
  openDialog({
    title: "Format d'image", radio: true, actions: [{ label: "Annuler" }],
    items: FORMATS.map((f) => ({ label: f[2], on: f[0] === curFormat(), act: () => { P.set("fmt", f[0]); applyFormat(); } }))
  });
}
function showSubtitleStyle() {
  const label = (list, v) => (list.find((x) => x[0] === v) || list[0])[1];
  const row = (name, key, list) => ({
    label: `${name} : ${label(list, sub(key, list))}`,
    act: () => openDialog({
      title: name, radio: true, actions: [{ label: "Fermer", act: showSubtitleStyle }],
      items: list.map((x) => ({ label: x[1], on: x[0] === sub(key, list), act: () => { P.set("sub_" + key, x[0]); applySubStyle(); showSubtitleStyle(); } }))
    })
  });
  openDialog({
    title: "Style des sous-titres", actions: [{ label: "Fermer" }],
    items: [row("Taille", "size", SUB_SIZES), row("Couleur", "color", SUB_COLORS), row("Fond", "bg", SUB_BGS), row("Contour", "edge", SUB_EDGES)]
  });
}
function showOptions() {
  const fmtName = (FORMATS.find((f) => f[0] === curFormat()) || FORMATS[0])[2];
  const items = [{ label: "Format d'image : " + fmtName, act: pickResize }];
  if (audioTracks().length > 1) items.push({ label: "Langue audio", act: pickAudio });
  if (subTracks().length) items.push({ label: "Sous-titres", act: pickSubs });
  items.push({ label: "Style des sous-titres", act: showSubtitleStyle });
  items.push({ label: "Luminosité de l'image : " + curBright()[1], act: pickBright });
  if (isEpisode()) items.push({ label: "Épisode suivant automatique : " + (autoNextOn() ? "Oui" : "Non"), act: () => { P.set("autonext", autoNextOn() ? "0" : "1"); if (!autoNextOn()) hideNext(); toast("Épisode suivant automatique : " + (autoNextOn() ? "Oui" : "Non")); } });
  items.push({ label: "Raccourcis clavier", act: showKeys });
  openDialog({ title: "Options de lecture", items, actions: [{ label: "Fermer" }] });
}
function showKeys() {
  const rows = [
    ["Espace", "Lecture / pause"], ["← →", "Reculer / avancer de 10 s (Maj : 1 min)"],
    ["↑ ↓", M.live ? "Chaîne précédente / suivante (commandes masquées), sinon volume" : "Volume"],
    ["Page ↑ / Page ↓", M.live ? "Chaîne précédente / suivante" : "Épisode précédent / suivant"],
    ["F ou double-clic", "Plein écran"], ["M", "Couper le son"], ["A", "Langue audio"], ["S", "Sous-titres"],
    ["Z", "Format d'image"], ["O", "Options de lecture"], ["Échap", "Retour"], ["Molette", "Volume"]
  ];
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  openDialog({ title: "Raccourcis clavier", html: '<div class="keys">' + rows.map((r) => `<b>${esc(r[0])}</b><span>${esc(r[1])}</span>`).join("") + "</div>", actions: [{ label: "Fermer" }] });
}

// ---------------------------------------------------------------- clavier
function onKey(k) {
  if (!M.title) return;
  if (dlg) return dialogKey(k);
  let key = k.key || "";
  if (key.length === 1) key = key.toLowerCase();
  switch (key) {
    case " ": case "Space": case "k": case "MediaPlayPause": togglePause(); showUI(); break;
    case "Enter": {
      const f = document.querySelector(".kf");
      if (f && uiShown) f.click(); else { togglePause(); showUI(); }
      break;
    }
    case "ArrowLeft": case "j": seekBy(k.shift ? -60 : -10); break;
    case "ArrowRight": case "l": seekBy(k.shift ? 60 : 10); break;
    case "ArrowUp": if (M.live && (M.count || 0) > 1 && !uiShown) zap(-1); else { setVolume((S.vol || 0) + 5); showUI(); } break;
    case "ArrowDown": if (M.live && (M.count || 0) > 1 && !uiShown) zap(1); else { setVolume((S.vol || 0) - 5); showUI(); } break;
    case "PageUp": case "MediaTrackPrevious": case "p": prevItem(); break;
    case "PageDown": case "MediaTrackNext": case "n": nextItem(); break;
    case "f": case "F11": toggleFs(); break;
    case "m": case "AudioVolumeMute": toggleMute(); break;
    case "a": pickAudio(); break;
    case "s": pickSubs(); break;
    case "z": cycleFormat(); break;
    case "o": case "ContextMenu": showOptions(); break;
    case "h": case "?": showKeys(); break;
    case "Home": seekTo(0); showUI(); break;
    case "Escape": case "Backspace": case "BrowserBack": goBack(); break;
    case "MediaStop": close(); break;
  }
}
api.on("pl-key", onKey);
document.addEventListener("keydown", (e) => { e.preventDefault(); onKey({ key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey }); });

// ---------------------------------------------------------------- souris
let lastMove = { x: -1, y: -1 };
document.addEventListener("mousemove", (e) => {
  if (Math.abs(e.clientX - lastMove.x) + Math.abs(e.clientY - lastMove.y) < 3) return;
  lastMove = { x: e.clientX, y: e.clientY };
  showUI();
});
// Un clic sur le lecteur rend le clavier à la fenêtre Binaire (au cas où une autre fenêtre l'aurait pris).
// APRÈS le clic seulement : rendre le clavier pendant l'appui (mousedown) faisait changer la fenêtre
// active au milieu du clic, Windows l'annulait, et plus aucun bouton ne répondait à la souris
// (seul le clavier marchait) tant que Binaire n'était pas déjà la fenêtre active.
document.addEventListener("mouseup", () => setTimeout(() => api.send("focus"), 0), true);
// Diagnostic (journal binaire-crash.log) : les 80 premiers événements de clic de chaque lecture.
let mouseLog = 0;
["pointerdown", "mousedown", "pointerup", "mouseup", "click", "pointercancel", "lostpointercapture"].forEach((t) =>
  document.addEventListener(t, (e) => {
    if (mouseLog++ >= 80) return;
    const el = e.target || {};
    const what = el.id || (typeof el.className === "string" && el.className.split(" ")[0]) || el.tagName || "?";
    api.send("log", { m: "souris " + t + " sur " + what + " bouton=" + e.button + "/" + e.buttons + " @" + Math.round(e.clientX) + "," + Math.round(e.clientY) +
      (document.hasFocus() ? "" : " (page sans focus)") + (dlg ? " [menu]" : "") });
  }, true));
const onControl = (el) => !!(el && el.closest && el.closest(".ctl, #nextCard, #dlg, .pill, .round, .icon"));
let clickT = 0;
$("stage").addEventListener("click", (e) => {
  if (onControl(e.target) || e.detail > 1) return;
  clearTimeout(clickT);
  clickT = setTimeout(() => { togglePause(); showUI(); }, 230);
});
$("stage").addEventListener("dblclick", (e) => { if (onControl(e.target)) return; clearTimeout(clickT); toggleFs(); });
document.addEventListener("wheel", (e) => {
  if (dlg || !M.title) return;
  e.preventDefault();
  setVolume((S.vol || 0) + (e.deltaY < 0 ? 5 : -5));
  showUI();
}, { passive: false });
document.addEventListener("contextmenu", (e) => { e.preventDefault(); if (M.title) showOptions(); });

// Barre de progression : survol = temps, clic / glisser = aller à.
(function seekBar() {
  const bar = $("bar"), tip = $("tip");
  const frac = (e) => { const r = bar.querySelector(".track").getBoundingClientRect(); return clamp((e.clientX - r.left) / (r.width || 1), 0, 1); };
  const showTip = (f) => {
    if (!S.dur) return tip.classList.add("hidden");
    const r = bar.getBoundingClientRect(), tr = bar.querySelector(".track").getBoundingClientRect();
    tip.textContent = fmt(f * S.dur);
    tip.classList.remove("hidden");
    // Rectangles en pixels d'écran, position CSS en pixels « zoomés ».
    const w = (tip.getBoundingClientRect().width || 0) / 2;
    tip.style.left = clamp(tr.left - r.left + f * tr.width, w, r.width - w) / zoom + "px";
  };
  bar.addEventListener("pointerdown", (e) => {
    if (!S.dur || e.button !== 0) return;
    dragging = true; bar.classList.add("drag"); bar.setPointerCapture(e.pointerId);
    dragFrac = frac(e); renderTime(); showTip(dragFrac); clearTimeout(hideTimer);
    e.stopPropagation();
  });
  bar.addEventListener("pointermove", (e) => { const f = frac(e); if (dragging) { dragFrac = f; renderTime(); } showTip(f); });
  bar.addEventListener("pointerleave", () => { if (!dragging) tip.classList.add("hidden"); });
  const end = (e) => {
    if (!dragging) return;
    dragging = false; bar.classList.remove("drag");
    try { bar.releasePointerCapture(e.pointerId); } catch (x) {}
    tip.classList.add("hidden");
    seekTo(dragFrac * S.dur); renderTime(); armHide();
  };
  bar.addEventListener("pointerup", end);
  bar.addEventListener("pointercancel", end);
  bar.addEventListener("click", (e) => e.stopPropagation());
})();
// Volume : clic / glisser.
(function volumeBar() {
  const v = $("vol"); let drag = false;
  const at = (e) => { const r = v.querySelector(".vtrack").getBoundingClientRect(); return clamp((e.clientX - r.left) / (r.width || 1), 0, 1) * 100; };
  v.addEventListener("pointerdown", (e) => { drag = true; v.setPointerCapture(e.pointerId); setVolume(at(e), true); e.stopPropagation(); });
  v.addEventListener("pointermove", (e) => { if (drag) setVolume(at(e), true); });
  const end = (e) => { if (!drag) return; drag = false; try { v.releasePointerCapture(e.pointerId); } catch (x) {} };
  v.addEventListener("pointerup", end); v.addEventListener("pointercancel", end);
  v.addEventListener("click", (e) => e.stopPropagation());
})();

// ---------------------------------------------------------------- boutons
const on = (id, f) => $(id).addEventListener("click", (e) => { e.stopPropagation(); f(); });
on("back", () => close("bouton Retour"));
on("bAudio", pickAudio);
on("bSubs", pickSubs);
on("bFormat", cycleFormat);
on("bOptions", showOptions);
on("cPrev", prevItem);
on("cNext", nextItem);
on("cRew", () => seekBy(-10));
on("cFwd", () => seekBy(30));
on("cPlay", togglePause);
on("ePrev", () => nav(-1));
on("eNext", () => nav(1));
on("bMute", toggleMute);
on("bStyle", showSubtitleStyle);
on("bFs", toggleFs);
on("ncGo", () => { hideNext(); if (M.hasNext) nav(1); });
on("ncClose", () => { ncDismissed = true; hideNext(); });

// Messages d'erreur de mpv (en anglais) traduits.
function errorText(err) {
  const e = String(err || "").trim();
  const t = {
    "loading failed": "ouverture impossible", "unrecognized file format": "format non reconnu",
    "no audio or video data played": "ni image ni son reçus", "audio output initialization failed": "sortie audio indisponible",
    "video output initialization failed": "affichage vidéo indisponible", "network error": "erreur réseau", "ouverture impossible": "ouverture impossible"
  }[e.toLowerCase()];
  return t || e || "erreur";
}

// ---------------------------------------------------------------- messages du processus principal
api.on("pl-meta", (m) => {
  mouseLog = 0;
  const sameItem = M.key && m.key && M.key === m.key && M.title;
  M = Object.assign({}, m);
  if (!sameItem) {
    tracksDecided = false; fileLoaded = false; endHandled = false; ncDismissed = false;
    hideNext();
    if (dlg) closeDialog(true);
    S.started = false; S.pos = 0; S.dur = 0; S.eof = false;
  }
  setAccent(M.accent);
  renderButtons(); renderTime(); renderLoading(); refreshQuick();
  itemInfo();
  // Réglages de l'utilisateur appliqués à chaque vidéo.
  api.send("props", { v: Object.assign({}, formatProps(curFormat()), subStyleProps(), { gamma: curBright()[2] }) });
  const vol = +P.get("volume", "100");
  if (isFinite(vol) && Math.abs(vol - (S.vol || 100)) > 0.5) api.send("set", { p: "volume", v: clamp(vol, 0, 100) });
  showUI();
});
api.on("pl-meta-update", (u) => {
  if (!u || (u.key && u.key !== M.key)) return;
  Object.assign(M, u);
  if (u.epg && !$("info").classList.contains("hidden") && !(M.start > 0)) $("info").querySelector(".s").textContent = epgText(u.epg);
});
api.on("pl-state", (d) => {
  Object.assign(S, d);
  if ("pos" in d || "dur" in d || "cacheTime" in d) { renderTime(); tickNext(); }
  if ("pause" in d || "started" in d) {
    B.classList.toggle("playing", !S.pause);
    if (S.pause && S.started) { clearTimeout(hideTimer); if (!uiShown) showUI(); } else armHide();
  }
  if ("buffering" in d || "started" in d) renderLoading();
  if ("tracks" in d) { if (fileLoaded && !tracksDecided && S.tracks.length) decideTracks(); refreshQuick(); }
  if ("aid" in d || "sid" in d) refreshQuick();
  if ("vol" in d || "mute" in d) renderVolume();
  if ("eof" in d && S.eof) onEnded();
});
api.on("pl-event", (e) => {
  switch (e.type) {
    case "opening":
      B.classList.add("boot");
      S = Object.assign(blankState(), { vol: S.vol, mute: S.mute });
      renderTime(); renderLoading();
      B.classList.toggle("fs", !!api.isFullScreen());
      break;
    case "attached": B.classList.remove("boot"); break;
    case "file-loaded":
      fileLoaded = true;
      if (!tracksDecided && S.tracks.length) decideTracks();
      refreshQuick();
      break;
    case "restarting":
      keepTracks = e.keep || null; tracksDecided = false; fileLoaded = false;
      S.started = false; renderLoading();
      showInfo("Un instant…", "Reconnexion au même endroit dans un instant.", 6000);
      break;
    case "error":
      openDialog({
        title: "Lecture impossible",
        message: "La chaîne ou la vidéo est peut-être hors ligne, ou ton nombre de connexions est atteint.\n(" + errorText(e.error) + ")",
        actions: [{ label: "Retour", act: () => close("erreur de lecture") }, { label: "Réessayer", primary: true, act: () => { api.send("retry"); S.started = false; renderLoading(); } }],
        focus: 1
      });
      break;
    case "fullscreen": B.classList.toggle("fs", !!e.on); break;
    case "closed":
      closeDialog(true); hideNext();
      clearTimeout(hideTimer); clearTimeout(infoT); clearTimeout(toastT);
      $("info").classList.add("hidden"); $("toast").classList.add("hidden");
      M = {}; S = Object.assign(blankState(), { vol: S.vol, mute: S.mute });
      uiShown = false; B.className = "boot idle";
      renderLoading();
      break;
  }
});

applyZoom();
setAccent(null);
refreshQuick(); renderVolume();
B.classList.add("idle");
api.send("ready");
