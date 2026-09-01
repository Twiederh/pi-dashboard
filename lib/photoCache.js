// Lädt Fotos aus dem iCloud-Album einmalig herunter und speichert sie lokal
// unter cache/photos/. Bei jedem weiteren Abruf wird geprüft, ob für die
// (stabile) Foto-ID bereits eine lokale Datei existiert – nur wirklich neue
// Fotos werden erneut heruntergeladen. Die signierten iCloud-CDN-URLs
// ändern sich gelegentlich, die Foto-ID (photoGuid) bleibt aber gleich.

const fs = require('fs');
const path = require('path');

const CACHE_DIR = path.join(__dirname, '..', 'cache', 'photos');
fs.mkdirSync(CACHE_DIR, { recursive: true });

function sanitize(id) {
  return String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function extFromContentType(ct) {
  if (!ct) return 'jpg';
  if (ct.includes('png')) return 'png';
  if (ct.includes('heic')) return 'heic';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('webp')) return 'webp';
  return 'jpg';
}

// Lädt fehlende Fotos parallel (mit Obergrenze) herunter und gibt die
// Fotoliste mit lokalen URLs (/photos-cache/...) statt iCloud-CDN-URLs zurück.
async function cachePhotosLocally(photos, concurrency = 5) {
  // Einmal den aktuellen Cache-Inhalt einlesen, um doppelte Downloads zu vermeiden
  const existingFiles = fs.readdirSync(CACHE_DIR);
  const existingMap = new Map();
  existingFiles.forEach(f => {
    const dot = f.lastIndexOf('.');
    const base = dot > -1 ? f.slice(0, dot) : f;
    existingMap.set(base, f);
  });

  const results = new Array(photos.length);
  let index = 0;

  async function worker() {
    while (index < photos.length) {
      const i = index++;
      const photo = photos[i];
      const safeId = sanitize(photo.id || photo.url);
      const cachedFile = existingMap.get(safeId);

      if (cachedFile) {
        results[i] = { ...photo, url: `/photos-cache/${cachedFile}` };
        continue;
      }

      try {
        const r = await fetch(photo.url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const buffer = Buffer.from(await r.arrayBuffer());
        const ext = extFromContentType(r.headers.get('content-type'));
        const filename = `${safeId}.${ext}`;
        fs.writeFileSync(path.join(CACHE_DIR, filename), buffer);
        existingMap.set(safeId, filename);
        results[i] = { ...photo, url: `/photos-cache/${filename}` };
      } catch (e) {
        console.error(`Foto ${photo.id || i} konnte nicht zwischengespeichert werden:`, e.message);
        results[i] = photo; // Fallback: Original-iCloud-URL verwenden
      }
    }
  }

  const workerCount = Math.min(concurrency, photos.length) || 1;
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

module.exports = { cachePhotosLocally, CACHE_DIR };
