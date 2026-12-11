const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');

/**
 * Busca un 7-Zip usable para inspeccionar/empaquetar.
 *
 * En Windows el cache de electron-builder trae 7za.exe (es lo que usa el
 * propio NSIS); en Linux se busca 7za/7z en el PATH. Se generan dos rutas:
 * - cache de electron-builder bajo %LOCALAPPDATA%
 * - cache bajo $HOME/.cache (entornos Linux/Docker)
 */
function findExecutable(root, filename, depth = 6) {
  if (!root || depth < 0 || !fs.existsSync(root)) return null;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const candidate = path.join(root, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) return candidate;
      if (entry.isDirectory()) {
        const nested = findExecutable(candidate, filename, depth - 1);
        if (nested) return nested;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function findSevenZip() {
  const cacheRoot = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache')
    : '';
  const fromCache = process.platform === 'win32' ? findExecutable(cacheRoot, '7za.exe') : null;
  if (fromCache) return fromCache;
  // Entornos no-Windows (Docker): 7za puede estar en el cache de
  // electron-builder bajo ~/.cache o en el PATH (p7zip-full).
  const homeCache = process.env.HOME
    ? path.join(process.env.HOME, '.cache', 'electron-builder', 'Cache')
    : '';
  const fromHome = process.platform === 'win32' ? findExecutable(homeCache, '7za.exe') : null;
  if (fromHome) return fromHome;
  for (const name of ['7za', '7z']) {
    const which = childProcess.spawnSync(
      process.platform === 'win32' ? 'where' : 'which',
      [name],
      { encoding: 'utf8' },
    );
    if (which.status === 0 && which.stdout.trim()) {
      const candidate = which.stdout.trim().split(/\r?\n/)[0];
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

module.exports = { findSevenZip, findExecutable };
