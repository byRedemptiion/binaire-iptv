// Pont entre l'interface du lecteur et le processus principal (aucun accès direct à Node).
const { contextBridge, ipcRenderer, webFrame } = require("electron");

const CHANNELS = new Set(["pl-meta", "pl-meta-update", "pl-state", "pl-event", "pl-key"]);

contextBridge.exposeInMainWorld("pl", {
  send: (c, data) => ipcRenderer.send("pl-cmd", Object.assign({ c }, data || {})),
  on: (ch, cb) => { if (CHANNELS.has(ch)) ipcRenderer.on(ch, (_e, d) => cb(d || {})); },
  isFullScreen: () => ipcRenderer.sendSync("pl-fs-state"),
  // Taille de l'interface selon la taille de l'écran (comme une TV : mêmes proportions).
  setZoom: (z) => { if (z > 0.3 && z < 4) webFrame.setZoomFactor(z); }
});
