// Pont entre l'interface du lecteur et le processus principal (aucun accès direct à Node).
const { contextBridge, ipcRenderer } = require("electron");

const CHANNELS = new Set(["pl-meta", "pl-meta-update", "pl-state", "pl-event", "pl-key"]);

contextBridge.exposeInMainWorld("pl", {
  send: (c, data) => ipcRenderer.send("pl-cmd", Object.assign({ c }, data || {})),
  on: (ch, cb) => { if (CHANNELS.has(ch)) ipcRenderer.on(ch, (_e, d) => cb(d || {})); },
  isFullScreen: () => ipcRenderer.sendSync("pl-fs-state")
});
