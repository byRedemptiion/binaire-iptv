// Logo « Binaire IPTV » cliquable : fenêtre avec les deux formules (Gratuit / Premium).
(function () {
  const PLANS = `
  <div class="bp-plan">
    <h3>Gratuit</h3><p class="bp-price">0 €, pour toujours</p>
    <ul>
      <li>Chaînes TV, films et séries de ton abonnement IPTV</li>
      <li>Guide TV et rappels</li>
      <li>Favoris et Ma liste</li>
      <li>Choix de l'audio et des sous-titres</li>
      <li>1 profil</li>
    </ul>
  </div>
  <div class="bp-plan bp-prem">
    <h3>⭐ Premium</h3><p class="bp-price">2,99 € / mois ou 29,99 € / an<br>7 jours offerts à la création du compte</p>
    <p class="bp-plus">Tout le gratuit, plus :</p>
    <ul>
      <li>Reprise de lecture là où tu t'es arrêté</li>
      <li>Profils famille avec avatars et code</li>
      <li>Synchronisation entre tous tes appareils</li>
      <li>Multi-TV sur plusieurs écrans</li>
      <li>Notifications de nouveaux épisodes</li>
      <li>Version PC Windows</li>
      <li>Chargement renforcé contre les coupures</li>
    </ul>
  </div>`;
  const css = `
  .bp-brand { cursor: pointer; }
  .bp-brand:hover b, .bp-brand:focus-visible b { text-decoration: underline; text-decoration-color: #e5203a; text-underline-offset: 4px; }
  .bp-back { position: fixed; inset: 0; z-index: 9999; background: rgba(3,4,10,.72); backdrop-filter: blur(6px);
    display: flex; align-items: center; justify-content: center; padding: 16px; }
  .bp-box { width: min(760px, 100%); max-height: 92vh; overflow: auto; background: #0d0f18; border: 1px solid rgba(255,255,255,.1);
    border-radius: 20px; padding: 20px; color: #f2f4f8; font-family: Outfit, system-ui, sans-serif; position: relative; }
  .bp-box h2 { margin: 0 0 14px; font-size: 22px; }
  .bp-close { position: absolute; top: 12px; right: 12px; width: 36px; height: 36px; border-radius: 18px; border: 0;
    background: rgba(255,255,255,.08); color: #fff; font-size: 18px; cursor: pointer; }
  .bp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
  .bp-plan { border-radius: 16px; padding: 16px 18px; background: rgba(18,20,28,.85); border: 1px solid rgba(255,255,255,.08); }
  .bp-prem { border-color: rgba(229,32,58,.6); background: linear-gradient(160deg, rgba(229,32,58,.16), rgba(18,20,28,.9)); }
  .bp-plan h3 { margin: 0 0 4px; font-size: 19px; }
  .bp-price { margin: 0 0 10px; color: #c9cede; font-size: 14px; }
  .bp-plus { margin: 0 0 6px; font-weight: 600; }
  .bp-plan ul { margin: 0; padding-left: 18px; line-height: 1.7; font-size: 14px; }
  .bp-foot { margin: 14px 0 0; font-size: 12px; color: #8b93a7; }
  .bp-foot a { color: #f2f4f8; }
  .bp-cta { display: inline-block; margin-top: 12px; padding: 10px 18px; border-radius: 22px; background: #e5203a; color: #fff;
    font-weight: 700; text-decoration: none; }`;

  function open() {
    const back = document.createElement("div");
    back.className = "bp-back";
    back.innerHTML = `<div class="bp-box" role="dialog" aria-modal="true" aria-label="Formules Binaire IPTV">
      <button class="bp-close" aria-label="Fermer">✕</button>
      <h2>Gratuit ou Premium ?</h2>
      <div class="bp-grid">${PLANS}</div>
      <a class="bp-cta" href="compte.html">Créer mon compte · 7 jours de Premium offerts</a>
      <p class="bp-foot">Sans engagement, résiliable à tout moment. Binaire IPTV est un lecteur : il ne fournit aucune chaîne ni aucun contenu. <a href="cgv.html">Conditions de vente</a></p>
    </div>`;
    const close = () => { back.remove(); document.removeEventListener("keydown", esc); };
    const esc = (e) => { if (e.key === "Escape") close(); };
    back.addEventListener("click", (e) => { if (e.target === back) close(); });
    back.querySelector(".bp-close").onclick = close;
    document.addEventListener("keydown", esc);
    document.body.appendChild(back);
    back.querySelector(".bp-close").focus();
  }

  function init() {
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    const h = [...document.querySelectorAll("header")].find((x) => /Binaire/.test(x.textContent));
    if (!h) return;
    h.classList.add("bp-brand");
    h.tabIndex = 0;
    h.setAttribute("role", "button");
    h.title = "Voir les formules Gratuit et Premium";
    h.addEventListener("click", open);
    h.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
