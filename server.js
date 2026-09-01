const express = require('express');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const ical = require('node-ical');
const Parser = require('rss-parser');

const cache = require('./lib/cache');
const { getSharedAlbumPhotos } = require('./lib/icloud');
const { cachePhotosLocally, CACHE_DIR } = require('./lib/photoCache');

// ---------- Konfiguration laden ----------
const configPath = path.join(__dirname, 'config.json');
if (!fs.existsSync(configPath)) {
  console.error(
    'config.json fehlt. Bitte config.example.json nach config.json kopieren und anpassen.'
  );
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '2mb' })); // für POST /api/config

// Lokal zwischengespeicherte Fotos ausliefern (lange Cache-Lebensdauer im
// Browser, da der Dateiname pro Foto-ID stabil ist und sich nicht ändert)
app.use('/photos-cache', express.static(CACHE_DIR, { maxAge: '30d', immutable: true }));

const rssParser = new Parser();

// ---------- Einstellungsseite: Konfiguration lesen/schreiben, Neustart ----------

// Aktuelle Konfiguration auslesen (für das Formular auf /settings.html)
app.get('/api/config', (req, res) => {
  res.json(config);
});

// Konfiguration speichern: schreibt config.json neu und übernimmt die
// Werte sofort in den laufenden Prozess (ohne Neustart nötig), damit die
// nächsten Datenabrufe (Kalender, Fotos, Sensoren, ...) schon die neuen
// Werte verwenden. Der Cache wird geleert, damit nichts Altes hängen bleibt.
app.post('/api/config', (req, res) => {
  const newConfig = req.body;
  if (!newConfig || typeof newConfig !== 'object' || Array.isArray(newConfig)) {
    return res.status(400).json({ error: 'Ungültige Konfiguration (kein JSON-Objekt).' });
  }

  try {
    fs.writeFileSync(configPath, JSON.stringify(newConfig, null, 2), 'utf-8');

    // In-memory-Konfiguration aktualisieren (gleiche Objektreferenz behalten,
    // damit alle Endpunkte, die "config" im Closure verwenden, die neuen
    // Werte sofort sehen).
    Object.keys(config).forEach(k => delete config[k]);
    Object.assign(config, newConfig);

    cache.clear();

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: `Konnte config.json nicht schreiben: ${e.message}` });
  }
});

// Dienst neu starten. Beendet den Prozess mit Fehlercode, damit systemd
// (dashboard.service, Restart=on-failure) ihn automatisch neu startet und
// dabei die frisch gespeicherte config.json neu einliest. Läuft der Server
// NICHT als systemd-Dienst (z.B. nur "npm start" im Terminal), beendet sich
// der Prozess einfach und muss von Hand neu gestartet werden.
app.post('/api/restart', (req, res) => {
  res.json({ ok: true, message: 'Neustart wird ausgelöst...' });
  setTimeout(() => process.exit(1), 300);
});

// ---------- Kalender (mehrere iCal-Feeds zusammenführen) ----------

// Ganztägige Termine werden als UTC-Mitternacht des jeweiligen Kalendertags
// kodiert. Das "UTC" hier ist keine echte Zeitzonen-Aussage, sondern dient
// nur als fester, eindeutiger Bezugspunkt: so kommt beim Client exakt das
// Kalenderdatum an, das gemeint war ("12. August" bleibt "12. August"),
// unabhängig davon, welche Systemzeitzone Server oder Browser gerade haben.
// Für Termine mit Uhrzeit wird weiterhin ganz normal die echte Uhrzeit
// verwendet.
function asUtcMidnight(year, month, day) {
  return new Date(Date.UTC(year, month, day));
}

function toEvent(ev, start, cal) {
  const isAllDay = ev.datetype === 'date';
  const durationMs = ev.end && ev.start ? ev.end.getTime() - ev.start.getTime() : 0;
  const endLocal = new Date(start.getTime() + durationMs);

  return {
    title: ev.summary || '(ohne Titel)',
    start: isAllDay ? asUtcMidnight(start.getFullYear(), start.getMonth(), start.getDate()) : start,
    end: isAllDay ? asUtcMidnight(endLocal.getFullYear(), endLocal.getMonth(), endLocal.getDate()) : endLocal,
    allDay: isAllDay,
    location: ev.location || '',
    calendar: cal.name,
    color: cal.color || '#90A4AE'
  };
}

// Termine aus einer Home-Assistant-Kalender-Entity holen, z.B. den
// "calendar.*"-Entities der Integration "Waste Collection Schedule".
// Nutzt die eingebaute HA-Kalender-API: GET /api/calendars/{entity_id}
async function fetchHaCalendarEvents(ha, calCfg, start, end) {
  const url =
    `${ha.baseUrl}/api/calendars/${calCfg.entityId}` +
    `?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`;

  const r = await fetch(url, { headers: { Authorization: `Bearer ${ha.token}` } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const events = await r.json();

  return events.map(ev => {
    const isAllDay = !ev.start.dateTime;

    let evStart, evEnd;
    if (isAllDay) {
      // ev.start.date / ev.end.date sind reine "YYYY-MM-DD"-Strings.
      // Direkt aus den Ziffern konstruieren statt über new Date(string) zu
      // gehen, damit keinerlei Zeitzoneninterpretation stattfindet.
      const [sy, sm, sd] = ev.start.date.split('-').map(Number);
      const [ey, em, ed] = ev.end.date.split('-').map(Number);
      evStart = asUtcMidnight(sy, sm - 1, sd);
      evEnd = asUtcMidnight(ey, em - 1, ed);
    } else {
      evStart = new Date(ev.start.dateTime);
      evEnd = new Date(ev.end.dateTime);
    }

    return {
      title: ev.summary || '(ohne Titel)',
      start: evStart,
      end: evEnd,
      allDay: isAllDay,
      location: ev.location || '',
      calendar: calCfg.name || calCfg.entityId,
      color: calCfg.color || '#8BC34A'
    };
  });
}

app.get('/api/calendar', async (req, res) => {
  const cacheKey = 'calendar';
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const daysAhead = config.calendarDaysAhead || 28; // Standard: 4 Wochen
    const now = new Date();
    const until = new Date(now.getTime() + daysAhead * 86400000);
    let allEvents = [];

    for (const cal of config.calendars || []) {
      try {
        const data = await ical.async.fromURL(cal.url);
        for (const key in data) {
          const ev = data[key];
          if (ev.type !== 'VEVENT') continue;

          if (ev.rrule) {
            // Wiederkehrende Termine im Zeitraum expandieren
            const dates = ev.rrule.between(now, until, true);
            for (const d of dates) {
              allEvents.push(toEvent(ev, d, cal));
            }
          } else if (ev.start && ev.start >= now && ev.start <= until) {
            allEvents.push(toEvent(ev, ev.start, cal));
          }
        }
      } catch (e) {
        console.error(`Kalender "${cal.name}" konnte nicht geladen werden:`, e.message);
      }
    }

    // Zusätzlich Kalender-Entities aus Home Assistant einbinden
    // (z.B. "Waste Collection Schedule" Müllabfuhr-Kalender)
    const ha = config.homeAssistant;
    if (ha && ha.baseUrl && ha.token) {
      for (const calCfg of ha.calendars || []) {
        try {
          const haEvents = await fetchHaCalendarEvents(ha, calCfg, now, until);
          allEvents.push(...haEvents);
        } catch (e) {
          console.error(
            `HA-Kalender "${calCfg.name || calCfg.entityId}" konnte nicht geladen werden:`,
            e.message
          );
        }
      }
    }

    allEvents.sort((a, b) => new Date(a.start) - new Date(b.start));
    allEvents = allEvents.slice(0, config.calendarMaxEvents || 150);

    cache.set(cacheKey, allEvents, 10 * 60 * 1000);
    res.json(allEvents);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Fotos aus iCloud Shared Album (automatisch nach Jahreszeit) ----------
function getCurrentSeason(date = new Date()) {
  const month = date.getMonth() + 1; // 1-12
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

app.get('/api/photos', async (req, res) => {
  const season = getCurrentSeason();
  const cacheKey = `photos-${season}`;
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    // Bevorzugt: pro Jahreszeit konfiguriertes Album (icloudAlbums.<season>).
    // Fallback: einzelnes Album (icloudAlbum), falls keine Jahreszeiten
    // konfiguriert sind.
    const seasonAlbum = config.icloudAlbums && config.icloudAlbums[season];
    const albumCfg = (seasonAlbum && seasonAlbum.shareUrl) ? seasonAlbum : config.icloudAlbum;

    if (!albumCfg || !albumCfg.shareUrl) {
      return res.json([]);
    }

    const photos = await getSharedAlbumPhotos(albumCfg.shareUrl);
    const cachedPhotos = await cachePhotosLocally(photos);
    const ttl = (albumCfg.refreshMinutes || 30) * 60 * 1000;
    cache.set(cacheKey, cachedPhotos, ttl);
    res.json(cachedPhotos);
  } catch (e) {
    console.error('iCloud Album Fehler:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ---------- News per RSS ----------
app.get('/api/news', async (req, res) => {
  const cacheKey = 'news';
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    if (!config.rss || !config.rss.url) return res.json([]);
    const feed = await rssParser.parseURL(config.rss.url);
    const items = (feed.items || [])
      .slice(0, config.rss.maxItems || 10)
      .map(i => ({
        title: i.title,
        link: i.link,
        pubDate: i.pubDate,
        summary: (i.contentSnippet || '').slice(0, 220)
      }));
    const ttl = (config.rss.refreshMinutes || 15) * 60 * 1000;
    cache.set(cacheKey, items, ttl);
    res.json(items);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Wetter (Open-Meteo, kostenlos, ohne API-Key) ----------
app.get('/api/weather', async (req, res) => {
  const cacheKey = 'weather';
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const w = config.weather || {};
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${w.latitude}&longitude=${w.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m` +
      `&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,sunrise,sunset` +
      `&timezone=${encodeURIComponent(w.timezone || 'auto')}`;

    const r = await fetch(url);
    if (!r.ok) throw new Error(`Open-Meteo Fehler: HTTP ${r.status}`);
    const data = await r.json();

    cache.set(cacheKey, data, 15 * 60 * 1000);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Home Assistant Sensoren (z.B. Außentemperatur) ----------
app.get('/api/sensors', async (req, res) => {
  const cacheKey = 'sensors';
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const ha = config.homeAssistant;
    if (!ha || !ha.baseUrl || !ha.token) return res.json([]);

    const results = await Promise.all(
      (ha.sensors || []).map(async s => {
        try {
          const r = await fetch(`${ha.baseUrl}/api/states/${s.entityId}`, {
            headers: { Authorization: `Bearer ${ha.token}` }
          });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data = await r.json();
          return {
            label: s.label,
            value: data.state,
            unit: s.unit || (data.attributes && data.attributes.unit_of_measurement) || ''
          };
        } catch (e) {
          return { label: s.label, value: '–', unit: s.unit || '', error: true };
        }
      })
    );

    cache.set(cacheKey, results, 60 * 1000);
    res.json(results);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Müllkalender (Home Assistant Sensor als Text) ----------
app.get('/api/trash', async (req, res) => {
  const cacheKey = 'trash';
  const cached = cache.get(cacheKey);
  if (cached) return res.json(cached);

  try {
    const ha = config.homeAssistant;
    const trash = ha && ha.trashCalendar;
    if (!ha || !ha.baseUrl || !ha.token || !trash || !trash.entityId) {
      return res.json(null);
    }

    const r = await fetch(`${ha.baseUrl}/api/states/${trash.entityId}`, {
      headers: { Authorization: `Bearer ${ha.token}` }
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();

    const result = {
      label: trash.label || 'Müllabfuhr',
      state: data.state,
      attributes: data.attributes || {}
    };

    cache.set(cacheKey, result, 60 * 60 * 1000); // 1 Std. Cache, ändert sich selten
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const port = config.port || 3000;
// Explizit auf allen Netzwerk-Schnittstellen lauschen, damit das Dashboard
// von jedem Gerät im selben LAN erreichbar ist (nicht nur vom Pi selbst).
http.createServer(app).listen(port, '0.0.0.0', () => {
  console.log(`Dashboard (HTTP) läuft auf http://localhost:${port}`);
  console.log(`Im LAN erreichbar über http://<IP-des-Pi>:${port}`);
});

// ---------- Optional: HTTPS mit Let's Encrypt-Zertifikat ----------
if (config.https && config.https.enabled) {
  try {
    const httpsOptions = {
      cert: fs.readFileSync(config.https.certPath),
      key: fs.readFileSync(config.https.keyPath)
    };
    const httpsPort = config.https.port || 3443;
    https.createServer(httpsOptions, app).listen(httpsPort, '0.0.0.0', () => {
      console.log(`Dashboard (HTTPS) läuft auf https://localhost:${httpsPort}`);
      console.log(`Im LAN erreichbar über https://<IP-des-Pi>:${httpsPort}`);
    });
  } catch (e) {
    console.error(
      'HTTPS konnte nicht gestartet werden (Zertifikat-Pfade korrekt? Leserechte vorhanden?):',
      e.message
    );
  }
}
