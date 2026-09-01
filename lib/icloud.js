// Anbindung an ein "Für mich freigegebenes Album" (Shared Album) von iCloud.
//
// Apple bietet dafür keine offizielle öffentliche API an. Das hier verwendete
// Vorgehen basiert auf der seit Jahren stabilen, von diversen Open-Source-
// Projekten genutzten "sharedstreams"-Schnittstelle, die auch die
// Web-Ansicht von iCloud-Alben selbst verwendet. Sie kann sich theoretisch
// jederzeit ändern, ist in der Praxis aber sehr stabil.
//
// Voraussetzung: In der Fotos-App ein Album erstellen, "Für Mich freigegeben"
// aktivieren, den öffentlichen Link kopieren und in config.json eintragen.

function extractToken(shareUrl) {
  // Erwartet z.B. https://www.icloud.com/sharedalbum/#B0abCDefGHij
  // oder direkt den reinen Token.
  const match = shareUrl.match(/#([A-Za-z0-9]+)/);
  return match ? match[1] : shareUrl.trim();
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(body)
  });
  return res;
}

async function fetchWebstream(token) {
  let server = 'p01';
  let res = await postJson(
    `https://${server}-sharedstreams.icloud.com/${token}/sharedstreams/webstream`,
    { streamCtag: null }
  );

  // Apple leitet ggf. auf eine andere Server-Partition um (Statuscode 330)
  if (res.status === 330) {
    const redirectInfo = await res.json();
    server = redirectInfo['X-Apple-MMe-Host'].split('-')[0];
    res = await postJson(
      `https://${server}-sharedstreams.icloud.com/${token}/sharedstreams/webstream`,
      { streamCtag: null }
    );
  }

  if (!res.ok) {
    throw new Error(`iCloud webstream Fehler: HTTP ${res.status}`);
  }

  const json = await res.json();
  return { server, photos: json.photos || [] };
}

async function fetchAssetUrls(token, server, guids) {
  const res = await postJson(
    `https://${server}-sharedstreams.icloud.com/${token}/sharedstreams/webasseturls`,
    { photoGuids: guids }
  );
  if (!res.ok) {
    throw new Error(`iCloud webasseturls Fehler: HTTP ${res.status}`);
  }

  const json = await res.json();
  const items = json.items || {};
  const locations = json.locations || {};

  const urlByChecksum = {};
  for (const [checksum, item] of Object.entries(items)) {
    const loc = locations[item.url_location];
    if (loc) {
      urlByChecksum[checksum] = `https://${loc.hosts[0]}${item.url_path}`;
    }
  }
  return urlByChecksum;
}

async function getSharedAlbumPhotos(shareUrl) {
  const token = extractToken(shareUrl);
  const { server, photos } = await fetchWebstream(token);
  if (photos.length === 0) return [];

  const guids = photos.map(p => p.photoGuid);
  const urlByChecksum = await fetchAssetUrls(token, server, guids);

  return photos
    .map(p => {
      // Größte verfügbare Bildableitung wählen
      const derivatives = Object.values(p.derivatives || {});
      const best = derivatives.sort((a, b) => (b.width || 0) - (a.width || 0))[0];
      const url = best ? urlByChecksum[best.checksum] : null;
      return {
        id: p.photoGuid,
        url,
        caption: p.caption || '',
        date: p.dateCreated || null
      };
    })
    .filter(p => !!p.url);
}

module.exports = { getSharedAlbumPhotos };
