# Correr en Windows (captura de audio del sistema)

Para capturar lo que suena en Spotify/navegador **de Windows** hay que correr la
app **nativa en Windows**: desde WSL, WSLg no puede "oír" el audio de las apps
de Windows. (En Linux nativo el loopback sí funciona: ver `LINUX.md`.)

> El micrófono sí funciona en WSL (ver el botón "Micrófono"); esta guía es para
> el audio de sistema con loopback.

## 0. Requisitos en Windows

- **Node.js 22.12+** instalado en Windows (no el de WSL): https://nodejs.org
  (Electron 43 lo exige en `engines`; con Node 20, `npm ci` falla.)
- Verifica en **PowerShell** (no en la terminal de WSL): `node -v` y `npm -v`.

## 1. Tener el código en una carpeta nativa de Windows

`node_modules` de WSL (Linux) **no sirve** en Windows: hay que instalar aparte.
Elige una opción:

- **A) Copiar el working tree actual** (incluye los cambios locales no
  commiteados: re-sync automático, furigana/romaji, medidor de nivel). En
  PowerShell:
  ```powershell
  robocopy \\wsl.localhost\<TU_DISTRO>\home\gris\.hermes\workspace\repos\Espejo-teleprompter C:\dev\Espejo-teleprompter /E /XD node_modules dist dist-electron release .git
  ```
  (reemplaza `<TU_DISTRO>`, p. ej. `Ubuntu`). Copiar a `C:\dev\...` evita la
  lentitud/errores de instalar sobre rutas `\\wsl.localhost`.

- **B) Clonar de GitHub** (⚠️ trae solo lo que esté *pusheado*; hoy los cambios
  locales no están subidos):
  ```powershell
  git clone https://github.com/Grizaceo/Singevery.git C:\dev\Singevery
  ```

## 2. Configurar el token de AudD

Crea `C:\dev\Singevery\.env` (raíz del repo) con:
```
AUDD_API_TOKEN=tu_token_de_audd
```
(El que ya usas en WSL sirve. Sin token, AudD usa el plan anónimo, muy limitado.)

## 3. Instalar y correr (dev)

En PowerShell, dentro de `C:\dev\Singevery\apps\desktop`:
```powershell
npm install
npm run dev:electron
```

- `npm run dev:electron` en Windows usa **GPU habilitada** (overlay transparente).
  No uses scripts viejos con `ELECTRON_DISABLE_GPU=1` — la ventana quedaría negra.
- Si tras **Ctrl+C** no vuelve a abrir: `npm run dev:kill` y luego `npm run dev:electron`.
- Al abrir, click en **"Audio sistema"**: el handler de Electron concede pantalla
  + `loopback` automáticamente y empieza a capturar lo que suena.
- El **medidor de nivel** (▰▰▰▱▱) muestra si llega señal. Si está en rojo/▱▱▱▱▱:
  sube el volumen de Windows o reproduce música.

## 3.5. Accesos directos del Escritorio (recomendado)

Para no abrir PowerShell cada vez, hay dos lanzadores en `apps/desktop/scripts`:

- **`launch.cmd`** — compila (`npm run build`) y abre la app en modo producción.
  Acepta `--skip-build` para abrir sin recompilar.
- **`launch-dev.cmd`** — abre en modo desarrollo (Vite + Electron, hot-reload).

Ambos hacen `npm install` automáticamente si falta `node_modules`.

Para crear (o regenerar) los accesos directos **Singevery** y **Singevery (dev)**
en el Escritorio:

```powershell
cd apps\desktop
powershell -ExecutionPolicy Bypass -File scripts\create-shortcuts.ps1
```

También existe `npm start` (equivale a compilar + abrir en producción).

## 4. Empaquetar un .exe (opcional)

```powershell
npm run package
```
Genera el instalador en `apps\desktop\release\Singevery-Setup-<version>.exe`
(NSIS x64, según `electron-builder.yml`; la versión sale de `package.json`).
Incluye el diccionario de kuromoji para que el furigana funcione en la app
empaquetada.

Para entregarlo a terceros usa `npm run package:full`, que además recompila el
sidecar SMTC **autocontenido** — si no, el equipo destino necesita .NET 8
instalado o pierde la sincronía por SMTC.

### Versión portable (sin instalador)

```powershell
npm run package:portable
```

Genera `apps\desktop\release\Singevery-Portable-<version>.zip`: el mismo
`win-unpacked` comprimido. Quien solo quiere **probar** la app lo descomprime y
ejecuta `Singevery.exe`: sin instalador, sin permisos de administrador y sin el
aviso de SmartScreen que da el Setup.exe al ir sin firmar. El zip y el
instalador llevan exactamente el mismo código.

### Instalar en el equipo de otra persona (un comando)

```powershell
irm https://raw.githubusercontent.com/Grizaceo/Singevery/main/install.ps1 | iex
```

Descarga la portable publicada, la deja en `%LOCALAPPDATA%\Singevery` y crea
los accesos directos del menú de inicio y del escritorio. Para desinstalar:

```powershell
irm https://raw.githubusercontent.com/Grizaceo/Singevery/main/install.ps1 -OutFile install.ps1; ./install.ps1 -Uninstall
```

## 5. SMTC — el reproductor del SO como reloj maestro (recomendado)

El **sidecar SMTC** (C# / .NET 8) lee la sesión de medios de Windows
(Spotify, YouTube/YT Music en el navegador, etc.) y la convierte en el reloj
maestro de la app: metadata + playhead real + play/pausa/seek/skip con eventos,
**sin capturar audio ni gastar AudD**. AudD queda como fallback (vinilo, en
vivo, web sin SMTC, micrófono). Detalles del protocolo en
`native/smtc/README.md`.

### Compilar el sidecar (una sola vez, requiere .NET 8 SDK)

Instala el **SDK de .NET 8** (https://dotnet.microsoft.com) y, desde la raíz
del repo en **PowerShell**:

```powershell
./native/smtc/build.ps1
# equivalente manual: cd native/smtc ; dotnet publish -c Release -r win-x64 --self-contained false -o dist
```

Genera `native/smtc/dist/espejo-smtc.exe` (win-x64, *framework-dependent*:
necesita el runtime de .NET 8 en la máquina). Compílalo en Windows; no se
compila desde WSL/Linux.

### Conectar con la app (autodetección)

La app resuelve la ruta del sidecar en este orden (`smtcPath.ts`):

1. `SMTC_SIDECAR` (ruta explícita, opcional):
   ```powershell
   $env:SMTC_SIDECAR="C:\dev\Singevery\native\smtc\dist\espejo-smtc.exe"
   ```
2. **Autodetección**: sin la env, busca `native/smtc/dist/espejo-smtc.exe` bajo
   el repo. Si compilaste con el script, **no hace falta** configurar nada.
3. Si no existe, SMTC queda fuera y la app usa AudD. Fuera de Windows es no-op.

### Smoke test

Con el sidecar compilado y la app corriendo (`npm run dev:electron`),
reproduce algo en Spotify o en el navegador: play/pausa/seek/skip deben seguir
al instante sin deriva, y la metadata dispara el prefetch de la letra a la
caché. Mira la consola del main: `[smtc]` indica estado; si dice "sidecar no
encontrado", revisa la ruta o compílalo.

## HUD: regresión al minimizar Chrome y resize

El asa y la letra son elementos del mismo `BrowserWindow`, no ventanas hijas
ancladas a Chrome. El asa ahora conserva contraste en reposo y en modo fantasma;
el HUD admite redimensionado desde las cuatro esquinas, con la opuesta fija y
mínimo de 320×200. Las esquinas no interceptan clics con la chrome oculta.

Validación local (no sustituye Windows): `npm test -- --maxWorkers=1`,
`npm run build` y `python tests/run_hud_corners.py`. Esta última requiere Chromium,
Python `websockets` y `TMPDIR`; usa componentes/CSS reales con IPC sintético y un
perfil headless aislado, no abre el navegador personal.

**Pendiente de validación nativa:** reproducir música en Chrome con SingEvery
expandido; minimizar/restaurar Chrome sobre escritorio claro y oscuro, tanto en
modo normal como fantasma. El asa debe seguir dibujada y permitir recuperar y
mover el HUD. Probar también agrandar/achicar desde cada esquina, llegar al mínimo
y repetir en un segundo monitor con distinto escalado. La prueba headless no
valida DWM, z-order, click-through nativo ni empaquetado Windows. La mejora de
contraste no demuestra por sí sola la causa del reporte original.

## Troubleshooting

| Síntoma | Causa / solución |
|---|---|
| No abre tras Ctrl+C / exit code 1 | Proceso colgado: `npm run dev:kill` y `npm run dev:electron`. |
| Ventana negra (sin transparencia) | GPU deshabilitada (`ELECTRON_DISABLE_GPU=1`). Usa `npm run dev:electron` en Windows. |
| "No se capturó audio del sistema" | El loopback necesita algo **sonando**. Reproduce música y sube el volumen. |
| Medidor en silencio (▱▱▱▱▱ rojo) | Volumen del sistema bajo o nada reproduciéndose. |
| "AudD #900/#901" | Falta token o cuota agotada → revisa `.env`. |
| No reconoce la canción | Señal baja (mira el medidor) o no está en la base de AudD. |
| `[smtc] sidecar no encontrado` | No compilaste el sidecar (paso 5) o la ruta `SMTC_SIDECAR` apunta mal. |
| Deriva o no sigue seek/skip | SMTC no está activo; sin él la app depende de AudD (más lento y con deriva). Compila el sidecar. |
