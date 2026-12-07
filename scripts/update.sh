#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Pi Dashboard – Update-Skript
#
# Holt neue Versionen aus dem Git-Repository, installiert bei Bedarf geänderte
# Abhängigkeiten, startet den Dienst neu und prüft danach, ob das Dashboard
# wieder antwortet. Schlägt das fehl, wird automatisch auf die vorherige
# Version zurückgerollt.
#
# Aufruf:
#   sudo scripts/update.sh            # prüfen und ggf. aktualisieren
#   sudo scripts/update.sh --check    # nur prüfen, nichts ändern
#
# Läuft normalerweise automatisch über dashboard-update.timer (siehe
# scripts/install-autoupdate.sh). Als root gestartet, werden alle Git- und
# npm-Befehle als Besitzer des Projektordners (z.B. "pi") ausgeführt, damit
# keine root-eigenen Dateien im Projekt entstehen.
#
# Exit-Codes: 0 = aktuell bzw. erfolgreich aktualisiert,
#             1 = Fehler, 2 = lokale Änderungen verhindern das Update,
#             3 = Update fehlgeschlagen und zurückgerollt
# ---------------------------------------------------------------------------
set -uo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="${DASHBOARD_SERVICE:-dashboard}"
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1

cd "$APP_DIR" || exit 1

OWNER="$(stat -c %U "$APP_DIR" 2>/dev/null || stat -f %Su "$APP_DIR")"
LOG_FILE="$APP_DIR/cache/update.log"

# Befehl als Besitzer des Projektordners ausführen (nur nötig, wenn root)
as_owner() {
  if [ "$(id -u)" -eq 0 ] && [ "$OWNER" != "root" ]; then
    sudo -u "$OWNER" -H -- "$@"
  else
    "$@"
  fi
}

as_owner mkdir -p "$APP_DIR/cache"
log() {
  local line
  line="$(date '+%Y-%m-%d %H:%M:%S') $*"
  echo "$line"
  echo "$line" | as_owner tee -a "$LOG_FILE" > /dev/null
}

# Log-Datei klein halten (letzte 500 Zeilen)
if [ -f "$LOG_FILE" ] && [ "$(wc -l < "$LOG_FILE")" -gt 1000 ]; then
  as_owner sh -c "tail -n 500 '$LOG_FILE' > '$LOG_FILE.tmp' && mv '$LOG_FILE.tmp' '$LOG_FILE'"
fi

git_() { as_owner git -C "$APP_DIR" "$@"; }

deps_install() {
  if [ -f "$APP_DIR/package-lock.json" ]; then
    as_owner npm ci --omit=dev --no-audit --no-fund
  else
    as_owner npm install --omit=dev --no-audit --no-fund
  fi
}

restart_service() {
  if [ "$(id -u)" -eq 0 ]; then
    systemctl restart "$SERVICE"
  elif sudo -n systemctl restart "$SERVICE" 2>/dev/null; then
    :
  else
    log "Hinweis: Dienst konnte nicht neu gestartet werden (keine root-Rechte). Bitte 'sudo systemctl restart $SERVICE' ausführen."
    return 1
  fi
}

# Wartet bis zu 45 s darauf, dass das Dashboard wieder antwortet – und zwar
# mit genau der neuen Version (nicht etwa ein noch laufender alter Prozess).
health_check() {
  local port expected body
  port="$(node -e "try{console.log(require('./config.json').port||3000)}catch(e){console.log(3000)}" 2>/dev/null)"
  expected="$(node -p "require('./package.json').version" 2>/dev/null)+$(git_ rev-parse --short HEAD)"
  for _ in $(seq 1 45); do
    body="$(curl -fsS "http://127.0.0.1:${port:-3000}/api/client-config" 2>/dev/null || true)"
    if [[ "$body" == *"\"build\":\"$expected\""* ]]; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# Der eigentliche Ablauf steckt in main(): Bash liest die Funktion komplett
# ein, bevor sie läuft. So stört es nicht, wenn "git merge" dieses Skript
# während des Laufs durch eine neue Version ersetzt.
main() {
  # ---------- Auf neue Version prüfen ----------
  if ! git_ fetch --quiet --prune origin; then
    log "Fehler: 'git fetch' fehlgeschlagen (keine Internetverbindung?)."
    exit 1
  fi

  UPSTREAM="$(git_ rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"
  if [ -z "$UPSTREAM" ]; then
    log "Fehler: Der aktuelle Branch hat keinen Upstream-Branch – Update nicht möglich."
    exit 1
  fi

  LOCAL="$(git_ rev-parse HEAD)"
  REMOTE="$(git_ rev-parse '@{u}')"

  if [ "$LOCAL" = "$REMOTE" ]; then
    echo "Bereits aktuell ($(git_ rev-parse --short HEAD))."
    exit 0
  fi

  if ! git_ merge-base --is-ancestor HEAD '@{u}'; then
    log "Fehler: Lokaler Stand weicht von $UPSTREAM ab (eigene Commits?). Bitte manuell prüfen: git status / git log."
    exit 1
  fi

  BEHIND="$(git_ rev-list --count HEAD..'@{u}')"
  log "Neue Version verfügbar: $BEHIND neue(r) Commit(s) auf $UPSTREAM:"
  git_ log --oneline --no-decorate HEAD..'@{u}' | while read -r l; do log "  $l"; done

  if [ "$CHECK_ONLY" -eq 1 ]; then
    exit 0
  fi

  if ! git_ diff --quiet || ! git_ diff --cached --quiet; then
    log "Abbruch: Es gibt lokale Änderungen an versionierten Dateien:"
    git_ status --short --untracked-files=no | while read -r l; do log "  $l"; done
    log "Bitte sichern/zurücksetzen (z.B. 'git stash'), danach erneut ausführen."
    exit 2
  fi

  # ---------- Aktualisieren ----------
  OLD="$LOCAL"
  log "Aktualisiere $(git_ rev-parse --short "$OLD") -> $(git_ rev-parse --short "$REMOTE") ..."
  if ! git_ merge --ff-only --quiet '@{u}'; then
    log "Fehler: 'git merge --ff-only' fehlgeschlagen."
    exit 1
  fi

  DEPS_CHANGED=0
  if git_ diff --name-only "$OLD" HEAD | grep -qE '^(package\.json|package-lock\.json)$'; then
    DEPS_CHANGED=1
  fi

  rollback() {
    log "Rolle zurück auf $(git_ rev-parse --short "$OLD") ..."
    git_ reset --quiet --hard "$OLD"
    [ "$DEPS_CHANGED" -eq 1 ] && deps_install > /dev/null 2>&1
    restart_service
    log "Zurückgerollt. Das Dashboard läuft wieder mit der vorherigen Version."
    exit 3
  }

  if [ "$DEPS_CHANGED" -eq 1 ]; then
    log "Abhängigkeiten haben sich geändert – installiere ..."
    if ! deps_install; then
      log "Fehler: npm-Installation fehlgeschlagen."
      rollback
    fi
  fi

  if ! as_owner node --check server.js; then
    log "Fehler: server.js der neuen Version ist fehlerhaft."
    rollback
  fi

  if ! restart_service; then
    exit 0
  fi

  if health_check; then
    log "Update erfolgreich – läuft jetzt mit $(git_ rev-parse --short HEAD)."
    exit 0
  fi

  log "Fehler: Dashboard antwortet nach dem Update nicht."
  rollback
}

main "$@"
exit $?
