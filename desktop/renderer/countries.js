// Pays / langues des catégories (même détection que l'appli Android, Library.detectCountry).
export const UNKNOWN = "??";

export const COUNTRY_NAMES = {
  FR: "France", BE: "Belgique", CH: "Suisse", CA: "Canada / Québec", LU: "Luxembourg",
  UK: "Royaume-Uni", IE: "Irlande", US: "États-Unis", EN: "Anglais", AU: "Australie",
  ES: "Espagne", IT: "Italie", DE: "Allemagne", AT: "Autriche", PT: "Portugal",
  BR: "Brésil", NL: "Pays-Bas", PL: "Pologne", RO: "Roumanie", GR: "Grèce",
  TR: "Turquie", RU: "Russie", UA: "Ukraine", AL: "Albanie", EXYU: "Ex-Yougoslavie",
  AR: "Pays arabes", MA: "Maroc", DZ: "Algérie", TN: "Tunisie", EG: "Égypte",
  AF: "Afrique", IN: "Inde", PK: "Pakistan", IR: "Iran", KU: "Kurde",
  CN: "Chine", JP: "Japon", KR: "Corée", SE: "Suède", NO: "Norvège",
  DK: "Danemark", FI: "Finlande", HU: "Hongrie", CZ: "Tchéquie", SK: "Slovaquie",
  BG: "Bulgarie", HR: "Croatie", RS: "Serbie", LAT: "Amérique latine", MX: "Mexique",
  CARIB: "Caraïbes", IL: "Israël", AM: "Arménie", VN: "Vietnam", TH: "Thaïlande",
  PH: "Philippines", [UNKNOWN]: "Autres / sans pays"
};

const ALIASES = {
  GB: "UK", USA: "US", QC: "CA", AFR: "AF", ARA: "AR", ARB: "AR", ENG: "EN",
  FRA: "FR", ESP: "ES", ITA: "IT", GER: "DE", DEU: "DE", POR: "PT", BRA: "BR",
  TUR: "TR", NED: "NL", POL: "PL", ALB: "AL", "EX-YU": "EXYU", YU: "EXYU",
  LATAM: "LAT", LATINO: "LAT", IND: "IN"
};

const COUNTRY_WORDS = {
  FRANCE: "FR", FRENCH: "FR", BELGIQUE: "BE", BELGIUM: "BE", SUISSE: "CH",
  SWITZERLAND: "CH", QUEBEC: "CA", CANADA: "CA", USA: "US", ARABIC: "AR", ARAB: "AR",
  ARABE: "AR", SPAIN: "ES", ESPANA: "ES", ITALY: "IT", ITALIA: "IT", GERMANY: "DE",
  DEUTSCHLAND: "DE", PORTUGAL: "PT", AFRICA: "AF", AFRIQUE: "AF", TURKEY: "TR",
  TURKIYE: "TR", MAROC: "MA", MOROCCO: "MA", ALGERIE: "DZ", ALGERIA: "DZ",
  TUNISIE: "TN", TUNISIA: "TN", BRAZIL: "BR", BRASIL: "BR", NETHERLANDS: "NL",
  HOLLAND: "NL", POLAND: "PL", POLSKA: "PL", INDIA: "IN", LATINO: "LAT"
};

// Préfixes qui ne sont pas des pays.
const NOT_COUNTRY = new Set([
  "VIP", "HD", "FHD", "UHD", "SD", "TV", "VOD", "PPV", "ALL", "TOP", "HOT", "XXX", "NEW", "MY", "THE",
  "LA", "LE", "LES", "UN", "UNE", "DES", "BEIN", "RMC", "BFM", "TF", "M6", "W9", "LCI", "TMC", "CNN",
  "BBC", "HBO", "MBC", "OSN", "ART", "ESPN", "FOX", "SKY", "NBA", "NFL", "NHL", "MLB", "UFC", "WWE",
  "MOVIE", "MOVIES", "FILM", "FILMS", "KIDS", "NEWS", "SPORT", "LIVE", "EPL", "DAZN", "MAX", "PLUS", "CINE"
]);

const PREFIX = /^[\s|[({]*([A-Za-z]{2,5}(?:-[A-Za-z]{2})?)\s*([|:\])}\-–—»>#/•●▶★✦◉]+|\s)/;
const WORD_SPLIT = /[\s|:\-]+/;
const stripAccents = (s) => s.normalize("NFD").replace(/\p{Mn}+/gu, "");

/** Code pays d'un nom de catégorie, UNKNOWN si introuvable. */
export function detectCountry(raw) {
  const s = String(raw || "").trim();
  // Drapeau emoji (deux « indicateurs régionaux »).
  const cps = [...s].slice(0, 2).map((c) => c.codePointAt(0));
  if (cps.length === 2 && cps.every((c) => c >= 0x1F1E6 && c <= 0x1F1FF)) {
    const code = String.fromCharCode(65 + cps[0] - 0x1F1E6, 65 + cps[1] - 0x1F1E6);
    return ALIASES[code] || code;
  }
  const m = PREFIX.exec(s);
  if (m) {
    const token = m[1].toUpperCase();
    const sep = m[2];
    const code = ALIASES[token] || token;
    if (COUNTRY_NAMES[code]) return code;
    if (sep.trim() && !NOT_COUNTRY.has(token) && token.length <= 4 && /^[A-Z-]+$/.test(m[1])) return code;
  }
  const first = s.split(WORD_SPLIT).find((w) => w.trim());
  if (first) { const c = COUNTRY_WORDS[stripAccents(first).toUpperCase()]; if (c) return c; }
  return UNKNOWN;
}

export const countryName = (code) => COUNTRY_NAMES[code] || code;

// Choix enregistré sur ce PC : liste de codes à garder (vide = tout).
export function keptCountries() {
  try { const a = JSON.parse(localStorage.getItem("countries") || "[]"); return Array.isArray(a) ? new Set(a.map(String)) : new Set(); } catch (e) { return new Set(); }
}
export function setKeptCountries(set) { localStorage.setItem("countries", JSON.stringify([...set].sort())); }
export function countryAllowed(name, kept = keptCountries()) { return !kept.size || kept.has(detectCountry(name)); }
