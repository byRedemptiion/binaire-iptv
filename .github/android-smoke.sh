#!/usr/bin/env bash
# Essai de la version du site (APK de la CI) sur un émulateur Android — branches d'essai seulement.
# Vérifie que l'appli s'installe, démarre et s'ouvre sans planter (code optimisé par R8),
# dans deux langues, et garde captures + textes affichés dans smoke-out/.
set -u
PKG=com.binaire.iptv
OUT=smoke-out
mkdir -p "$OUT"
fail=0
log() { echo "== $*"; }

ui() { # écran actuel : textes visibles dans $OUT/$1.txt
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
  adb pull /sdcard/ui.xml "$OUT/ui.xml" >/dev/null 2>&1 || return 0
  python3 - "$OUT/ui.xml" > "$OUT/$1.txt" <<'EOF'
import sys, xml.etree.ElementTree as ET
try:
    root = ET.parse(sys.argv[1]).getroot()
except Exception:
    sys.exit(0)
for n in root.iter("node"):
    for k in ("text", "content-desc"):
        v = (n.get(k) or "").strip()
        if v:
            print(v.replace("\n", " / "))
EOF
}

tap() { # touche l'élément dont le texte vaut (ou commence par) l'un des arguments
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
  adb pull /sdcard/ui.xml "$OUT/ui.xml" >/dev/null 2>&1 || return 1
  local xy
  xy=$(python3 - "$OUT/ui.xml" "$@" <<'EOF'
import re, sys, xml.etree.ElementTree as ET
root = ET.parse(sys.argv[1]).getroot()
wanted = [w.lower() for w in sys.argv[2:]]
nodes = list(root.iter("node"))
for exact in (True, False):
    for w in wanted:
        for n in nodes:
            t = (n.get("text") or n.get("content-desc") or "").strip().lower()
            if t and (t == w if exact else t.startswith(w)):
                a, b, c, d = map(int, re.findall(r"\d+", n.get("bounds")))
                print((a + c) // 2, (b + d) // 2)
                sys.exit(0)
EOF
)
  [ -n "$xy" ] || { echo "   (introuvable : $*)"; return 1; }
  # shellcheck disable=SC2086
  adb shell input tap $xy
}

shot() { adb exec-out screencap -p > "$OUT/$1.png"; ui "$1"; }

crashed() {
  adb logcat -d -b crash > "$OUT/crash.txt" 2>/dev/null
  grep -q "$PKG" "$OUT/crash.txt"
}

check() { # $1 = étape
  if crashed; then
    echo "::error::Plantage de l'appli pendant : $1"; sed -n '1,60p' "$OUT/crash.txt"; fail=1; return 1
  fi
  if [ -z "$(adb shell pidof $PKG | tr -d '\r')" ]; then
    echo "::error::L'appli n'est plus lancée après : $1"; fail=1; return 1
  fi
  log "OK : $1"
}

set_lang() { # langue de l'appli : par appli (Android 13+) sinon langue du système (émulateur root)
  if [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" -ge 33 ]; then
    adb shell cmd locale set-app-locales $PKG --locales "$1"
  else
    local tag; tag=$([ "$1" = fr ] && echo fr-FR || echo en-US)
    [ "$(adb shell getprop persist.sys.locale | tr -d '\r')" = "$tag" ] && return 0
    adb root >/dev/null 2>&1; sleep 2
    adb shell "setprop persist.sys.locale $tag; setprop ctl.restart zygote"
    sleep 5; adb wait-for-device
    until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
    sleep 8
  fi
}

log "Installation (processeurs de l'émulateur : $(adb shell getprop ro.product.cpu.abilist | tr -d '\r'))"
adb install -r Binaire-IPTV.apk || { echo "::error::Installation impossible"; exit 1; }
adb shell pm dump $PKG | grep -m1 -i "primaryCpuAbi" || true

for lang in en fr; do
  log "Langue : $lang"
  adb shell am force-stop $PKG
  set_lang $lang || true
  adb logcat -c; adb logcat -b crash -c
  adb shell am start -W -n $PKG/.SplashActivity >/dev/null
  sleep 12
  shot "$lang-1-demarrage"; check "$lang : démarrage" || continue

  if tap "Explore the app" "Découvrir l'appli" "Later" "Plus tard"; then
    sleep 8; shot "$lang-2-premier-lancement"; check "$lang : mode découverte" || continue
    # Premier lancement : affichage des listes → doublons regroupés → qualité → catégories adultes.
    if tap "Group duplicates" "Regrouper les doublons"; then
      sleep 2; shot "$lang-2b-qualite"
      tap "Automatic" "Automatique" && sleep 2
      tap "Hide them" "Les masquer" && sleep 4
    fi
    shot "$lang-2c-accueil"; check "$lang : accueil" || continue
    for t in "TV" "FILMS" "MOVIES" "SÉRIES" "SERIES"; do
      if tap "$t"; then
        sleep 6; shot "$lang-3-$t"; check "$lang : écran $t" || break
        if [ "$t" = FILMS ] || [ "$t" = MOVIES ]; then
          if tap "▦ Mosa"; then
            sleep 4; shot "$lang-3b-mosaique"; check "$lang : mosaïque" || break
            tap "▦ Quitter" "▦ Leave" && sleep 3
          fi
        fi
        adb shell input keyevent KEYCODE_BACK; sleep 3
      fi
    done
    if tap "Settings" "Réglages" "Paramètres"; then
      sleep 5; shot "$lang-4-reglages"; check "$lang : réglages"
      adb shell input keyevent KEYCODE_BACK; sleep 2
    fi
  fi
done

adb logcat -d > "$OUT/logcat.txt" 2>/dev/null
rm -f "$OUT/ui.xml"
ls -la "$OUT"
exit $fail
