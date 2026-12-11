# ============================================================================
# install.ps1 - instala Singevery en Windows con un solo comando.
#
#   irm https://raw.githubusercontent.com/Grizaceo/Singevery/main/install.ps1 | iex
#
# Que hace:
#   1. Pregunta a GitHub cual es la ultima publicacion.
#   2. Descarga el paquete PORTABLE (zip): no instala nada en el sistema, no
#      pide permisos de administrador y NO dispara el aviso de SmartScreen
#      (a diferencia del Setup.exe, que si lo dispara por ir sin firmar).
#   3. Lo deja en %LOCALAPPDATA%\Singevery y crea accesos directos en el
#      menu de inicio y en el escritorio.
#
# Si prefieres el instalador clasico (con menu de desinstalacion), ejecuta el
# Setup.exe de la publicacion: https://github.com/Grizaceo/Singevery/releases
#
# Opciones:
#   -Version X.Y.Z     Instala una version concreta.
#   -Channel beta      Fuerza una beta (por defecto: la mas reciente).
#   -Channel stable    Solo la ultima version sin sufijo "-beta".
#   -Dir RUTA          Donde instalar (por defecto %LOCALAPPDATA%\Singevery).
#   -Uninstall         Quita la app (los ajustes quedan en %APPDATA%\Singevery).
#   -Launch            Arranca Singevery al terminar.
#   -Help              Esta ayuda.
# ============================================================================
[CmdletBinding()]
param(
  [string]$Version,
  [ValidateSet('any', 'stable', 'beta')]
  [string]$Channel = 'any',
  [string]$Dir,
  [switch]$Uninstall,
  [switch]$Launch,
  [switch]$Help
)

$ErrorActionPreference = 'Stop'
$Repo = 'Grizaceo/Singevery'
$Api = "https://api.github.com/repos/$Repo"
$Headers = @{ 'User-Agent' = 'singevery-installer'; 'Accept' = 'application/vnd.github+json' }

if (-not $Dir) { $Dir = Join-Path $env:LOCALAPPDATA 'Singevery' }
$StartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$Desktop = [Environment]::GetFolderPath('Desktop')

function Say  { param($m) Write-Host $m }
function Step { param($m) Write-Host "`n> $m" -ForegroundColor Magenta }
function Ok   { param($m) Write-Host "  [ok] $m" -ForegroundColor Green }
function Warn { param($m) Write-Host "  [!] $m"  -ForegroundColor Yellow }
function Die  { param($m) Write-Host "  [x] $m" -ForegroundColor Red; exit 1 }

if ($Help) {
  if ($PSCommandPath) {
    Get-Content $PSCommandPath | Select-Object -Skip 1 -First 30 | ForEach-Object { $_ -replace '^# ?', '' }
  } else {
    Write-Host 'install.ps1 - instalador de Singevery para Windows.'
    Write-Host 'Uso:  irm https://raw.githubusercontent.com/Grizaceo/Singevery/main/install.ps1 | iex'
    Write-Host 'Params: -Version -Channel -Dir -Uninstall -Launch'
  }
  exit 0
}

# ---------------------------------------------------------------------------
# Desinstalar
# ---------------------------------------------------------------------------
if ($Uninstall) {
  Step 'Desinstalando Singevery'
  Get-Process -Name 'Singevery' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 300
  if (Test-Path $Dir) { Remove-Item -Recurse -Force $Dir }
  Get-ChildItem $StartMenu -Filter 'Singevery*.lnk' -ErrorAction SilentlyContinue | Remove-Item -Force
  Get-ChildItem $Desktop -Filter 'Singevery*.lnk' -ErrorAction SilentlyContinue | Remove-Item -Force
  Ok 'Singevery desinstalada. Tus ajustes siguen en %APPDATA%\singevery-desktop.'
  exit 0
}

# ---------------------------------------------------------------------------
# Que publicacion usamos
# ---------------------------------------------------------------------------
Step 'Buscando la ultima version publicada'
try {
  $releases = Invoke-RestMethod -Uri "$Api/releases?per_page=20" -Headers $Headers
} catch {
  Die "No se pudo consultar GitHub. Descarga el portable a mano desde https://github.com/$Repo/releases"
}

if ($Version) {
  $tag = "v$Version"
  $release = $releases | Where-Object { $_.tag_name -eq $tag -or $_.tag_name -eq $Version } | Select-Object -First 1
  if (-not $release) { Die "No existe la version $Version." }
} else {
  switch ($Channel) {
    'stable' { $release = $releases | Where-Object { $_.tag_name -notmatch '-' } | Select-Object -First 1 }
    'beta'   { $release = $releases | Where-Object { $_.tag_name -match '-' } | Select-Object -First 1 }
    default  { $release = $releases | Select-Object -First 1 }
  }
}
if (-not $release) { Die "No hay ninguna version para el canal '$Channel'." }

$assets = $release.assets
$portable = $assets | Where-Object { $_.name -match '^Singevery-Portable-.*\.zip$' } | Select-Object -First 1
if (-not $portable) {
  Die "La publicacion $($release.tag_name) no trae el portable. Usa el Setup.exe de la pagina de releases."
}
Ok "$($release.tag_name) - $($portable.name)"

# ---------------------------------------------------------------------------
# Descarga y verificacion
# ---------------------------------------------------------------------------
Step 'Descargando'
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("singevery-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
try {
  $zip = Join-Path $tmp $portable.name
  Invoke-WebRequest -Uri $portable.browser_download_url -OutFile $zip -UseBasicParsing

  $sumAsset = $assets | Where-Object { $_.name -eq "$($portable.name).sha256.txt" } | Select-Object -First 1
  if ($sumAsset) {
    $expected = ((Invoke-WebRequest -Uri $sumAsset.browser_download_url -UseBasicParsing).Content -split '\s+')[0]
    $actual = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower()
    if ($expected -and $expected.ToLower() -ne $actual) {
      Die 'El checksum no coincide: el archivo pudo modificarse por el camino.'
    }
    Ok 'SHA-256 verificado'
  } else {
    Warn 'Esta publicacion no trae checksum; se instala sin verificacion.'
  }

  # -------------------------------------------------------------------------
  # Extraccion e instalacion
  # -------------------------------------------------------------------------
  Step "Instalando en $Dir"
  Get-Process -Name 'Singevery' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 300
  if (Test-Path $Dir) { Remove-Item -Recurse -Force $Dir }
  New-Item -ItemType Directory -Path $Dir -Force | Out-Null
  Expand-Archive -Path $zip -DestinationPath $Dir -Force

  $exe = Join-Path $Dir 'Singevery.exe'
  if (-not (Test-Path $exe)) { Die "El portable no contiene Singevery.exe." }

  # Accesos directos (Inicio + escritorio).
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut((Join-Path $StartMenu 'Singevery.lnk'))
  $shortcut.TargetPath = $exe
  $shortcut.WorkingDirectory = $Dir
  $shortcut.Description = 'Letra sincronizada tipo karaoke sobre tu escritorio'
  $shortcut.Save()

  $desktopLink = Join-Path $Desktop 'Singevery.lnk'
  $shortcut2 = $shell.CreateShortcut($desktopLink)
  $shortcut2.TargetPath = $exe
  $shortcut2.WorkingDirectory = $Dir
  $shortcut2.Description = 'Letra sincronizada tipo karaoke sobre tu escritorio'
  $shortcut2.Save()

  Step 'Instalado'
  Say "  Abre Singevery desde el menu de inicio o el escritorio."
  Say "      Ctrl+Alt+S  Cantar (SING)"
  Say "      Ctrl+Alt+T  Modo tangible (que los clics atraviesen el widget)"
  Say ''
  Say '  Ajustes y cache: %APPDATA%\singevery-desktop'
  Say '  Desinstalar:  irm https://raw.githubusercontent.com/Grizaceo/Singevery/main/install.ps1 -OutFile install.ps1; ./install.ps1 -Uninstall'
  Say ''
  Ok "Singevery $($release.tag_name) en $Dir"

  if ($Launch) { Start-Process $exe }
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
