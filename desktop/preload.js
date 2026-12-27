const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("binaire", {
  platform: process.platform,
  version: ipcRenderer.sendSync("app-version"),
  httpGet: (url, headers) => ipcRenderer.invoke("http-get", url, headers),
  mpvAvailable: () => ipcRenderer.invoke("mpv-available"),
  mpvPlay: (opts) => ipcRenderer.invoke("mpv-play", opts),
  mpvStop: () => ipcRenderer.invoke("mpv-stop"),
  log: (m) => ipcRenderer.send("rlog", m),
  updateCheck: () => ipcRenderer.invoke("update-check"),
  updateInstall: (url) => ipcRenderer.invoke("update-install", url),
  onUpdateProgress: (cb) => ipcRenderer.on("update-progress", (_e, p) => cb(p)),
  onMpvClosed: (cb) => ipcRenderer.on("mpv-closed", (_e, d) => cb(d || {})),
  // Lecteur intégré : boutons précédent/suivant, reprise régulière, repli, infos (guide TV), erreur.
  onPlayerNav: (cb) => ipcRenderer.on("player-nav", (_e, d) => cb(d || {})),
  onPlayerProgress: (cb) => ipcRenderer.on("player-progress", (_e, d) => cb(d || {})),
  onPlayerFallback: (cb) => ipcRenderer.on("player-fallback", (_e, d) => cb(d || {})),
  playerUpdate: (u) => ipcRenderer.send("player-update", u),
  playerError: (m) => ipcRenderer.send("player-error", String(m || ""))
});
