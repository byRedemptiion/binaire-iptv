// Export des achats Binaire vers NetPoche (format « encaissements », version 1).
// Fichier CSV UTF-8 avec BOM, séparateur « ; », virgule décimale : il s'ouvre aussi tel quel dans Excel.
// Chaque ligne porte une référence stable : NetPoche ignore celles déjà importées, on peut donc
// exporter tout l'historique à chaque fois sans créer de doublon.

export const NETPOCHE_COLUMNS = [
  "reference", "date", "source", "type", "formule", "compte",
  "montant_eur", "montant_estime", "devise", "ref_plateforme"
];

const TYPES = { new: "nouvel_abonnement", renew: "renouvellement", refund: "remboursement" };
const SOURCES = { stripe: "site_stripe", play: "google_play" };
const PLANS = { monthly: "mensuel", yearly: "annuel" };

// Date du jour en heure de Paris, au format AAAA-MM-JJ.
export function parisDate(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

// Centimes entiers → « 12,34 » (jamais de calcul en flottant sur l'argent).
export function centsToFr(c) {
  const n = Math.round(Number(c) || 0);
  const abs = Math.abs(n);
  return `${n < 0 ? "-" : ""}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, "0")}`;
}

// Champ texte : neutralise les formules de tableur et met entre guillemets si besoin.
function text(v) {
  let s = String(v ?? "").replace(/[\r\n]+/g, " ");
  if (/^[=+\-@\t]/.test(s)) s = "'" + s;
  return /[;"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Lignes retenues : vrais encaissements seulement (ni achats de test, ni résiliations à 0 €).
export function exportableRows(payments, users = []) {
  const emails = new Map(users.map((u) => [u.uid, u.email]));
  return payments
    .filter((p) => !p.test && TYPES[p.kind] && SOURCES[p.source] && Number(p.amount))
    .sort((a, b) => (a.at || 0) - (b.at || 0) || String(a.id).localeCompare(String(b.id)))
    .map((p) => ({
      reference: "binaire-" + p.id,
      date: parisDate(p.at || 0),
      source: SOURCES[p.source],
      type: TYPES[p.kind],
      formule: PLANS[p.plan] || "",
      compte: emails.get(p.uid) || p.email || "",
      montant_eur: centsToFr(p.amount),
      montant_estime: p.estimated ? "oui" : "non",
      devise: String(p.currency || "eur").toUpperCase(),
      ref_plateforme: p.ref || ""
    }));
}

export function toNetPocheCsv(payments, users = []) {
  const rows = exportableRows(payments, users);
  const lines = [NETPOCHE_COLUMNS.join(";")].concat(rows.map((r) =>
    NETPOCHE_COLUMNS.map((c) => (c === "montant_eur" ? r[c] : text(r[c]))).join(";")));
  return { csv: "\uFEFF" + lines.join("\r\n") + "\r\n", count: rows.length };
}
