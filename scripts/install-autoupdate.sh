#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Richtet die automatischen Updates für das Pi Dashboard ein (einmalig):
#
#   sudo scripts/install-autoupdate.sh
#
# - installiert dashboard-update.service + dashboard-update.timer
#   (sucht jede Nacht nach einer neuen Version und spielt sie ein)
# - richtet den Dashboard-Dienst selbst ein, falls noch nicht vorhanden
# - erlaubt dem Dashboard-Nutzer per sudoers-Regel genau einen Befehl:
#   das Update anzustoßen ("Jetzt aktualisieren" auf der Einstellungsseite)
#
# Abschalten: sudo systemctl disable --now dashboard-update.timer
# ---------------------------------------------------------------------------
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Bitte mit sudo ausführen: sudo $0" >&2
  exit 1
fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OWNER="$(stat -c %U "$APP_DIR")"
SYSTEMCTL="$(command -v systemctl)"
NODE="$(command -v node || echo /usr/bin/node)"
UNIT_DIR=/etc/systemd/system

echo "Projektordner: $APP_DIR (Besitzer: $OWNER)"

chmod +x "$APP_DIR/scripts/update.sh"

# Dashboard-Dienst einrichten, falls noch nicht geschehen
if [ ! -f "$UNIT_DIR/dashboard.service" ]; then
  echo "Installiere dashboard.service ..."
  sed -e "s#^WorkingDirectory=.*#WorkingDirectory=$APP_DIR#" \
      -e "s#^ExecStart=.*#ExecStart=$NODE server.js#" \
      -e "s#^User=.*#User=$OWNER#" \
      "$APP_DIR/dashboard.service" > "$UNIT_DIR/dashboard.service"
  systemctl daemon-reload
  systemctl enable --now dashboard.service
fi

echo "Installiere dashboard-update.service und dashboard-update.timer ..."
sed -e "s#^ExecStart=.*#ExecStart=$APP_DIR/scripts/update.sh#" \
    "$APP_DIR/dashboard-update.service" > "$UNIT_DIR/dashboard-update.service"
cp "$APP_DIR/dashboard-update.timer" "$UNIT_DIR/dashboard-update.timer"

echo "Erlaube '$OWNER', das Update über die Einstellungsseite anzustoßen ..."
SUDOERS_TMP="$(mktemp)"
cat > "$SUDOERS_TMP" <<EOF
# Pi Dashboard: Update über die Einstellungsseite anstoßen (nur dieser Befehl)
$OWNER ALL=(root) NOPASSWD: $SYSTEMCTL start --no-block dashboard-update.service
EOF
if visudo -cf "$SUDOERS_TMP" > /dev/null; then
  install -m 0440 "$SUDOERS_TMP" /etc/sudoers.d/pi-dashboard
else
  echo "Warnung: sudoers-Regel ungültig, wird übersprungen." >&2
fi
rm -f "$SUDOERS_TMP"

systemctl daemon-reload
systemctl enable --now dashboard-update.timer

echo
echo "Fertig. Nächster automatischer Update-Lauf:"
systemctl list-timers dashboard-update.timer --no-pager | sed -n 2p
echo
echo "Sofort aktualisieren:  sudo systemctl start dashboard-update.service"
echo "Protokoll ansehen:     journalctl -u dashboard-update -n 50"
