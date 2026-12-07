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
const updater = require('./lib/updater');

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

// ---------- Dashboard-Konfiguration (ohne Zugangsdaten) ----------
// Das Dashboard selbst braucht nur wenige, unkritische Werte. Diese kommen
// hierüber statt über /api/config, damit der Home-Assistant-Token nicht bei
// jedem Kalender-Refresh an den Kiosk-Browser geht. "build" ändert sich mit
// jeder neuen Version – das Frontend lädt sich dann automatisch neu.
app.get('/api/client-config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    calendarDaysAhead: config.calendarDaysAhead || 28,
    backgroundRotateSeconds: (config.background && config.background.rotateSeconds) || 45,
    build: updater.getVersionInfo().build
  });
});

// ---------- Version & Updates (Einstellungsseite) ----------
app.get('/api/version', (req, res) => {
  res.json(updater.getVersionInfo());
});

app.get('/api/update', async (req, res) => {
  try {
    const status = await updater.checkForUpdate({ force: req.query.force === '1' });
    res.json({ ...updater.getVersionInfo(), ...status, log: updater.readUpdateLog() });
  } catch (e) {
    res.status(500).json({ error: `Update-Prüfung fehlgeschlagen: ${e.message}`, log: updater.readUpdateLog() });
  }
});

app.post('/api/update', async (req, res) => {
  try {
    await updater.triggerUpdate();
    res.json({ ok: true, message: 'Update gestartet – das Dashboard startet gleich neu.' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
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

const pad2 = n => String(n).padStart(2, '0');
function isoDayUTC(d) {
  d = new Date(d);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}
function isoDayLocal(d) {
  d = new Date(d);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// Wandelt eine von node-ical expandierte Termin-Instanz in das Format für
// das Frontend um. Ganztägige Instanzen liefert node-ical als lokale
// Mitternacht – daraus wird das UTC-kodierte Kalenderdatum (siehe oben).
function toEvent(instance, cal) {
  const { start, end, isFullDay } = instance;
  // Ohne DTEND/DURATION: ganztägig = 1 Tag, mit Uhrzeit = Zeitpunkt
  const safeEnd = end && end > start
    ? end
    : new Date(start.getTime() + (isFullDay ? 86400000 : 0));

  return {
    title: instance.summary || '(ohne Titel)',
    start: isFullDay ? asUtcMidnight(start.getFullYear(), start.getMonth(), start.getDate()) : start,
    end: isFullDay ? asUtcMidnight(safeEnd.getFullYear(), safeEnd.getMonth(), safeEnd.getDate()) : safeEnd,
    allDay: isFullDay,
    location: (instance.event && instance.event.location) || '',
    calendar: cal.name,
    color: cal.color || '#90A4AE'
  };
}

// Alle Termine eines iCal-Feeds im Zeitraum holen. expandRecurringEvent
// expandiert Serien und berücksichtigt dabei gelöschte (EXDATE) und
// verschobene/geänderte Einzeltermine (RECURRENCE-ID); mit expandOngoing
// erscheinen auch Termine, die vor dem Zeitraum begonnen haben und noch laufen.
async function fetchIcalEvents(cal, from, to) {
  const data = await ical.async.fromURL(cal.url);
  const events = [];
  for (const key in data) {
    const ev = data[key];
    if (!ev || ev.type !== 'VEVENT' || !ev.start) continue;
    if (String(ev.status || '').toUpperCase() === 'CANCELLED') continue;

    const instances = ical.expandRecurringEvent(ev, { from, to, expandOngoing: true });
    for (const inst of instances) {
      if (inst.event && String(inst.event.status || '').toUpperCase() === 'CANCELLED') continue;
      events.push(toEvent(inst, cal));
    }
  }
  return events;
}

// Erster Tag der angezeigten Rasteransicht: Montag der aktuellen Woche
// (lokale Zeit). So sind auch die bereits vergangenen Tage der laufenden
// Woche und heute schon begonnene Termine im Raster gefüllt.
function startOfWeekMonday(date = new Date()) {
  const d = new Date(date);
  const day = d.getDay(); // 0 = Sonntag
  d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day));
  d.setHours(0, 0, 0, 0);
  return d;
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
    // Genau den Zeitraum abfragen, den das Raster anzeigt: ab Montag dieser
    // Woche, so viele volle Wochen, wie zur Abdeckung von daysAhead nötig.
    const weeks = Math.max(1, Math.ceil(daysAhead / 7));
    const from = startOfWeekMonday();
    const until = new Date(from);
    until.setDate(from.getDate() + weeks * 7);
    until.setMilliseconds(-1); // Sonntag 23:59:59.999 der letzten Woche

    // Alle Quellen parallel abfragen (statt nacheinander) – ein langsamer
    // oder nicht erreichbarer Kalender bremst die anderen nicht mehr aus.
    const ha = config.homeAssistant;
    const haCalendars = ha && ha.baseUrl && ha.token ? ha.calendars || [] : [];
    const sources = [
      ...(config.calendars || []).filter(c => c && c.url).map(cal => ({
        label: `Kalender "${cal.name}"`,
        load: () => fetchIcalEvents(cal, from, until)
      })),
      // Zusätzlich Kalender-Entities aus Home Assistant einbinden
      // (z.B. "Waste Collection Schedule" Müllabfuhr-Kalender)
      ...haCalendars.filter(c => c && c.entityId).map(calCfg => ({
        label: `HA-Kalender "${calCfg.name || calCfg.entityId}"`,
        load: () => fetchHaCalendarEvents(ha, calCfg, from, until)
      }))
    ];

    const results = await Promise.allSettled(sources.map(s => s.load()));
    let allEvents = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') allEvents.push(...r.value);
      else console.error(`${sources[i].label} konnte nicht geladen werden:`, r.reason && r.reason.message);
    });

    // Sortierung: nach Tag, innerhalb eines Tages ganztägige Termine zuerst,
    // danach Termine mit Uhrzeit chronologisch.
    allEvents.sort((a, b) => {
      const ka = a.allDay ? isoDayUTC(a.start) : isoDayLocal(a.start);
      const kb = b.allDay ? isoDayUTC(b.start) : isoDayLocal(b.start);
      if (ka !== kb) return ka < kb ? -1 : 1;
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      return new Date(a.start) - new Date(b.start);
    });
    allEvents = allEvents.slice(0, config.calendarMaxEvents || 150);

    // Ist eine Quelle ausgefallen, schon nach 2 statt 10 Minuten neu versuchen
    const anyFailed = results.some(r => r.status === 'rejected');
    cache.set(cacheKey, allEvents, (anyFailed ? 2 : 10) * 60 * 1000);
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
  const v = updater.getVersionInfo();
  console.log(`Pi Dashboard ${v.build}`);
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
