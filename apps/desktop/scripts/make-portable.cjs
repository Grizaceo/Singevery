const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { findSevenZip } = require('./find-7za.cjs');

/**
 * make-portable.cjs — arma el ZIP portable de Windows.
 *
 * ¿Por qué otro artefacto si ya hay un Setup.exe (NSIS)?
 *  - El Setup.exe instala en el sistema y, al ir sin firmar, Windows muestra
 *    el aviso de SmartScreen ("Windows protegió tu PC"). Para probar la app
 *    en el equipo de otra persona eso es un muro.
 *  - El portable es un zip: se descomprime y se ejecuta. Sin instalador, sin
 *    permisos de administrador, sin registro de Windows y sin SmartScreen.
 *
 * Se arma desde release/win-unpacked (la carpeta que electron-builder deja
 * lista antes de empaquetar el NSIS), así que el portable y el instalador
 * llevan EXACTAMENTE el mismo código.
 *
 * Uso: node scripts/make-portable.cjs
 */

const appRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
const releaseDir = path.join(appRoot, 'release');
const unpacked = path.join(releaseDir, 'win-unpacked');
const portableName = `Singevery-Portable-${pkg.version}.zip`;
const portablePath = path.join(releaseDir, portableName);

function fail(message) {
  process.stderr.write(`[portable] ERROR: ${message}\n`);
  process.exit(1);
}

if (!fs.existsSync(unpacked)) {
  fail('no existe release/win-unpacked; ejecuta antes: npm run package');
}

const required = [
  path.join(unpacked, 'Singevery.exe'),
  path.join(unpacked, 'resources', 'app.asar'),
  path.join(unpacked, 'GUIA_DE_USO.md'),
];
for (const file of required) {
  if (!fs.existsSync(file)) {
    fail(`falta ${path.relative(appRoot, file)} en win-unpacked`);
  }
}

const sevenZip = findSevenZip();
if (!sevenZip) {
  fail('no se encontró 7-Zip (7za/7z) para comprimir el portable');
}

// Mismo control que el paquete instalador: el portable debe salir del build
// ACTUAL. Un win-unpacked viejo produciría un portable que "funciona" pero
// lleva código de la versión anterior, y el tester reportaría bugs ya
// corregidos.
const evidence = childProcess.spawnSync(
  process.execPath,
  [path.join(__dirname, 'verify-build-evidence.cjs'), unpacked],
  { stdio: 'inherit', windowsHide: true },
);
if (evidence.status !== 0) {
  fail('el win-unpacked no corresponde al build actual; ejecuta npm run package antes');
}

// Los .env no pueden viajar en ningún artefacto que se reparta: el token de
// AudD en texto plano convertiría el ZIP en una credencial compartida.
function findDotEnv(dir, depth = 4) {
  if (depth < 0 || !fs.existsSync(dir)) return [];
  const hits = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (/^\.env(\.|$)/i.test(entry.name)) hits.push(full);
    else if (entry.isDirectory() && entry.name !== 'node_modules') hits.push(...findDotEnv(full, depth - 1));
  }
  return hits;
}
const dotEnvs = findDotEnv(unpacked);
if (dotEnvs.length) {
  fail(`win-unpacked contiene ${dotEnvs.map((f) => path.relative(unpacked, f)).join(', ')} (credenciales)`);
}

// Se listan las entradas de primer nivel para que el zip quede con los
// archivos EN LA RAÍZ (al descomprimir, Singevery.exe queda junto a todo lo
// demás y se puede ejecutar sin más).
const entries = fs
  .readdirSync(unpacked, { withFileTypes: true })
  .filter((entry) => !entry.name.startsWith('.'))
  .map((entry) => entry.name);

if (fs.existsSync(portablePath)) fs.rmSync(portablePath);
const args = ['a', '-tzip', '-mx=5', '-bso0', '-bsp0', portablePath, ...entries];
const result = childProcess.spawnSync(sevenZip, args, {
  cwd: unpacked,
  stdio: 'inherit',
  windowsHide: true,
});
if (result.status !== 0) fail('7-Zip falló al comprimir el portable');

// Verificación del contenido real: un zip que se abre pero no tiene la app
// es peor que no tener zip.
const listing = childProcess.spawnSync(sevenZip, ['l', '-slt', portablePath], {
  encoding: 'utf8',
  maxBuffer: 50 * 1024 * 1024,
  windowsHide: true,
});
if (listing.status !== 0) fail('no se pudo inspeccionar el zip portable');
const normalized = listing.stdout.replace(/\//g, '\\');
for (const requiredPath of ['Singevery.exe', 'resources\\app.asar', 'GUIA_DE_USO.md']) {
  if (!normalized.includes(`Path = ${requiredPath}`)) {
    fail(`el portable no contiene ${requiredPath}`);
  }
}

const size = fs.statSync(portablePath).size;
if (size < 20_000_000) fail(`el portable parece incompleto (${size} bytes)`);

const digest = crypto.createHash('sha256').update(fs.readFileSync(portablePath)).digest('hex');
fs.writeFileSync(`${portablePath}.sha256.txt`, `${digest}  ${portableName}\n`, 'utf8');

process.stdout.write(`[portable] Portable verificado: ${portableName}\n`);
process.stdout.write(`[portable] SHA-256: ${digest}\n`);
