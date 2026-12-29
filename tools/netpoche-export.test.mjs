import assert from "node:assert/strict";
import { toNetPocheCsv, centsToFr, parisDate } from "../web/netpoche-export.js";
const P = [
  { id: "stripe_evt_1", at: Date.UTC(2026, 11, 31, 23, 30), uid: "u1", email: "", plan: "monthly", kind: "new", amount: 299, currency: "eur", source: "stripe", ref: "sub_1" },
  { id: "play_GPA.1..0", at: Date.UTC(2026, 11, 5), uid: "u2", email: "b@exemple.fr", plan: "yearly", kind: "renew", amount: 2999, source: "play", estimated: 1, ref: "GPA.1..0" },
  { id: "stripe_evt_2", at: Date.UTC(2026, 11, 6), uid: "u1", kind: "refund", amount: -299, source: "stripe", ref: "ch_1" },
  { id: "stripe_evt_3", at: Date.UTC(2026, 11, 7), uid: "u1", kind: "cancel", amount: 0, source: "stripe" },
  { id: "play_GPA.2", at: Date.UTC(2026, 11, 8), uid: "u3", kind: "new", amount: 299, source: "play", test: 1 },
  { id: "stripe_evt_4", at: Date.UTC(2026, 11, 9), uid: "u4", email: "=HACK;\"x\"", plan: "monthly", kind: "new", amount: 5, source: "stripe" },
];
const { csv, count } = toNetPocheCsv(P, [{ uid: "u1", email: "a@exemple.fr" }]);

assert.equal(count, 4);
assert.ok(csv.startsWith("\uFEFFreference;date;"));
assert.ok(csv.includes("binaire-stripe_evt_1;2027-01-01;site_stripe;nouvel_abonnement;mensuel;a@exemple.fr;2,99;non;EUR;sub_1"));
assert.ok(csv.includes(";google_play;renouvellement;annuel;b@exemple.fr;29,99;oui;EUR;"));
assert.ok(csv.includes(";remboursement;;a@exemple.fr;-2,99;"));
assert.ok(csv.includes(`"'=HACK;""x"""`));
assert.ok(!csv.includes("evt_3") && !csv.includes("GPA.2"));
assert.equal(centsToFr(5), "0,05"); assert.equal(centsToFr(-100000), "-1000,00");
assert.equal(parisDate(Date.UTC(2026, 5, 30, 22, 30)), "2026-07-01");
console.log("OK");
