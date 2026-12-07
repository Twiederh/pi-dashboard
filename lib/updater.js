// Versionsinfos und Update-Steuerung für die Einstellungsseite.
//
// - getVersionInfo(): installierte Version (package.json + Git-Commit)
// - checkForUpdate(): "git fetch" und Vergleich mit dem Upstream-Branch
// - triggerUpdate(): stößt dashboard-update.service an (das eigentliche
//   Update inkl. Neustart, Health-Check und Rollback macht scripts/update.sh)

const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const APP_DIR = path.resolve(__dirname, '..');
const LOG_FILE = path.join(APP_DIR, 'cache', 'update.log');
const pkg = require('../package.json');

// Läuft der Dienst als root (z.B. für HTTPS auf Port 443), gehört das Repo
// aber einem normalen Nutzer, verweigert Git den Zugriff ("dubious
// ownership"). Das Projektverzeichnis deshalb ausdrücklich freigeben.
const GIT_BASE = ['-c', `safe.directory=${APP_DIR}`, '-C', APP_DIR];

// Außerdem Git als root nie direkt ausführen, sondern als Besitzer des
// Projektordners – sonst legt z.B. "git fetch" root-eigene Dateien in .git
// an, und spätere Git-Befehle des normalen Nutzers scheitern an den Rechten.
function gitRunAs() {
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return {};
  const { uid, gid } = fs.statSync(APP_DIR);
  if (uid === 0) return {};
  let home = null;
  try {
    home = execFileSync('getent', ['passwd', String(uid)], { encoding: 'utf-8' }).split(':')[5];
  } catch (e) { /* ignorieren */ }
  return { uid, gid, env: { ...process.env, HOME: home || APP_DIR } };
}
const GIT_OPTS = gitRunAs();

function gitSync(args) {
  try {
    return execFileSync('git', [...GIT_BASE, ...args], {
      ...GIT_OPTS,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch (e) {
    return null;
  }
}

function git(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile('git', [...GIT_BASE, ...args], { ...GIT_OPTS, encoding: 'utf-8', timeout }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(stdout.trim());
    });
  });
}

// Beim Start einmal ermitteln – ändert sich nur durch ein Update, und danach
// wird der Prozess ohnehin neu gestartet.
const commit = gitSync(['rev-parse', '--short', 'HEAD']);
const commitDate = gitSync(['log', '-1', '--format=%cI']);
const startedAt = new Date().toISOString();

function getVersionInfo() {
  return {
    version: pkg.version,
    commit,
    commitDate,
    // Kennung, an der das Frontend eine neue Version erkennt
    build: commit ? `${pkg.version}+${commit}` : pkg.version,
    startedAt
  };
}

let lastCheck = null;

async function checkForUpdate({ force = false } = {}) {
  if (!commit) {
    return { supported: false, reason: 'Keine Git-Installation – Updates nur manuell möglich.' };
  }
  if (!force && lastCheck && Date.now() - lastCheck.checkedAtMs < 10 * 60 * 1000) {
    return lastCheck.result;
  }

  await git(['fetch', '--quiet', 'origin'], 60000);
  const upstream = await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const behind = Number(await git(['rev-list', '--count', 'HEAD..@{u}']));
  const log = behind > 0 ? await git(['log', '--format=%h %s', 'HEAD..@{u}']) : '';
  const dirty = (await git(['status', '--porcelain', '--untracked-files=no'])) !== '';

  const result = {
    supported: true,
    upstream,
    current: commit,
    remote: await git(['rev-parse', '--short', '@{u}']),
    behind,
    updateAvailable: behind > 0,
    commits: log ? log.split('\n') : [],
    dirty,
    checkedAt: new Date().toISOString()
  };
  lastCheck = { checkedAtMs: Date.now(), result };
  return result;
}

// Startet dashboard-update.service im Hintergrund. Erfordert die
// sudoers-Regel aus scripts/install-autoupdate.sh.
function triggerUpdate() {
  return new Promise((resolve, reject) => {
    execFile(
      'sudo',
      ['-n', 'systemctl', 'start', '--no-block', 'dashboard-update.service'],
      { timeout: 15000 },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error(
            'Update konnte nicht gestartet werden. Wurde "sudo scripts/install-autoupdate.sh" ' +
            `auf dem Pi ausgeführt? (${(stderr || err.message).trim()})`
          ));
        }
        lastCheck = null;
        resolve();
      }
    );
  });
}

function readUpdateLog(lines = 30) {
  try {
    return fs.readFileSync(LOG_FILE, 'utf-8').trim().split('\n').slice(-lines);
  } catch (e) {
    return [];
  }
}

module.exports = { getVersionInfo, checkForUpdate, triggerUpdate, readUpdateLog };
