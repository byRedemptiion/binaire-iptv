// Petites fonctions Windows (user32.dll) pour le lecteur intégré.
// La fenêtre vidéo de mpv devient une fenêtre « possédée » par la fenêtre Binaire (comme la fenêtre
// des commandes) : Windows la garde au-dessus de l'appli, la réduit / la restaure avec elle et ne
// lui donne pas d'icône dans la barre des tâches. On la place juste sous la fenêtre des commandes.
// Tout est protégé : si quelque chose manque, les fonctions renvoient false / 0 et le lecteur
// repasse en fenêtre mpv classique.
"use strict";

let api;

function load() {
  if (api !== undefined) return api;
  api = null;
  if (process.platform !== "win32") return api;
  try {
    const koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    const RECT = koffi.struct("BINAIRE_RECT", { left: "int32_t", top: "int32_t", right: "int32_t", bottom: "int32_t" });
    api = {
      SetWindowLongPtrW: user32.func("intptr_t __stdcall SetWindowLongPtrW(intptr_t hWnd, int nIndex, intptr_t dwNewLong)"),
      GetWindowLongPtrW: user32.func("intptr_t __stdcall GetWindowLongPtrW(intptr_t hWnd, int nIndex)"),
      SetWindowPos: user32.func("int __stdcall SetWindowPos(intptr_t hWnd, intptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32_t uFlags)"),
      GetWindowRect: user32.func("int __stdcall GetWindowRect(intptr_t hWnd, _Out_ BINAIRE_RECT *lpRect)"),
      GetWindow: user32.func("intptr_t __stdcall GetWindow(intptr_t hWnd, uint32_t uCmd)"),
      IsWindow: user32.func("int __stdcall IsWindow(intptr_t hWnd)"),
      IsWindowVisible: user32.func("int __stdcall IsWindowVisible(intptr_t hWnd)"),
      FindWindowW: user32.func("intptr_t __stdcall FindWindowW(str16 lpClassName, str16 lpWindowName)"),
      GetForegroundWindow: user32.func("intptr_t __stdcall GetForegroundWindow()"),
      ShowWindowAsync: user32.func("int __stdcall ShowWindowAsync(intptr_t hWnd, int nCmdShow)"),
      RECT
    };
  } catch (e) {
    api = null;
    module.exports.lastError = String((e && e.message) || e);
  }
  return api;
}

const GWLP_HWNDPARENT = -8;
const GWL_EXSTYLE = -20;
const WS_EX_APPWINDOW = 0x00040000;
const GW_HWNDPREV = 3, GW_OWNER = 4;
const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_FRAMECHANGED = 0x20,
  SWP_NOOWNERZORDER = 0x200, SWP_ASYNCWINDOWPOS = 0x4000;

const fail = (e) => { module.exports.lastError = String((e && e.message) || e); return false; };

/** HWND d'une BrowserWindow Electron (nombre). */
function hwndOf(win) {
  try {
    const b = win.getNativeWindowHandle();
    return Number(b.length >= 8 ? b.readBigUInt64LE(0) : b.readUInt32LE(0));
  } catch (e) { return 0; }
}

/** `child` devient une fenêtre possédée par `owner` (au-dessus de lui, réduite avec lui, pas d'icône). */
function setOwner(child, owner) {
  const a = load(); if (!a || !child || !owner) return false;
  try {
    a.SetWindowLongPtrW(child, GWLP_HWNDPARENT, owner);
    const ex = Number(a.GetWindowLongPtrW(child, GWL_EXSTYLE));
    if (ex & WS_EX_APPWINDOW) a.SetWindowLongPtrW(child, GWL_EXSTYLE, ex & ~WS_EX_APPWINDOW);
    a.SetWindowPos(child, 0, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_ASYNCWINDOWPOS);
    return Number(a.GetWindow(child, GW_OWNER)) === owner;
  } catch (e) { return fail(e); }
}

/**
 * Masque puis réaffiche la fenêtre sans l'activer : la barre des tâches retire alors le bouton qu'elle
 * avait créé avant que la fenêtre ne devienne « possédée ». Asynchrone (n'attend jamais mpv).
 */
function refreshTaskbar(hwnd) {
  const a = load(); if (!a || !hwnd) return false;
  try { a.ShowWindowAsync(hwnd, 0 /* SW_HIDE */); a.ShowWindowAsync(hwnd, 8 /* SW_SHOWNA */); return true; } catch (e) { return fail(e); }
}

function ownerOf(hwnd) {
  const a = load(); if (!a || !hwnd) return 0;
  try { return Number(a.GetWindow(hwnd, GW_OWNER)); } catch (e) { return 0; }
}

/**
 * Place la fenêtre vidéo (coordonnées physiques de l'écran) juste SOUS la fenêtre des commandes,
 * sans l'activer. Asynchrone : si mpv est occupé, l'appli n'attend pas.
 */
function placeBelow(hwnd, above, r) {
  const a = load(); if (!a || !hwnd || !r) return false;
  try {
    const flags = SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS | (above ? 0 : SWP_NOZORDER);
    return !!a.SetWindowPos(hwnd, above || 0, Math.round(r.x), Math.round(r.y), Math.max(1, Math.round(r.width)), Math.max(1, Math.round(r.height)), flags);
  } catch (e) { return fail(e); }
}

/** Fenêtre juste au-dessus de `hwnd` dans l'empilement (0 si aucune). */
function above(hwnd) {
  const a = load(); if (!a || !hwnd) return 0;
  try { return Number(a.GetWindow(hwnd, GW_HWNDPREV)); } catch (e) { return 0; }
}

function rect(hwnd) {
  const a = load(); if (!a || !hwnd) return null;
  try {
    const r = {};
    if (!a.GetWindowRect(hwnd, r)) return null;
    return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
  } catch (e) { return null; }
}

function isWindow(hwnd) { const a = load(); if (!a || !hwnd) return false; try { return !!a.IsWindow(hwnd); } catch (e) { return false; } }
function isVisible(hwnd) { const a = load(); if (!a || !hwnd) return false; try { return !!a.IsWindowVisible(hwnd); } catch (e) { return false; } }
function findByTitle(title) { const a = load(); if (!a || !title) return 0; try { return Number(a.FindWindowW(null, title)) || 0; } catch (e) { return 0; } }
function foreground() { const a = load(); if (!a) return 0; try { return Number(a.GetForegroundWindow()); } catch (e) { return 0; } }

module.exports = { load, hwndOf, setOwner, refreshTaskbar, ownerOf, placeBelow, above, rect, isWindow, isVisible, findByTitle, foreground, lastError: null };
