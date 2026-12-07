function esc(str) {
  const div = document.createElement('div');
  div.textContent = str == null ? '' : String(str);
  return div.innerHTML;
}
function escAttr(str) {
  return esc(str).replace(/"/g, '&quot;');
}

function setStatus(msg, type) {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.className = `status ${type || ''}`;
}

// ---------- Dynamische Zeilen-Listen (Kalender / Sensoren / HA-Kalender) ----------
function calendarRowHtml(cal) {
  cal = cal || {};
  return `<div class="row">
    <input type="text" class="cal-name" placeholder="Name (z.B. Thomas)" value="${escAttr(cal.name)}">
    <input type="text" class="cal-url" placeholder="iCal-URL" value="${escAttr(cal.url)}">
    <input type="color" class="cal-color" value="${cal.color || '#4FC3F7'}">
    <button type="button" class="remove-row" title="Entfernen">✕</button>
  </div>`;
}

function sensorRowHtml(sensor) {
  sensor = sensor || {};
  return `<div class="row">
    <input type="text" class="sensor-label" placeholder="Anzeigename (z.B. Außen)" value="${escAttr(sensor.label)}">
    <input type="text" class="sensor-entityId" placeholder="Entity-ID (sensor....)" value="${escAttr(sensor.entityId)}">
    <input type="text" class="sensor-unit" placeholder="Einheit (°C, %, ...)" style="max-width:90px" value="${escAttr(sensor.unit)}">
    <button type="button" class="remove-row" title="Entfernen">✕</button>
  </div>`;
}

function haCalendarRowHtml(cal) {
  cal = cal || {};
  return `<div class="row">
    <input type="text" class="hacal-name" placeholder="Name (z.B. Müll)" value="${escAttr(cal.name)}">
    <input type="text" class="hacal-entityId" placeholder="Entity-ID (calendar....)" value="${escAttr(cal.entityId)}">
    <input type="color" class="hacal-color" value="${cal.color || '#8BC34A'}">
    <button type="button" class="remove-row" title="Entfernen">✕</button>
  </div>`;
}

function renderRows(containerId, items, rowFn) {
  const container = document.getElementById(containerId);
  container.innerHTML = (items && items.length ? items : [null]).map(rowFn).join('');
  if (!items || !items.length) container.innerHTML = ''; // leer starten, per "+" Button hinzufügen
}

function wireAddRemove(containerId, addBtnId, rowFn) {
  document.getElementById(addBtnId).addEventListener('click', () => {
    document.getElementById(containerId).insertAdjacentHTML('beforeend', rowFn(null));
  });
  document.getElementById(containerId).addEventListener('click', e => {
    if (e.target.classList.contains('remove-row')) {
      e.target.closest('.row').remove();
    }
  });
}

function readRows(containerId, mapFn, filterFn) {
  return [...document.querySelectorAll(`#${containerId} .row`)]
    .map(mapFn)
    .filter(filterFn);
}

// ---------- Konfiguration laden und Formular füllen ----------
async function loadConfig() {
  const res = await fetch('/api/config');
  const cfg = await res.json();

  document.getElementById('calendarDaysAhead').value = cfg.calendarDaysAhead ?? 28;
  document.getElementById('calendarMaxEvents').value = cfg.calendarMaxEvents ?? 150;
  renderRows('calendars-list', cfg.calendars, calendarRowHtml);

  const albums = cfg.icloudAlbums || {};
  document.getElementById('album-spring').value = albums.spring?.shareUrl || '';
  document.getElementById('album-summer').value = albums.summer?.shareUrl || '';
  document.getElementById('album-autumn').value = albums.autumn?.shareUrl || '';
  document.getElementById('album-winter').value = albums.winter?.shareUrl || '';
  document.getElementById('album-refresh').value =
    albums.spring?.refreshMinutes ?? albums.summer?.refreshMinutes ?? 30;

  const rss = cfg.rss || {};
  document.getElementById('rss-url').value = rss.url || '';
  document.getElementById('rss-maxItems').value = rss.maxItems ?? 10;
  document.getElementById('rss-refresh').value = rss.refreshMinutes ?? 15;

  const weather = cfg.weather || {};
  document.getElementById('weather-lat').value = weather.latitude ?? '';
  document.getElementById('weather-lon').value = weather.longitude ?? '';
  document.getElementById('weather-tz').value = weather.timezone || 'Europe/Berlin';

  const ha = cfg.homeAssistant || {};
  document.getElementById('ha-baseUrl').value = ha.baseUrl || '';
  document.getElementById('ha-token').value = ha.token || '';
  renderRows('sensors-list', ha.sensors, sensorRowHtml);
  document.getElementById('trash-entityId').value = ha.trashCalendar?.entityId || '';
  document.getElementById('trash-label').value = ha.trashCalendar?.label || 'Müllabfuhr';
  renderRows('ha-calendars-list', ha.calendars, haCalendarRowHtml);

  document.getElementById('bg-rotate').value = cfg.background?.rotateSeconds ?? 45;

  document.getElementById('port').value = cfg.port ?? 3000;
  document.getElementById('https-enabled').checked = !!cfg.https?.enabled;
  document.getElementById('https-port').value = cfg.https?.port ?? 3443;
  document.getElementById('https-cert').value = cfg.https?.certPath || '';
  document.getElementById('https-key').value = cfg.https?.keyPath || '';
}

// ---------- Formular auslesen und speichern ----------
function buildConfigFromForm() {
  const albumRefresh = Number(document.getElementById('album-refresh').value) || 30;
  const albumUrl = id => {
    const v = document.getElementById(id).value.trim();
    return v ? { shareUrl: v, refreshMinutes: albumRefresh } : { shareUrl: '', refreshMinutes: albumRefresh };
  };

  return {
    port: Number(document.getElementById('port').value) || 3000,
    https: {
      enabled: document.getElementById('https-enabled').checked,
      port: Number(document.getElementById('https-port').value) || 3443,
      certPath: document.getElementById('https-cert').value.trim(),
      keyPath: document.getElementById('https-key').value.trim()
    },
    calendars: readRows(
      'calendars-list',
      row => ({
        name: row.querySelector('.cal-name').value.trim(),
        url: row.querySelector('.cal-url').value.trim(),
        color: row.querySelector('.cal-color').value
      }),
      c => c.name && c.url
    ),
    calendarDaysAhead: Number(document.getElementById('calendarDaysAhead').value) || 28,
    calendarMaxEvents: Number(document.getElementById('calendarMaxEvents').value) || 150,
    icloudAlbums: {
      spring: albumUrl('album-spring'),
      summer: albumUrl('album-summer'),
      autumn: albumUrl('album-autumn'),
      winter: albumUrl('album-winter')
    },
    rss: {
      url: document.getElementById('rss-url').value.trim(),
      maxItems: Number(document.getElementById('rss-maxItems').value) || 10,
      refreshMinutes: Number(document.getElementById('rss-refresh').value) || 15
    },
    weather: {
      latitude: Number(document.getElementById('weather-lat').value) || 0,
      longitude: Number(document.getElementById('weather-lon').value) || 0,
      timezone: document.getElementById('weather-tz').value.trim() || 'Europe/Berlin'
    },
    homeAssistant: {
      baseUrl: document.getElementById('ha-baseUrl').value.trim(),
      token: document.getElementById('ha-token').value.trim(),
      sensors: readRows(
        'sensors-list',
        row => ({
          label: row.querySelector('.sensor-label').value.trim(),
          entityId: row.querySelector('.sensor-entityId').value.trim(),
          unit: row.querySelector('.sensor-unit').value.trim()
        }),
        s => s.entityId
      ),
      trashCalendar: {
        entityId: document.getElementById('trash-entityId').value.trim(),
        label: document.getElementById('trash-label').value.trim() || 'Müllabfuhr'
      },
      calendars: readRows(
        'ha-calendars-list',
        row => ({
          entityId: row.querySelector('.hacal-entityId').value.trim(),
          name: row.querySelector('.hacal-name').value.trim(),
          color: row.querySelector('.hacal-color').value
        }),
        c => c.entityId
      )
    },
    background: {
      rotateSeconds: Number(document.getElementById('bg-rotate').value) || 45
    }
  };
}

async function saveConfig() {
  setStatus('Speichere...', '');
  try {
    const newConfig = buildConfigFromForm();
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newConfig)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setStatus('Gespeichert – Änderungen sind sofort aktiv.', 'ok');
  } catch (e) {
    setStatus(`Fehler beim Speichern: ${e.message}`, 'error');
  }
}

async function restartService() {
  if (!confirm('Dienst wirklich neu starten?')) return;
  setStatus('Neustart wird ausgelöst...', '');
  try {
    await fetch('/api/restart', { method: 'POST' });
    setStatus('Neustart läuft – Seite lädt in 6 Sekunden neu...', 'ok');
    setTimeout(() => window.location.reload(), 6000);
  } catch (e) {
    setStatus('Neustart ausgelöst (Verbindung kurz unterbrochen ist normal).', '');
    setTimeout(() => window.location.reload(), 6000);
  }
}

// ---------- Version & Updates ----------
function formatDateTime(iso) {
  return iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

function renderUpdateStatus(data) {
  const versionEl = document.getElementById('version-info');
  const infoEl = document.getElementById('update-info');
  const commitsEl = document.getElementById('update-commits');
  const installBtn = document.getElementById('install-update-btn');

  if (data.version) {
    versionEl.textContent =
      `Installiert: Version ${data.version}` +
      (data.commit ? ` (Commit ${data.commit} vom ${formatDateTime(data.commitDate)})` : '') +
      ` – Dienst läuft seit ${formatDateTime(data.startedAt)}`;
  }

  document.getElementById('update-log').textContent =
    data.log && data.log.length ? data.log.join('\n') : 'Noch keine Einträge.';

  infoEl.className = 'update-info';
  commitsEl.innerHTML = '';
  installBtn.hidden = true;

  if (data.error) {
    infoEl.textContent = data.error;
    infoEl.classList.add('status', 'error');
    return;
  }
  if (data.supported === false) {
    infoEl.textContent = data.reason;
    return;
  }
  if (data.updateAvailable) {
    infoEl.textContent = `Neue Version verfügbar (${data.behind} Änderung${data.behind === 1 ? '' : 'en'}):`;
    infoEl.classList.add('available');
    commitsEl.innerHTML = data.commits.map(c => `<li>${esc(c)}</li>`).join('');
    installBtn.hidden = false;
    if (data.dirty) {
      infoEl.textContent += ' Achtung: Auf dem Pi gibt es lokale Änderungen an Projektdateien – das Update wird deshalb abgebrochen.';
    }
  } else {
    infoEl.textContent = `Das Dashboard ist aktuell (geprüft ${formatDateTime(data.checkedAt)}).`;
  }
}

async function loadUpdateStatus(force) {
  const infoEl = document.getElementById('update-info');
  infoEl.className = 'update-info';
  infoEl.textContent = 'Suche nach Updates...';
  try {
    const res = await fetch(`/api/update${force ? '?force=1' : ''}`);
    renderUpdateStatus(await res.json());
  } catch (e) {
    renderUpdateStatus({ error: `Update-Prüfung fehlgeschlagen: ${e.message}` });
  }
}

async function installUpdate() {
  if (!confirm('Update jetzt installieren? Das Dashboard startet dabei kurz neu.')) return;
  setStatus('Update wird gestartet...', '');
  try {
    const before = await (await fetch('/api/version')).json();
    const res = await fetch('/api/update', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setStatus(data.message, 'ok');

    // Warten, bis der Dienst mit neuer Version wieder antwortet (max. 5 Min.)
    const deadline = Date.now() + 5 * 60 * 1000;
    const poll = async () => {
      try {
        const v = await (await fetch('/api/version', { cache: 'no-store' })).json();
        if (v.build !== before.build) {
          setStatus(`Update installiert – jetzt Version ${v.build}.`, 'ok');
          return loadUpdateStatus(true);
        }
      } catch (e) { /* Dienst startet gerade neu */ }
      if (Date.now() < deadline) return setTimeout(poll, 3000);
      setStatus('Keine neue Version erkannt – bitte das Update-Protokoll prüfen.', 'error');
      loadUpdateStatus(true);
    };
    setTimeout(poll, 3000);
  } catch (e) {
    setStatus(e.message, 'error');
  }
}

// ---------- Initialisierung ----------
wireAddRemove('calendars-list', 'add-calendar', calendarRowHtml);
wireAddRemove('sensors-list', 'add-sensor', sensorRowHtml);
wireAddRemove('ha-calendars-list', 'add-ha-calendar', haCalendarRowHtml);

document.getElementById('save-btn').addEventListener('click', saveConfig);
document.getElementById('restart-btn').addEventListener('click', restartService);
document.getElementById('check-update-btn').addEventListener('click', () => loadUpdateStatus(true));
document.getElementById('install-update-btn').addEventListener('click', installUpdate);

loadConfig().catch(e => setStatus(`Fehler beim Laden: ${e.message}`, 'error'));
loadUpdateStatus(false);
