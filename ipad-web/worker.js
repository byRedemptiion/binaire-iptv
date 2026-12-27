// Binaire IPTV — page iPad servie en http (essai).
// Safari refuse un flux vidéo en http dans une page en https ; ici la page elle-même
// est en http, donc les flux des fournisseurs (souvent en http) peuvent être lus.
// Aucune vidéo ne passe par ce relais : il ne sert que la page.
import page from "./page.html";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.protocol === "https:") {
      url.protocol = "http:";
      return Response.redirect(url.toString(), 302);
    }
    return new Response(page, {
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  },
};
