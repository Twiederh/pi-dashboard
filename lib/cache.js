// Sehr einfacher In-Memory-Cache mit Ablaufzeit (TTL).
// Verhindert, dass bei jedem Frontend-Poll die externen Dienste
// (iCloud, RSS, Wetter, Home Assistant) unnötig oft angefragt werden.

class SimpleCache {
  constructor() {
    this.store = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expires) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value, ttlMs) {
    this.store.set(key, { value, expires: Date.now() + ttlMs });
  }

  // Wirft den gesamten Cache weg, z.B. nachdem die Konfiguration über die
  // Einstellungsseite geändert wurde, damit neue Werte sofort greifen.
  clear() {
    this.store.clear();
  }
}

module.exports = new SimpleCache();
