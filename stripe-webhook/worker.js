// Binaire IPTV — webhook Stripe → Firestore (Cloudflare Worker, gratuit).
// Secrets (jamais dans le code) : STRIPE_WEBHOOK_SECRET, FIREBASE_SERVICE_ACCOUNT (JSON).
const GRACE = 2 * 86400e3; // 2 jours de marge si Stripe réessaie un prélèvement
const KEEP = new Set(["founder", "lifetime"]); // jamais rétrogradés par Stripe

export default {
  async fetch(req, env) {
    if (req.method !== "POST") return new Response("Binaire IPTV · webhook Stripe OK", { status: 200 });
    if (new URL(req.url).pathname === "/play") {
      // Achat Google Play envoyé par l'appli : vérifié auprès de Google avant d'activer le Premium.
      try {
        const { uid, token } = await req.json();
        if (!uid || !token || typeof uid !== "string" || typeof token !== "string" || token.length > 2000) return new Response("bad request", { status: 400 });
        const fs = new Firestore(env);
        const res = await handlePlay(uid, token, fs, (t) => playGet(fs, t));
        return new Response(JSON.stringify(res), { status: res.ok ? 200 : 403, headers: { "content-type": "application/json" } });
      } catch (e) {
        console.log("erreur play", e.stack || e);
        return new Response("error", { status: 500 });
      }
    }
    const body = await req.text();
    if (!(await verify(body, req.headers.get("stripe-signature") || "", env.STRIPE_WEBHOOK_SECRET)))
      return new Response("bad signature", { status: 400 });
    const ev = JSON.parse(body);
    try {
      const fs = new Firestore(env);
      await handle(ev, fs);
      return new Response("ok");
    } catch (e) {
      console.log("erreur", ev.type, e.stack || e);
      return new Response("error", { status: 500 }); // Stripe réessaiera
    }
  },
};

export async function handle(ev, fs) {
  const o = ev.data.object;
  const when = (ev.created || Date.now() / 1000) * 1000;
  if (ev.type === "checkout.session.completed") {
    const uid = o.client_reference_id;
    if (!uid || o.mode !== "subscription") return;
    const yearly = (o.amount_total || 0) >= 1000;
    const email = o.customer_details?.email || "";
    await fs.set(`stripe/${o.customer}`, { uid, sub: o.subscription || "", email });
    await grant(fs, uid, yearly ? "yearly" : "monthly", Date.now() + (yearly ? 366 : 31) * 86400e3, o.customer);
    await logPayment(fs, `stripe_${ev.id}`, { at: when, uid, email, plan: yearly ? "yearly" : "monthly", kind: "new",
      amount: o.amount_total || 0, currency: o.currency || "eur", source: "stripe", ref: o.subscription || o.id || "" });
  } else if (ev.type === "invoice.paid") {
    const map = await fs.get(`stripe/${o.customer}`);
    if (!map?.uid) return; // premier paiement : géré par checkout.session.completed
    const line = (o.lines?.data || []).find(l => l.period?.end) || {};
    const start = (line.period?.start || 0) * 1000, end = (line.period?.end || 0) * 1000;
    if (!end) return;
    const plan = end - start > 40 * 86400e3 ? "yearly" : "monthly";
    await grant(fs, map.uid, plan, end, o.customer);
    // La 1re facture est déjà comptée par checkout.session.completed.
    if (o.billing_reason !== "subscription_create" && (o.amount_paid || 0) > 0)
      await logPayment(fs, `stripe_${ev.id}`, { at: when, uid: map.uid, email: map.email || o.customer_email || "", plan, kind: "renew",
        amount: o.amount_paid, currency: o.currency || "eur", source: "stripe", ref: o.id || "" });
  } else if (ev.type === "customer.subscription.deleted") {
    const map = await fs.get(`stripe/${o.customer}`);
    if (!map?.uid) return;
    await logPayment(fs, `stripe_${ev.id}`, { at: when, uid: map.uid, email: map.email || "", plan: "", kind: "cancel",
      amount: 0, currency: "eur", source: "stripe", ref: o.id || "" });
    const u = await fs.get(`users/${map.uid}`);
    if (!u || KEEP.has(u.plan) || u.planSource !== "stripe") return;
    const end = (o.ended_at || o.current_period_end || Date.now() / 1000) * 1000;
    await fs.set(`users/${map.uid}`, { planUntil: Math.min(u.planUntil || end, end + GRACE) });
  } else if (ev.type === "charge.refunded") {
    const map = await fs.get(`stripe/${o.customer}`);
    await logPayment(fs, `stripe_${ev.id}`, { at: when, uid: map?.uid || "", email: map?.email || o.billing_details?.email || "", plan: "",
      kind: "refund", amount: -(o.amount_refunded || 0), currency: o.currency || "eur", source: "stripe", ref: o.id || "" });
  }
}

/** Journal des achats (onglet « Achats » de l'admin). Id fixe : un événement renvoyé n'est compté qu'une fois. */
async function logPayment(fs, id, data, once = false) {
  const path = `payments/${id.replace(/[^\w.-]/g, "_")}`;
  if (once && (await fs.get(path))) return;
  await fs.set(path, data);
}

async function grant(fs, uid, plan, until, customer, source = "stripe", extra = {}) {
  const u = (await fs.get(`users/${uid}`)) || {};
  const ids = source === "stripe" ? { stripeCustomer: customer } : extra;
  if (KEEP.has(u.plan)) { await fs.set(`users/${uid}`, ids); return; }
  await fs.set(`users/${uid}`, {
    plan, planUntil: Math.max(u.planUntil || 0, until + GRACE), planSource: source,
    grantedAt: u.grantedAt && ["monthly", "yearly"].includes(u.plan) ? u.grantedAt : Date.now(),
    ...ids,
  });
}

// ---- Google Play ----
const PACKAGE = "com.binaire.iptv";
async function playGet(fs, token) {
  const r = await fetch(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/purchases/subscriptionsv2/tokens/${encodeURIComponent(token)}`,
    { headers: { authorization: "Bearer " + (await fs.token()) } });
  if (!r.ok) throw new Error("play " + r.status + " " + (await r.text()));
  return r.json();
}

export async function handlePlay(uid, token, fs, get) {
  const sub = await get(token);
  const owner = sub.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  if (owner !== uid) return { ok: false, reason: "compte" };
  const ACTIVE = ["SUBSCRIPTION_STATE_ACTIVE", "SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "SUBSCRIPTION_STATE_CANCELED"];
  const items = sub.lineItems || [];
  const expiry = Math.max(0, ...items.map((i) => Date.parse(i.expiryTime || "") || 0));
  if (!ACTIVE.includes(sub.subscriptionState) || expiry <= Date.now()) return { ok: false, reason: sub.subscriptionState || "inconnu" };
  const yearly = items.some((i) => i.offerDetails?.basePlanId === "annuel");
  await grant(fs, uid, yearly ? "yearly" : "monthly", expiry, "", "play", { playToken: token.slice(0, 1500) });
  // Une commande Google par période payée (GPA.xxxx, puis GPA.xxxx..0, ..1 pour les renouvellements) :
  // l'appli peut revérifier souvent, la ligne n'est écrite qu'une fois par commande.
  const order = sub.latestOrderId || items.map((i) => i.latestSuccessfulOrderId).find(Boolean);
  if (order) {
    const u = (await fs.get(`users/${uid}`)) || {};
    await logPayment(fs, `play_${order}`, { at: Date.parse(sub.startTime || "") && !/\.\.\d+$/.test(order) ? Date.parse(sub.startTime) : Date.now(),
      uid, email: u.email || "", plan: yearly ? "yearly" : "monthly", kind: /\.\.\d+$/.test(order) ? "renew" : "new",
      amount: yearly ? 2999 : 299, currency: "eur", source: "play", estimated: 1, ref: order,
      test: sub.testPurchase ? 1 : 0 }, true);
  }
  return { ok: true, plan: yearly ? "yearly" : "monthly", until: expiry };
}

// ---- Signature Stripe (HMAC-SHA256) ----
export async function verify(body, header, secret) {
  if (!secret) return false;
  const parts = Object.fromEntries(header.split(",").map(p => p.split("=")).filter(p => p.length === 2 && p[0] === "t"));
  const sigs = header.split(",").filter(p => p.startsWith("v1=")).map(p => p.slice(3));
  const t = parts.t;
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  return sigs.some(s => s.length === mac.length && eq(s, mac));
}
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const eq = (a, b) => { let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };

// ---- Firestore REST avec compte de service ----
export class Firestore {
  constructor(env) { this.env = env; this.sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); this.base = `https://firestore.googleapis.com/v1/projects/${env.PROJECT_ID}/databases/(default)/documents/`; }
  async token() {
    if (this.tok) return this.tok;
    const now = Math.floor(Date.now() / 1000);
    const b64 = s => btoa(s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const unsigned = b64(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64(JSON.stringify({
      iss: this.sa.client_email, scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
    const der = Uint8Array.from(atob(this.sa.private_key.replace(/-----[^-]+-----|\s/g, "")), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
    const jwt = unsigned + "." + b64(String.fromCharCode(...new Uint8Array(sig)));
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + jwt });
    const j = await r.json();
    if (!j.access_token) throw new Error("token Google: " + JSON.stringify(j));
    return (this.tok = j.access_token);
  }
  async get(path) {
    const r = await fetch(this.base + path, { headers: { authorization: "Bearer " + (await this.token()) } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("get " + path + " " + r.status + " " + (await r.text()));
    return decode((await r.json()).fields || {});
  }
  async set(path, data) {
    const mask = Object.keys(data).map(k => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&");
    const r = await fetch(this.base + path + "?" + mask, { method: "PATCH",
      headers: { authorization: "Bearer " + (await this.token()), "content-type": "application/json" },
      body: JSON.stringify({ fields: encode(data) }) });
    if (!r.ok) throw new Error("set " + path + " " + r.status + " " + (await r.text()));
  }
}
const encode = d => Object.fromEntries(Object.entries(d).map(([k, v]) => [k,
  typeof v === "number" ? { integerValue: String(Math.round(v)) } : { stringValue: String(v) }]));
const decode = f => Object.fromEntries(Object.entries(f).map(([k, v]) => [k,
  "integerValue" in v ? Number(v.integerValue) : "doubleValue" in v ? v.doubleValue :
  "stringValue" in v ? v.stringValue : "booleanValue" in v ? v.booleanValue : null]));
