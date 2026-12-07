const REFRESH = {
  calendar: 10 * 60 * 1000,
  photos: 5 * 60 * 1000,
  news: 15 * 60 * 1000,
  weather: 15 * 60 * 1000,
  sensors: 60 * 1000,
  trash: 30 * 60 * 1000
};

const NEWS_ROTATE_MS = 18000;
// Wie oft geprüft wird, ob auf dem Server eine neue Version läuft (z.B. nach
// einem automatischen Update). Dann lädt sich die Seite selbst neu, damit
// der Kiosk-Browser nicht mit altem JavaScript/CSS weiterläuft.
const VERSION_CHECK_MS = 2 * 60 * 1000;

// Werte aus /api/client-config (enthält bewusst KEINE Zugangsdaten)
let clientConfig = { calendarDaysAhead: 28, backgroundRotateSeconds: 45, build: null };

async function loadClientConfig() {
  try {
    const res = await fetch('/api/client-config', { cache: 'no-store' });
    if (!res.ok) return null;
    const cfg = await res.json();
    if (clientConfig.build && cfg.build && cfg.build !== clientConfig.build) {
      console.log(`Neue Version ${cfg.build} erkannt – Seite wird neu geladen`);
      window.location.reload();
      return cfg;
    }
    const rotateChanged = cfg.backgroundRotateSeconds !== clientConfig.backgroundRotateSeconds;
    clientConfig = cfg;
    if (rotateChanged) restartPhotoRotation();
    return cfg;
  } catch (e) {
    // Server gerade nicht erreichbar (z.B. Neustart nach Update) – später erneut
    return null;
  }
}

// ---------- Uhr (mit kleinen Sekunden hochgestellt) ----------
function updateClock() {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  document.getElementById('clock-time').textContent = `${h}:${m}`;
  document.getElementById('clock-seconds').textContent = s;
  document.getElementById('date').textContent = now.toLocaleDateString('de-DE', {
    weekday: 'long',
    day: 'numeric',
    month: 'long'
  });
}
setInterval(updateClock, 1000);
updateClock();

// ---------- Hintergrundbilder (Crossfade zwischen zwei Layern) ----------
let photos = [];
let photoIndex = 0;
let activeLayer = 'a';

async function loadPhotos() {
  try {
    const res = await fetch('/api/photos');
    const data = await res.json();
    if (Array.isArray(data) && data.length) {
      photos = data;
      // photoIndex bewusst NICHT zurücksetzen: die Fotoliste wird alle paar
      // Minuten neu geladen, ein Reset auf 0 hätte sonst immer wieder von
      // vorne begonnen und nur die ersten paar Bilder gezeigt.
    }
  } catch (e) {
    console.error('Fotos konnten nicht geladen werden', e);
  }
}

function showNextPhoto() {
  if (!photos.length) return;
  const url = photos[photoIndex % photos.length].url;
  const layerA = document.getElementById('bg-layer-a');
  const layerB = document.getElementById('bg-layer-b');
  const showing = activeLayer === 'a' ? layerB : layerA;

  showing.style.backgroundImage = `url("${url}")`;
  requestAnimationFrame(() => {
    layerA.classList.toggle('visible', showing === layerA);
    layerB.classList.toggle('visible', showing === layerB);
  });
  activeLayer = showing === layerA ? 'a' : 'b';
  photoIndex++;
}
let photoTimer = null;
function restartPhotoRotation() {
  if (photoTimer) clearInterval(photoTimer);
  const seconds = Math.max(5, Number(clientConfig.backgroundRotateSeconds) || 45);
  photoTimer = setInterval(showNextPhoto, seconds * 1000);
}

// ---------- Kalender: 4-Wochen-Rasteransicht (dünne Linien) ----------
function pad(n) { return String(n).padStart(2, '0'); }

function dateKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Für ganztägige Termine kodiert der Server das Datum bewusst als
// UTC-Mitternacht (siehe server.js), damit es unabhängig von der
// Systemzeitzone exakt ankommt. Deshalb hier bei ganztägigen Terminen mit
// den UTC-Gettern lesen statt mit den lokalen - für "heute" und die
// Kalendertage selbst bleibt weiterhin die lokale Zeitzone maßgeblich.
function dateKeyUTC(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function eventDayKey(dateInput, isAllDay) {
  const d = new Date(dateInput);
  return isAllDay ? dateKeyUTC(d) : dateKey(d);
}

function startOfWeekMonday(date) {
  const d = new Date(date);
  const day = d.getDay(); // 0 = Sonntag, 1 = Montag, ...
  const diff = (day === 0 ? -6 : 1) - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function buildGridDays(weeks) {
  const start = startOfWeekMonday(new Date());
  const days = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    days.push(d);
  }
  return days;
}

function formatEventTime(iso) {
  return new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

// Nur einfache CSS-Farbwerte zulassen (#hex, rgb(...), Farbnamen)
function safeColor(c) {
  return /^[#a-zA-Z0-9(),.%\s-]{1,40}$/.test(String(c || '')) ? c : '#90A4AE';
}

// HTML für einen Termin in einer Tageszelle: bei Terminen mit Uhrzeit wird
// die Anfangszeit vorangestellt, ganztägige Termine zeigen nur den Titel.
function eventHtml(ev) {
  const time = ev.allDay ? '' : `<span class="grid-event-time">${formatEventTime(ev.start)}</span>`;
  return `<div class="grid-event${ev.allDay ? ' all-day' : ''}" style="color:${safeColor(ev.color)}">${time}${escapeHtml(ev.title)}</div>`;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}

// Balken für mehrtägige Termine einer Woche rendern. Überlappende Termine
// werden auf mehrere "Bahnen" (Zeilen) verteilt, damit sie sich nicht
// gegenseitig überdecken. Die Position/Breite jedes Balkens wird als
// Prozentsatz der Wochenbreite berechnet (7 gleich breite Spalten, ohne
// Zwischenraum) und richtet sich dadurch exakt an den Tagesspalten darunter aus.
function renderWeekBars(weekBars) {
  if (!weekBars.length) return '';

  const sorted = [...weekBars].sort((a, b) => a.colStart - b.colStart);
  const laneLastEnd = []; // je Bahn: letzte belegte Spalte

  sorted.forEach(bar => {
    let laneIndex = laneLastEnd.findIndex(lastEnd => lastEnd < bar.colStart);
    if (laneIndex === -1) {
      laneIndex = laneLastEnd.length;
      laneLastEnd.push(bar.colEnd);
    } else {
      laneLastEnd[laneIndex] = bar.colEnd;
    }
    bar.lane = laneIndex;
  });

  const laneRows = laneLastEnd.map((_, laneIndex) => {
    const barsHtml = sorted
      .filter(b => b.lane === laneIndex)
      .map(b => {
        const left = (b.colStart / 7) * 100;
        const width = ((b.colEnd - b.colStart + 1) / 7) * 100;
        // Mehrtägige Termine mit Uhrzeit: Anfangszeit nur im Abschnitt zeigen,
        // in dem der Termin tatsächlich beginnt (nicht in Folgewochen).
        const time = !b.allDay && b.startsThisWeek
          ? `<span class="week-bar-time">${formatEventTime(b.start)}</span>`
          : '';
        return `<div class="week-bar" style="left:${left}%;width:${width}%;background:${safeColor(b.color)}">${time}${escapeHtml(b.title)}</div>`;
      })
      .join('');
    return `<div class="week-bars-lane">${barsHtml}</div>`;
  });

  return `<div class="week-bars">${laneRows.join('')}</div>`;
}

async function loadCalendar() {
  try {
    const res = await fetch('/api/calendar');
    const events = await res.json();
    if (!Array.isArray(events)) throw new Error(events && events.error ? events.error : 'Ungültige Antwort');
    renderCalendarGrid(events, clientConfig.calendarDaysAhead || 28);
  } catch (e) {
    console.error('Kalender konnte nicht geladen werden', e);
  }
}

function renderCalendarGrid(events, daysAhead) {
  const grid = document.getElementById('calendar-grid');
  grid.innerHTML = '';

  // Anzahl voller Wochen, die den konfigurierten Zeitraum abdecken
  // (z.B. 42 Tage -> 6 Wochen, statt fest auf 4 Wochen begrenzt).
  const weeks = Math.max(1, Math.ceil((daysAhead || 28) / 7));

  const today = new Date();
  const todayKey = dateKey(today);

  // Kopfzeile mit Wochentagen
  const header = document.createElement('div');
  header.className = 'grid-header';
  const weekdayNames = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const days = buildGridDays(weeks);
  weekdayNames.forEach((w, i) => {
    const el = document.createElement('div');
    el.className = 'grid-weekday';
    if (dateKey(days[i]) === todayKey) el.classList.add('today');
    el.textContent = w;
    header.appendChild(el);
  });
  grid.appendChild(header);

  const eventsByDay = {};
  const multiDayEvents = [];
  events.forEach(ev => {
    const startKey = eventDayKey(ev.start, ev.allDay);
    let endKey;

    if (ev.allDay) {
      // Exklusives Ende (UTC-kodiert, siehe server.js): exakt einen Tag
      // abziehen. Da beide Werte reine UTC-Mitternächte ohne Uhrzeitanteil
      // sind, ist das zeitzonenunabhängig immer exakt ein Kalendertag.
      const endInclusive = new Date(new Date(ev.end).getTime() - 86400000);
      endKey = dateKeyUTC(endInclusive);
    } else {
      // Termine mit Uhrzeit: 1ms vor dem Ende reicht, um den letzten Tag zu bestimmen
      const endInclusive = new Date(new Date(ev.end).getTime() - 1);
      endKey = dateKey(endInclusive);
    }

    if (endKey !== startKey) {
      multiDayEvents.push({ ...ev, startKey, endKey });
    } else {
      if (!eventsByDay[startKey]) eventsByDay[startKey] = [];
      eventsByDay[startKey].push(ev);
    }
  });

  const maxShow = 2;
  const weeksContainer = document.createElement('div');
  weeksContainer.className = 'grid-weeks';

  for (let w = 0; w < weeks; w++) {
    const weekDays = days.slice(w * 7, w * 7 + 7);

    // Mehrtägige Termine, die in diese Woche hineinragen, plus die
    // betroffenen Spalten (0-6) innerhalb dieser Woche ermitteln.
    const weekBars = multiDayEvents
      .map(ev => {
        let colStart = -1;
        let colEnd = -1;
        for (let i = 0; i < 7; i++) {
          const k = dateKey(weekDays[i]);
          if (k >= ev.startKey && k <= ev.endKey) {
            if (colStart === -1) colStart = i;
            colEnd = i;
          }
        }
        if (colStart === -1) return null;
        const startsThisWeek = dateKey(weekDays[colStart]) === ev.startKey;
        return { ...ev, colStart, colEnd, startsThisWeek };
      })
      .filter(Boolean);

    const weekBlock = document.createElement('div');
    weekBlock.className = 'week-block';
    weekBlock.innerHTML = renderWeekBars(weekBars);

    const weekRow = document.createElement('div');
    weekRow.className = 'grid-week';

    for (let d = 0; d < 7; d++) {
      const day = days[w * 7 + d];
      const key = dateKey(day);
      const cell = document.createElement('div');
      cell.className = 'grid-day';
      if (key === todayKey) cell.classList.add('today');
      if (day.getMonth() !== today.getMonth()) cell.classList.add('other-month');

      // Ganztägige Termine zuerst, danach chronologisch nach Anfangszeit
      const dayEvents = (eventsByDay[key] || []).slice().sort((a, b) => {
        if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
        return new Date(a.start) - new Date(b.start);
      });
      const shown = dayEvents.slice(0, maxShow);
      const more = dayEvents.length - shown.length;

      const eventsHtml = shown.map(eventHtml).join('');

      cell.innerHTML = `
        <div class="grid-day-number">${day.getDate()}</div>
        <div class="grid-day-events">
          ${eventsHtml}
          ${more > 0 ? `<div class="grid-event-more">+${more}</div>` : ''}
        </div>
      `;
      weekRow.appendChild(cell);
    }

    weekBlock.appendChild(weekRow);
    weeksContainer.appendChild(weekBlock);
  }

  grid.appendChild(weeksContainer);
}

// ---------- News: rotierende Schlagzeile ----------
let newsItems = [];
let newsIndex = 0;

async function loadNews() {
  try {
    const res = await fetch('/api/news');
    const items = await res.json();
    if (!Array.isArray(items)) return;
    newsItems = items;
    newsIndex = 0;
    showNewsItem();
  } catch (e) {
    console.error('News konnten nicht geladen werden', e);
  }
}

function showNewsItem() {
  if (!newsItems.length) return;
  const item = newsItems[newsIndex % newsItems.length];
  document.getElementById('news-headline').textContent = item.title || '';
  document.getElementById('news-subtitle').textContent = item.summary || '';
  newsIndex++;
}
setInterval(showNewsItem, NEWS_ROTATE_MS);

// ---------- Wetter: Icons als SVG (unabhängig von Emoji-Schriftarten) ----------
function svgWrap(inner) {
  return `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}

const ICONS = {
  sun:
    '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>' +
    '<path d="M12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M17.9 17.9l1.8 1.8M2 12h2.5M19.5 12H22M4.2 19.8l1.8-1.8M17.9 6.1l1.8-1.8"/>',
  cloud:
    '<path d="M7 18.5a4.2 4.2 0 1 1 .7-8.34 5.2 5.2 0 0 1 10 1.34 3.6 3.6 0 0 1-.7 7H7z"/>',
  partlyCloud:
    '<circle cx="8" cy="7" r="3" fill="currentColor" stroke="none"/>' +
    '<path d="M8 2.2v1.3M8 10.5v1.3M3.2 7H4.5M11.5 7h1.3M4.1 3.6l.9.9M10 9.5l.9.9M4.1 10.4l.9-.9M10 4.5l.9-.9"/>' +
    '<path d="M9.5 20.5a4.2 4.2 0 1 1 .7-8.34 5.2 5.2 0 0 1 10 1.34 3.6 3.6 0 0 1-.7 7h-10z"/>',
  fog:
    '<path d="M6.5 14.5a4 4 0 1 1 .6-7.9 5 5 0 0 1 9.6 1.3 3 3 0 0 1-.5 6"/>' +
    '<path d="M3 18h18M5 21h14"/>',
  rain:
    '<path d="M7 15a4.2 4.2 0 1 1 .7-8.34 5.2 5.2 0 0 1 10 1.34 3.6 3.6 0 0 1-.7 7H7z"/>' +
    '<path d="M8 19l-1.2 2.3M12.5 19l-1.2 2.3M17 19l-1.2 2.3"/>',
  snow:
    '<path d="M7 14a4.2 4.2 0 1 1 .7-8.34 5.2 5.2 0 0 1 10 1.34 3.6 3.6 0 0 1-.7 7H7z"/>' +
    '<path d="M8 19v3.2M6.5 20l3 1.2M9.5 20l-3 1.2M15 19v3.2M13.5 20l3 1.2M16.5 20l-3 1.2"/>',
  thunder:
    '<path d="M7 13.5a4.2 4.2 0 1 1 .7-8.34 5.2 5.2 0 0 1 10 1.34 3.6 3.6 0 0 1-.7 7H7z"/>' +
    '<path d="M12.5 14l-3 5h3l-1.5 4 4.5-6h-3l1.5-3z" fill="currentColor" stroke="none"/>',
  wind:
    '<path d="M3 8h10.5a2.5 2.5 0 1 0-2.4-3.2"/>' +
    '<path d="M3 12.5h14a2.7 2.7 0 1 1-2.6 3.4"/>' +
    '<path d="M3 17h8"/>',
  sunset:
    '<path d="M3 18h18"/>' +
    '<path d="M6.5 18a5.5 5.5 0 0 1 11 0"/>' +
    '<path d="M12 5.5v4.3M8 11.3l1.8 1.8M16 11.3l-1.8 1.8"/>' +
    '<path d="M9.5 21.5h5"/>'
};

const WEATHER_CODE_ICON = {
  0: 'sun', 1: 'partlyCloud', 2: 'partlyCloud', 3: 'cloud',
  45: 'fog', 48: 'fog',
  51: 'rain', 53: 'rain', 55: 'rain', 56: 'rain', 57: 'rain',
  61: 'rain', 63: 'rain', 65: 'rain', 66: 'rain', 67: 'rain',
  80: 'rain', 81: 'rain', 82: 'rain',
  71: 'snow', 73: 'snow', 75: 'snow', 77: 'snow', 85: 'snow', 86: 'snow',
  95: 'thunder', 96: 'thunder', 99: 'thunder'
};

function weatherIcon(code) {
  return svgWrap(ICONS[WEATHER_CODE_ICON[code]] || ICONS.cloud);
}

function compassDirection(deg) {
  const dirs = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

function formatHM(iso) {
  return new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

async function loadWeather() {
  try {
    const res = await fetch('/api/weather');
    const data = await res.json();
    if (!data.current) return;

    document.getElementById('weather-icon-now').innerHTML = weatherIcon(data.current.weather_code);
    document.getElementById('weather-temp-now').textContent = `${Math.round(data.current.temperature_2m)}°`;

    document.getElementById('wind-info').innerHTML =
      `${svgWrap(ICONS.wind)} ${Math.round(data.current.wind_speed_10m)} km/h ${compassDirection(data.current.wind_direction_10m)}`;

    if (data.daily && data.daily.sunset && data.daily.sunset[0]) {
      document.getElementById('sunset-info').innerHTML =
        `${svgWrap(ICONS.sunset)} ${formatHM(data.daily.sunset[0])}`;
    }

    const forecastEl = document.getElementById('forecast-days');
    forecastEl.innerHTML = '';
    (data.daily?.time || []).slice(0, 5).forEach((day, i) => {
      const label = i === 0
        ? 'HEUTE'
        : new Date(day).toLocaleDateString('de-DE', { weekday: 'short' }).toUpperCase();
      const max = Math.round(data.daily.temperature_2m_max[i]);
      const min = Math.round(data.daily.temperature_2m_min[i]);
      const precip = data.daily.precipitation_probability_max
        ? data.daily.precipitation_probability_max[i]
        : null;

      const el = document.createElement('div');
      el.className = 'forecast-day';
      el.innerHTML = `
        <div class="fd-label">${label}</div>
        <div class="fd-icon">${weatherIcon(data.daily.weather_code[i])}</div>
        ${precip !== null ? `<div class="fd-precip">${svgWrap('<path d="M12 3s6 6.5 6 10.5a6 6 0 1 1-12 0C6 9.5 12 3 12 3z"/>')} ${precip}%</div>` : ''}
        <div class="fd-max">${max}°</div>
        <div class="fd-min">${min}°</div>
      `;
      forecastEl.appendChild(el);
    });
  } catch (e) {
    console.error('Wetter konnte nicht geladen werden', e);
  }
}

// ---------- Home Assistant Sensoren ----------
async function loadSensors() {
  try {
    const res = await fetch('/api/sensors');
    const sensors = await res.json();
    if (!Array.isArray(sensors)) return;
    const el = document.getElementById('sensors');
    el.innerHTML = sensors
      .map(s => `<div>${escapeHtml(s.label)}: ${escapeHtml(s.value)} ${escapeHtml(s.unit)}</div>`)
      .join('');
  } catch (e) {
    console.error('Sensoren konnten nicht geladen werden', e);
  }
}

// ---------- Müllkalender (Home Assistant Sensor als Text) ----------
async function loadTrash() {
  try {
    const res = await fetch('/api/trash');
    const data = await res.json();
    const el = document.getElementById('trash-info');
    if (!data || !data.state) {
      el.innerHTML = '';
      return;
    }
    el.innerHTML = `🗑️ ${escapeHtml(data.label)}: <strong>${escapeHtml(data.state)}</strong>`;
  } catch (e) {
    console.error('Müllkalender konnte nicht geladen werden', e);
  }
}

// ---------- Initial laden + Intervalle setzen ----------
loadClientConfig().finally(() => {
  restartPhotoRotation();
  loadCalendar();
});
loadPhotos().then(showNextPhoto);
loadNews();
loadWeather();
loadSensors();
loadTrash();

setInterval(loadPhotos, REFRESH.photos);
setInterval(loadCalendar, REFRESH.calendar);
setInterval(loadNews, REFRESH.news);
setInterval(loadWeather, REFRESH.weather);
setInterval(loadSensors, REFRESH.sensors);
setInterval(loadTrash, REFRESH.trash);
setInterval(loadClientConfig, VERSION_CHECK_MS);
