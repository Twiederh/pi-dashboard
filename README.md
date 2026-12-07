# Pi Dashboard

Ein einfaches, selbst gehostetes Dashboard im Stil von DAKboard – läuft komplett
lokal auf deinem Raspberry Pi. Zeigt:

- Termine der **nächsten 4 Wochen** aus **zwei (oder mehr) iCal-Kalendern**
  (Termine mit Uhrzeit zeigen ihre **Anfangszeit**, z.B. „14:30 Zahnarzt“)
  sowie optional **Home-Assistant-Kalender-Entities** (z.B. der Integration
  "Waste Collection Schedule" für Müllabfuhrtermine)
- **Müllkalender** als Text (z.B. "Nächste Abfuhr: Gelber Sack") direkt
  unter den Terminen, gespeist aus einem Home-Assistant-Sensor
- **Hintergrundbilder** aus **vier geteilten iCloud-Alben**, die automatisch
  je nach Jahreszeit gewechselt werden, lokal zwischengespeichert (jedes
  Foto wird nur einmal heruntergeladen)
- **Nachrichten** aus einem **RSS-Feed** (rotierende Schlagzeile)
- **Wetter** (aktuell + 5-Tage-Vorschau, über Open-Meteo, kein API-Key nötig)
- **Sensoren aus Home Assistant**, z.B. Außentemperatur und Luftfeuchtigkeit

Aufbau: ein kleiner Node.js-Server holt alle Daten (umgeht dabei CORS-Probleme
und hält deinen Home-Assistant-Token vom Browser fern) und liefert eine
Web-Seite aus, die du im Kiosk-Modus in Chromium anzeigst.

## 1. Voraussetzungen

- Raspberry Pi mit Raspberry Pi OS (Desktop-Version, für den Kiosk-Modus)
- Node.js Version 18 oder neuer

Node installieren, falls noch nicht vorhanden:

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # sollte v18 oder höher zeigen
```

## 2. Installation

**Variante A: Vom Git-Repository klonen (empfohlen)**

Git ist auf Raspberry Pi OS normalerweise bereits vorinstalliert (prüfbar mit
`git --version`; falls nicht: `sudo apt-get install -y git`).

```bash
cd /home/pi
git clone https://github.com/Twiederh/pi-dashboard.git
cd pi-dashboard
npm ci --omit=dev
cp config.example.json config.json
nano config.json
```

Der Vorteil gegenüber dem manuellen Kopieren: spätere Updates lassen sich
danach automatisch einspielen (siehe Abschnitt 2a).

**Variante B: Projektordner manuell kopieren**

Falls der Pi keinen Internetzugang hat oder kein Git verwendet werden soll,
den Projektordner stattdessen z.B. per `scp` oder USB-Stick nach
`/home/pi/pi-dashboard` kopieren, dann:

```bash
cd /home/pi/pi-dashboard
npm ci --omit=dev
cp config.example.json config.json
nano config.json
```

## 2a. Updates (bei Installation per Git)

### Automatische Updates einrichten (empfohlen, einmalig)

```bash
cd /home/pi/pi-dashboard
git pull                              # nur beim allerersten Mal nötig
npm ci --omit=dev                     # nur beim allerersten Mal nötig
sudo scripts/install-autoupdate.sh
```

Das Skript richtet ein:

- **`dashboard-update.timer`**: sucht jede Nacht um ca. 03:30 Uhr nach einer
  neuen Version im Git-Repository (verpasste Läufe werden nach dem Einschalten
  nachgeholt).
- **`dashboard-update.service`** bzw. `scripts/update.sh`: spielt eine neue
  Version ein – Git fast-forward, `npm ci` nur wenn sich `package.json`/
  `package-lock.json` geändert haben, Dienst-Neustart und anschließender
  **Health-Check**. Antwortet das Dashboard danach nicht, wird **automatisch
  auf die vorherige Version zurückgerollt**.
- Den Dienst `dashboard.service`, falls er noch nicht installiert ist.
- Eine eng begrenzte sudoers-Regel (`/etc/sudoers.d/pi-dashboard`), mit der
  der Dashboard-Nutzer genau einen Befehl darf: das Update anstoßen. Damit
  funktioniert der Button **„Jetzt aktualisieren“** auf der
  Einstellungsseite.

Der Kiosk-Browser lädt die Seite nach einem Update **von selbst neu**
(das Dashboard prüft alle 2 Minuten, ob auf dem Server eine neue Version
läuft) – am Pi muss also nichts mehr angefasst werden.

Nützliche Befehle:

```bash
sudo systemctl start dashboard-update.service    # sofort aktualisieren
scripts/update.sh --check                        # nur prüfen, nichts ändern
journalctl -u dashboard-update -n 50             # Protokoll
systemctl list-timers dashboard-update.timer     # nächster Lauf
sudo systemctl disable --now dashboard-update.timer   # Automatik abschalten
```

Die Uhrzeit lässt sich in `dashboard-update.timer` (`OnCalendar=`) ändern;
danach `sudo scripts/install-autoupdate.sh` erneut ausführen.

Auf der Einstellungsseite (Abschnitt **Version & Updates**) sieht man die
installierte Version, ob eine neue verfügbar ist (inkl. Liste der
Änderungen) und das Update-Protokoll.

**Lokale Änderungen:** `config.json` ist per `.gitignore` ausgenommen und
bleibt bei Updates unangetastet. Wurden dagegen versionierte Dateien auf dem
Pi direkt bearbeitet (z.B. `public/js/app.js`), bricht das Update bewusst ab,
statt sie zu überschreiben – im Protokoll steht dann, welche Dateien
betroffen sind (`git status`; Änderungen z.B. mit `git stash` sichern).

### Manuell aktualisieren

```bash
cd /home/pi/pi-dashboard
git pull
npm ci --omit=dev
sudo systemctl restart dashboard
```

Läuft das Dashboard nicht als systemd-Dienst, stattdessen den manuell
laufenden `npm start`-Prozess beenden und neu starten.

## 3. Konfiguration (`config.json`)

**Kalender** – `calendars`: Für jeden Kalender die öffentliche `.ics`-URL
eintragen.
- Google Kalender: Kalendereinstellungen → "Geheime Adresse im iCal-Format"
- Apple/iCloud Kalender: Kalender öffentlich freigeben, die Link-Adresse
  (beginnt mit `webcal://`) verwenden, aber `webcal://` durch `https://`
  ersetzen
- Outlook: "Kalender veröffentlichen" → ICS-Link

**Fotos** – `icloudAlbums`: vier Alben, eines pro Jahreszeit
(`spring`, `summer`, `autumn`, `winter`). Das Dashboard schaltet automatisch
anhand des aktuellen Datums um (März–Mai = Frühling, Juni–August = Sommer,
September–November = Herbst, Dezember–Februar = Winter) – keine manuelle
Aktion nötig. Für jedes Album in der Fotos-App (iPhone/Mac) ein Album
anlegen, "Für Mich freigeben" aktivieren, "Öffentliche Website" einschalten
und den Link kopieren (Format `https://www.icloud.com/sharedalbum/#XXXXX`)
und bei der jeweiligen Jahreszeit eintragen. Reicht ein einziges Album für
alle Jahreszeiten, kann stattdessen weiterhin das ältere Feld `icloudAlbum`
(mit nur einer `shareUrl`) verwendet werden – `icloudAlbums` hat dann
Vorrang, sobald es ausgefüllt ist.

Diese Anbindung nutzt die inoffizielle, aber seit Jahren stabile
"Shared Streams"-Schnittstelle, die auch die iCloud-Webansicht selbst
verwendet.

**Lokaler Foto-Cache:** Jedes Foto wird beim ersten Abruf einmalig unter
`cache/photos/` auf dem Pi gespeichert und danach von dort ausgeliefert
(`/photos-cache/...`), statt bei jeder Anzeige erneut von Apples Servern
heruntergeladen zu werden. Beim regelmäßigen Neuladen der Albumliste
(gesteuert über `refreshMinutes`) werden nur wirklich neue Fotos
nachgeladen. Der Ordner wächst mit der Zeit an (bei z.B. 125 Fotos in
üblicher Auflösung ein niedriger dreistelliger MB-Bereich) – er kann
jederzeit gefahrlos gelöscht werden (`rm -rf cache/photos`), er wird beim
nächsten Abruf automatisch neu befüllt.

**News** – `rss.url`: beliebiger RSS-Feed, z.B. von einer Nachrichtenseite
deiner Wahl.

**Wetter** – `weather.latitude` / `longitude`: Koordinaten deines Standorts
(z.B. von Google Maps abgelesen).

**Home Assistant** – `homeAssistant`:
- `baseUrl`: Adresse deiner Home-Assistant-Instanz, z.B.
  `http://homeassistant.local:8123`
- `token`: Long-Lived Access Token. Erzeugen unter Home Assistant →
  Profil (Benutzername unten links) → ganz nach unten scrollen →
  "Langlebige Zugriffstoken" → "Token erstellen"
- `sensors`: Liste der Entity-IDs, die angezeigt werden sollen (z.B.
  `sensor.aussentemperatur`). Die Entity-ID findest du in Home Assistant
  unter Einstellungen → Geräte & Dienste → Entitäten.
- `trashCalendar.entityId`: Entity-ID deines Müllkalender-Sensors (z.B. aus
  einer Abfallkalender-Integration). Der reine Textzustand des Sensors
  (`state`) wird direkt unter der Terminliste angezeigt.
- `calendars`: Liste von Home-Assistant-**Kalender**-Entities (Entity-IDs,
  die mit `calendar.` beginnen), die zusätzlich zu den iCal-Kalendern als
  echte Termine im Raster erscheinen sollen – ideal für die Integration
  ["Waste Collection Schedule"](https://github.com/mampfes/hacs_waste_collection_schedule),
  die für jede Abfallart eine eigene `calendar.*`-Entity anlegt (z.B.
  `calendar.muelltonne_restmuell`, `calendar.muelltonne_gelber_sack`). Die
  Entity-IDs findest du unter Einstellungen → Geräte & Dienste →
  Entitäten (Filter nach "Kalender"). Jeder Eintrag bekommt einen
  Anzeigenamen (`name`) und eine Farbe (`color`).

## 4. Testen

```bash
npm start
```

Dann im Browser (auf dem Pi oder einem anderen Gerät im selben Netzwerk)
öffnen: `http://<IP-des-Pi>:3000`

## 4a. Einstellungsseite (Fotoalben, Sensoren & Co. bearbeiten)

Unter `http://<IP-des-Pi>:3000/settings.html` gibt es eine Weboberfläche,
über die sich die gesamte `config.json` bearbeiten lässt – ohne SSH oder
Texteditor:

- Kalender (iCal-Links, Name, Farbe) hinzufügen/entfernen
- Die vier Fotoalben je Jahreszeit
- RSS-Feed, Wetter-Standort
- Home-Assistant-Adresse/Token, beliebig viele Sensoren (z.B. Temperatur,
  Luftfeuchtigkeit), der Müllkalender-Sensor sowie HA-Kalender-Entities
- Hintergrund-Wechselintervall
- Erweitert: Port, HTTPS-Einstellungen

**Speichern** übernimmt die Werte sofort im laufenden Betrieb (der interne
Cache wird geleert, sodass z.B. ein geändertes Fotoalbum direkt beim
nächsten Bildwechsel geladen wird) – ein Neustart ist dafür nicht nötig.

**Dienst neu starten** beendet den Node-Prozess bewusst mit einem
Fehlercode. Läuft das Dashboard als systemd-Dienst (siehe Abschnitt 7,
`Restart=on-failure`), startet systemd ihn automatisch neu und liest dabei
alles frisch ein – sinnvoll z.B. nach dem Aktivieren von HTTPS. Läuft der
Server nur manuell per `npm start` im Terminal, beendet der Button den
Prozess einfach und er muss von Hand neu gestartet werden.

> Hinweis: Diese Seite hat – passend zum Rest des Dashboards – keinerlei
> Zugriffsschutz. Jeder im selben LAN kann darüber die Konfiguration
> (inklusive Home-Assistant-Token) ändern. Für den Betrieb im
> vertrauenswürdigen Heimnetz ist das bewusst so einfach gehalten.

## 5. Im LAN von anderen Geräten aus erreichbar machen

Der Server lauscht standardmäßig auf allen Netzwerkschnittstellen des Pi, ist
also automatisch für jedes Gerät im selben WLAN/LAN erreichbar – ganz ohne
Zusatzkonfiguration.

**IP-Adresse des Pi herausfinden:**

```bash
hostname -I
```

Dann von einem beliebigen Gerät im selben Netzwerk (Handy, Laptop, ...) im
Browser aufrufen:

```
http://<IP-des-Pi>:3000
```

z.B. `http://192.168.1.42:3000`

**Alternative: Hostname statt IP-Adresse.** Raspberry Pi OS bringt
standardmäßig mDNS (Avahi) mit, sodass oft auch folgende Adresse
funktioniert, ohne die IP nachschlagen zu müssen:

```
http://raspberrypi.local:3000
```

(`raspberrypi` durch den tatsächlichen Hostnamen deines Pi ersetzen, prüfbar
mit `hostname`.)

**Feste IP-Adresse (empfohlen):** Damit sich die Adresse nicht bei jedem
Router-Neustart ändert, in den Router-Einstellungen eine
DHCP-Reservierung für die MAC-Adresse des Pi einrichten (feste IP für dieses
Gerät).

**Firewall:** Falls auf dem Pi `ufw` aktiv ist, den Port freigeben:

```bash
sudo ufw allow 3000/tcp
```

> Hinweis: Diese Konfiguration ist bewusst ohne Zugriffsschutz (kein
> Passwort, kein HTTPS) und nur für den Betrieb im vertrauenswürdigen
> Heimnetz gedacht. Für einen Zugriff über das Internet hinaus sollte
> zusätzlich eine Absicherung (z.B. VPN, Reverse Proxy mit Auth) eingerichtet
> werden.

## 6. HTTPS mit Let's-Encrypt-Zertifikat (optional)

Der Server kann zusätzlich zu HTTP auch HTTPS anbieten, sobald ein
Zertifikat vorhanden ist. In `config.json` aktivieren:

```json
"https": {
  "enabled": true,
  "port": 3443,
  "certPath": "/etc/letsencrypt/live/DEINE-DOMAIN/fullchain.pem",
  "keyPath": "/etc/letsencrypt/live/DEINE-DOMAIN/privkey.pem"
}
```

`DEINE-DOMAIN` durch den tatsächlichen Ordnernamen unter
`/etc/letsencrypt/live/` ersetzen (per `sudo ls /etc/letsencrypt/live/`
prüfbar). Nach dem nächsten Start ist das Dashboard zusätzlich unter
`https://<IP-des-Pi>:3443` erreichbar; HTTP auf Port 3000 bleibt parallel
bestehen.

**Leserechte:** Let's-Encrypt-Zertifikate liegen unter `/etc/letsencrypt/`
und sind standardmäßig nur für `root` lesbar (`privkey.pem` hat Modus
`600`). Zwei Möglichkeiten:

- **Einfachste Variante:** den Dienst als `root` laufen lassen – in
  `dashboard.service` `User=pi` auf `User=root` ändern. Für ein privates
  Gerät im eigenen Netz ist das ein üblicher, pragmatischer Kompromiss.
- **Sauberere Variante:** per Certbot-Deploy-Hook Zertifikat und Key nach
  jeder Erneuerung an einen für den `pi`-Nutzer lesbaren Ort kopieren, z.B.:

  ```bash
  sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy
  sudo tee /etc/letsencrypt/renewal-hooks/deploy/dashboard.sh > /dev/null <<'EOF'
  #!/bin/bash
  systemctl restart dashboard
  EOF
  sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/dashboard.sh
  ```

  Dieses Skript sorgt dafür, dass der Dienst nach jeder automatischen
  Zertifikatserneuerung (Let's Encrypt läuft alle ~90 Tage ab) neu startet
  und das frische Zertifikat einliest – Voraussetzung ist dann trotzdem,
  dass der Dienstnutzer Lesezugriff auf die Zertifikatsdateien hat.

Falls die Zertifikat-Dateien beim Start nicht lesbar sind, startet der
Server trotzdem ganz normal über HTTP weiter und gibt nur eine
Fehlermeldung im Log aus (`journalctl -u dashboard -f`).

## 7. Autostart einrichten

### a) Server automatisch starten (systemd)

```bash
sudo cp dashboard.service /etc/systemd/system/
sudo nano /etc/systemd/system/dashboard.service   # Pfad/User ggf. anpassen
sudo systemctl daemon-reload
sudo systemctl enable dashboard
sudo systemctl start dashboard
```

Status prüfen: `sudo systemctl status dashboard`

### b) Chromium im Kiosk-Modus automatisch öffnen

Autostart-Datei anlegen/bearbeiten:

```bash
mkdir -p ~/.config/lxsession/LXDE-pi
nano ~/.config/lxsession/LXDE-pi/autostart
```

Folgende Zeilen einfügen (bestehenden Inhalt oben lassen):

```
@xset s off
@xset -dpms
@xset s noblank
@chromium-browser --kiosk --incognito --noerrdialogs --disable-infobars --check-for-update-interval=31536000 http://localhost:3000
```

Damit wird der Bildschirmschoner deaktiviert und Chromium startet nach dem
Booten automatisch im Vollbild ohne Adressleiste.

Neu starten: `sudo reboot`

**Mauszeiger ausblenden:** Auf der Dashboard-Seite selbst ist der
Mauszeiger bereits per CSS (`cursor: none`) unsichtbar. Falls er trotzdem
irgendwo aufblitzt (z.B. kurz nach dem Verbinden einer Maus/eines
Touch-Displays), hilft zusätzlich das Tool `unclutter`, das den
System-Mauszeiger nach Inaktivität automatisch ausblendet:

```bash
sudo apt install unclutter
```

Danach in derselben Autostart-Datei ergänzen:

```
@unclutter -idle 0.1 -root
```

## 8. Anpassungen

- **Hintergrund-Wechselintervall**: `background.rotateSeconds` in
  `config.json` bzw. auf der Einstellungsseite
- **Layout/Farben**: `public/css/style.css` (Änderungen an versionierten
  Dateien verhindern automatische Updates, siehe Abschnitt 2a)
- **Wie oft Daten neu geladen werden**: `REFRESH`-Objekt in
  `public/js/app.js` (Frontend-Polling) sowie die Cache-Zeiten in
  `server.js` (wie oft die externen Dienste wirklich angefragt werden)

## Hinweise

- Die iCloud-Anbindung nutzt eine inoffizielle Schnittstelle. Falls Apple
  etwas ändert, kann `lib/icloud.js` angepasst werden müssen.
- Der Home-Assistant-Token gehört ausschließlich in `config.json` auf dem
  Server. Das Dashboard selbst bekommt ihn nie zu sehen (es nutzt nur
  `/api/client-config`, `/api/sensors` usw.); lediglich die
  Einstellungsseite lädt ihn, um ihn bearbeitbar zu machen.
- `config.json` enthält Zugangsdaten und sollte nicht öffentlich geteilt
  werden (z.B. nicht in ein öffentliches Git-Repo einchecken).
