# Binaire IPTV

**Simple. Numérique. Intuitif.** Lecteur IPTV pour Android TV, box Android, téléphones et PC Windows, compatible avec les abonnements **Xtream Codes**, **portail MAG (Stalker)** et **listes M3U**. L'appli ne fournit aucune chaîne : elle lit ton abonnement.

Édité par ML Digital — site et compte : <https://byredemptiion.github.io/binaire-iptv/>

## Ce que contient le dépôt

| Dossier | Contenu |
|---|---|
| `app/` | Appli Android (Kotlin, ExoPlayer/media3 + décodeur FFmpeg), deux versions : `direct` (site / Downloader, mises à jour intégrées) et `play` (Google Play) |
| `desktop/` | Appli Windows (Electron + mpv), réservée au Premium |
| `web/` | Site publié sur GitHub Pages : compte Binaire, activation des TV, abonnement, admin, pages légales |
| `firestore.rules` | Règles de sécurité du compte Binaire (Firebase / Firestore) |
| `stripe-webhook/` | Serveur de paiement Stripe (achats du site) |
| `tools/` | Faux portail MAG pour tester l'appli |

## Fonctionnalités

- Accueil en grandes tuiles : TV · FILMS · SÉRIES · RÉGLAGES ; appli en français, anglais, allemand, espagnol et italien
- **TV** : catégories, aperçu en direct, guide des programmes, favoris, ordre des chaînes à la main, chargement renforcé si le flux coupe
- **Films / Séries** : mosaïque, Reprendre, Ma liste, Ajoutés récemment, saisons, épisode suivant automatique
- **Compte Binaire** : abonnement IPTV saisi une fois, TV autorisées par QR code, profils (avatars, code parental, profil Enfant), synchronisation entre appareils
- **Multi-TV** : la même lecture sur plusieurs TV de la maison avec une seule connexion
- **Gratuit / Premium** : 1 profil en gratuit ; Premium (essai 7 jours) pour les profils multiples, la reprise, la synchro, Multi-TV, le chargement renforcé et l'appli PC

## Installer

- **Google Play** : « Binaire IPTV ».
- **TV / box hors Play** : `Binaire-IPTV.apk` dans la dernière [Release](../../releases/latest) (par exemple avec l'appli *Downloader*). Les mises à jour se font ensuite depuis l'appli.
- **Windows** : release [windows-latest](../../releases/tag/windows-latest).

## Publier une nouvelle version

- **Android** : change le numéro dans `version.txt` et pousse sur `main` : GitHub compile l'APK signé (site) et l'AAB (Play Store) et publie la release `vX.Y.Z`. L'AAB est ensuite envoyé à la main dans la Play Console. Une autre branche fait seulement une compilation de test, avec un essai sur émulateur (captures sur la branche `autotest-captures`).
- **Windows** : change `version` dans `desktop/package.json` et pousse sur `main` ; les branches `pc-*` compilent et testent sans publier.
- **Règles Firestore** : à publier dans la console Firebase (ou automatiquement si le secret `FIREBASE_TOKEN` est configuré).

La signature Android utilise les secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS` et `KEY_PASSWORD` (Settings → Secrets and variables → Actions). Garde la clé en lieu sûr : sans elle, impossible de mettre à jour une appli déjà installée.

## Licences

Police [Outfit](https://github.com/Outfitio/Outfit-Fonts) sous licence SIL Open Font License 1.1.
