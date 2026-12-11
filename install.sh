#!/usr/bin/env bash
# ============================================================================
# install.sh — instala Singevery en Linux con un solo comando.
#
#   curl -fsSL https://raw.githubusercontent.com/Grizaceo/Singevery/main/install.sh | bash
#
# Qué hace:
#   1. Pregunta a GitHub cuál es la última publicación (beta o estable).
#   2. Descarga el paquete de Linux (.tar.gz, .deb o .AppImage).
#   3. Verifica el SHA-256 si la publicación trae el checksum.
#   4. Deja la app en ~/.local/share/singevery/, con el comando `singevery`
#      y un lanzador en el menú de aplicaciones.
#
# NO pide sudo: instala en tu usuario. Para una instalación de sistema
# (Debian/Ubuntu) usa el .deb: sudo apt install ./Singevery-<versión>-x64.deb
#
# Opciones:
#   --version X.Y.Z   Instala una versión concreta.
#   --channel beta    Fuerza una beta (por defecto: la más reciente, sea beta o no).
#   --channel stable  Solo la última versión sin sufijo "-beta".
#   --local           Instala el build de este repo (apps/desktop/release).
#   --prefix RUTA     Dónde instalar (por defecto ~/.local/share/singevery).
#   --uninstall       Quita la app (los ajustes quedan en ~/.config/singevery-desktop).
#   --yes             No pregunta nada.
#   -h, --help        Esta ayuda.
#
# Ajustes, caché y .env NO se tocan al desinstalar: viven en
# ~/.config/singevery-desktop/.
# ============================================================================
set -euo pipefail

REPO="Grizaceo/Singevery"
API="https://api.github.com/repos/$REPO"

PREFIX="${SINGEVERY_PREFIX:-$HOME/.local/share/singevery}"
BIN_DIR="$HOME/.local/bin"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
DESKTOP_DIR="$DATA_HOME/applications"
DESKTOP_FILE="$DESKTOP_DIR/singevery.desktop"
ICON_DIR="$DATA_HOME/icons/hicolor/256x256/apps"
ICON_FILE="$ICON_DIR/singevery.png"

VERSION=""
CHANNEL="any"
USE_LOCAL=0
UNINSTALL=0
ASSUME_YES=0

# Ruta del propio script. OJO: cuando el script llega por tubería
# ("curl ... | bash"), BASH_SOURCE no existe y con `set -u` referencing
# ${BASH_SOURCE[0]} aborta el script. $0 vale "bash" en ese caso, que es
# justo lo que se quiere: no estamos en el repo.
SCRIPT_PATH="${BASH_SOURCE[0]:-$0}"

# --------------------------------------------------------------------------
# Utilidades
# --------------------------------------------------------------------------
say()  { printf '%s\n' "$*"; }
step() { printf '\n\033[1;35m▸ %s\033[0m\n' "$*"; }
ok()   { printf '\033[0;32m  ✓ %s\033[0m\n' "$*"; }
warn() { printf '\033[0;33m  ! %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[0;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# Idioma de los mensajes: el mismo criterio que usa la app.
if [[ "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" == *[eE][sS]* ]]; then
  MSG_OK="Instalado"
  MSG_NEXT="Abre Singevery desde el lanzador (Super + Espacio en Omarchy) o con:"
  MSG_CMD="singevery"
else
  MSG_OK="Installed"
  MSG_NEXT="Open Singevery from the launcher (Super + Space on Omarchy) or run:"
  MSG_CMD="singevery"
fi

usage() {
  cat <<'EOF'
install.sh - instala Singevery en Linux con un solo comando.

  curl -fsSL https://raw.githubusercontent.com/Grizaceo/Singevery/main/install.sh | bash

Instala en ~/.local/share/singevery, crea el comando `singevery` y el lanzador
en el menú de aplicaciones. NO pide sudo.

Opciones:
  --version X.Y.Z   Instala una versión concreta.
  --channel beta    Fuerza una beta (por defecto: la más reciente, sea beta o no).
  --channel stable  Solo la última versión sin sufijo "-beta".
  --local           Instala el build de este repo (apps/desktop/release).
  --prefix RUTA     Dónde instalar (por defecto ~/.local/share/singevery).
  --uninstall       Quita la app (los ajustes quedan en ~/.config/singevery-desktop).
  --yes             No pregunta nada.
  -h, --help        Esta ayuda.

Los ajustes, la caché y el .env NO se tocan al desinstalar: viven en
~/.config/singevery-desktop/.
EOF
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Falta '$1' en el sistema. Instálalo y vuelve a intentarlo."
}

fetch() {
  # fetch <url> <salida>   (curl o wget, según lo que haya)
  local url="$1" out="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -H 'User-Agent: singevery-installer' -o "$out" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --user-agent=singevery-installer -O "$out" "$url"
  else
    die "Necesitas curl o wget para descargar la app."
  fi
}

fetch_text() {
  # fetch_text <url> -> stdout (sin User-Agent, la API de GitHub lo exige)
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -H 'User-Agent: singevery-installer' -H 'Accept: application/vnd.github+json' "$1"
  else
    wget -q --user-agent=singevery-installer -O - "$1"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}';
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}';
  else echo ""; fi
}

# --------------------------------------------------------------------------
# Argumentos
# --------------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="${2:-}"; shift 2 ;;
    --channel) CHANNEL="${2:-any}"; shift 2 ;;
    --local) USE_LOCAL=1; shift ;;
    --prefix) PREFIX="${2:-}"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "Opción desconocida: $1 (usa --help)" ;;
  esac
done

# --------------------------------------------------------------------------
# Desinstalar
# --------------------------------------------------------------------------
if [[ $UNINSTALL -eq 1 ]]; then
  step "Desinstalando Singevery"
  pkill -TERM -f "^$PREFIX/singevery( |$)" 2>/dev/null || true
  sleep 0.3
  rm -rf "$PREFIX"
  rm -f "$DESKTOP_FILE" "$ICON_FILE"
  [[ -L "$BIN_DIR/singevery" ]] && rm -f "$BIN_DIR/singevery"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
  ok "Singevery desinstalada. Tus ajustes siguen en ~/.config/singevery-desktop."
  exit 0
fi

# --------------------------------------------------------------------------
# ¿De dónde saco el paquete?
# --------------------------------------------------------------------------
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

ASSET_URL=""
ASSET_NAME=""
RELEASE_TAG=""

if [[ $USE_LOCAL -eq 1 ]]; then
  step "Buscando el build local"
  LOCAL_DIR="$(cd "$(dirname "${SCRIPT_PATH}")" && pwd)/apps/desktop/release"
  [[ -d "$LOCAL_DIR" ]] || die "No existe $LOCAL_DIR. Genera uno con: cd apps/desktop && npm run package:linux"
  # Mismo orden de preferencia que la descarga: .tar.gz (sin FUSE, sin sudo),
  # .deb y AppImage.
  ASSET_NAME="$(cd "$LOCAL_DIR" && ls -1 Singevery-*-x64.tar.gz 2>/dev/null | sort -V | tail -1)"
  [[ -n "$ASSET_NAME" ]] || ASSET_NAME="$(cd "$LOCAL_DIR" && ls -1 Singevery-*.deb 2>/dev/null | sort -V | tail -1)"
  [[ -n "$ASSET_NAME" ]] || ASSET_NAME="$(cd "$LOCAL_DIR" && ls -1 Singevery-*.AppImage 2>/dev/null | sort -V | tail -1)"
  [[ -n "$ASSET_NAME" ]] || die "No hay ningún paquete de Linux en $LOCAL_DIR. Ejecuta npm run package:linux primero."
  ASSET_URL="file://$(cd "$LOCAL_DIR" && pwd)/$ASSET_NAME"
  RELEASE_TAG="local"
  # La versión real se lee del package.json del repo: el tag "local" no dice
  # nada útil al usuario final.
  LOCAL_PKG="$LOCAL_DIR/../package.json"
  if [[ -f "$LOCAL_PKG" ]]; then
    INSTALLED_VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$LOCAL_PKG" | head -1)"
  fi
  INSTALLED_VERSION="${INSTALLED_VERSION:-local}"
else
  step "Buscando la última versión publicada"
  RELEASES="$(fetch_text "$API/releases?per_page=20")" \
    || die "No se pudo consultar GitHub. Descarga el AppImage a mano desde https://github.com/$REPO/releases"

  TAGS="$(printf '%s' "$RELEASES" | grep -o '"tag_name": *"[^"]*"' | sed 's/.*"tag_name": *"//; s/"$//')" || true
  [[ -n "$TAGS" ]] || die "GitHub no devolvió versiones publicadas."

  if [[ -n "$VERSION" ]]; then
    RELEASE_TAG="v$VERSION"
    printf '%s\n' "$TAGS" | grep -qx "$RELEASE_TAG" || RELEASE_TAG="$VERSION"
  else
    case "$CHANNEL" in
      stable) RELEASE_TAG="$(printf '%s\n' "$TAGS" | grep -v -- '-' | head -1)" ;;
      beta)   RELEASE_TAG="$(printf '%s\n' "$TAGS" | grep -- '-' | head -1)" ;;
      *)      RELEASE_TAG="$(printf '%s\n' "$TAGS" | head -1)" ;;
    esac
  fi
  [[ -n "$RELEASE_TAG" ]] || die "No hay ninguna versión para el canal '$CHANNEL'."

  RELEASE_JSON="$(fetch_text "$API/releases/tags/$RELEASE_TAG")" || die "No se pudo leer la publicación $RELEASE_TAG."
  # grep devuelve 1 si la publicación no trae assets: sin "| true" el script
  # moriría en silencio por culpa de `set -e`.
  URLS="$(printf '%s' "$RELEASE_JSON" | grep -o '"browser_download_url": *"[^"]*"' | sed 's/.*"browser_download_url": *"//; s/"$//' || true)"

  # El .tar.gz es el mejor para instalar en el usuario: no necesita FUSE ni
  # sudo y arranca más rápido que el AppImage. El .deb sirve si el usuario
  # prefiere una instalación de sistema; el AppImage es el último recurso.
  ASSET_URL="$(printf '%s\n' "$URLS" | grep -E '\.tar\.gz$' | head -1 || true)"
  if [[ -z "$ASSET_URL" ]]; then
    ASSET_URL="$(printf '%s\n' "$URLS" | grep -E '\.deb$' | head -1 || true)"
  fi
  if [[ -z "$ASSET_URL" ]]; then
    ASSET_URL="$(printf '%s\n' "$URLS" | grep -E '\.AppImage$' | head -1 || true)"
  fi
  [[ -n "$ASSET_URL" ]] || die "La publicación $RELEASE_TAG no trae un paquete de Linux."
  ASSET_NAME="${ASSET_URL##*/}"
fi

ok "$RELEASE_TAG — $ASSET_NAME"

# --------------------------------------------------------------------------
# Descarga (y checksum si existe)
# --------------------------------------------------------------------------
step "Descargando"
PKG="$TMP/$ASSET_NAME"
if [[ "$ASSET_URL" == file://* ]]; then
  cp "${ASSET_URL#file://}" "$PKG"
else
  fetch "$ASSET_URL" "$PKG" || die "Falló la descarga de $ASSET_NAME."
fi
ok "$(du -h "$PKG" | cut -f1)"

SUM_URL="$ASSET_URL.sha256.txt"
if [[ "$ASSET_URL" != file://* ]]; then
  if SUM="$(fetch_text "$SUM_URL" 2>/dev/null)" && [[ -n "$SUM" ]]; then
    EXPECTED="$(printf '%s' "$SUM" | awk '{print $1}')"
    ACTUAL="$(sha256_of "$PKG")"
    if [[ -n "$EXPECTED" && -n "$ACTUAL" ]]; then
      [[ "$EXPECTED" == "$ACTUAL" ]] || die "El checksum no coincide: el archivo pudo modificarse por el camino."
      ok "SHA-256 verificado"
    fi
  else
    warn "Esta publicación no trae checksum; se instala sin verificación."
  fi
fi

# --------------------------------------------------------------------------
# Desempaquetado
# --------------------------------------------------------------------------
step "Desempaquetando"
APPDIR="$TMP/app"
mkdir -p "$APPDIR"

case "$ASSET_NAME" in
  *.tar.gz)
    need_cmd tar
    tar -xzf "$PKG" -C "$APPDIR"
    # El tar.gz de electron-builder trae una carpeta con el nombre del paquete.
    INNER="$(find "$APPDIR" -maxdepth 1 -mindepth 1 -type d | head -1)"
    [[ -n "$INNER" ]] && APPDIR="$INNER"
    ;;
  *.deb)
    if command -v dpkg-deb >/dev/null 2>&1; then
      dpkg-deb -x "$PKG" "$APPDIR"
      INNER="$(find "$APPDIR" -path '*/opt/*' -maxdepth 3 -type d -name 'Singevery' | head -1)"
      [[ -n "$INNER" ]] && APPDIR="$INNER"
    else
      need_cmd ar
      ( cd "$APPDIR" && ar x "$PKG" )
      DATA="$(find "$APPDIR" -name 'data.tar.*' | head -1)"
      [[ -n "$DATA" ]] || die "El .deb no trae data.tar."
      case "$DATA" in
        *.xz)  tar -xJf "$DATA" -C "$APPDIR" ;;
        *.gz)  tar -xzf "$DATA" -C "$APPDIR" ;;
        *.zst) tar --zstd -xf "$DATA" -C "$APPDIR" ;;
        *)     tar -xf "$DATA" -C "$APPDIR" ;;
      esac
      INNER="$(find "$APPDIR" -path '*/opt/*' -maxdepth 3 -type d -name 'Singevery' | head -1)"
      [[ -n "$INNER" ]] && APPDIR="$INNER"
    fi
    ;;
  *.AppImage)
    chmod +x "$PKG"
    ( cd "$APPDIR" && "$PKG" --appimage-extract >/dev/null )
    APPDIR="$APPDIR/squashfs-root"
    ;;
  *)
    die "Formato desconocido: $ASSET_NAME"
    ;;
esac

[[ -x "$APPDIR/singevery" ]] || die "El paquete no contiene el ejecutable 'singevery'."

# --------------------------------------------------------------------------
# Instalación en el usuario
# --------------------------------------------------------------------------
step "Instalando en $PREFIX"
# Copia a un directorio nuevo y renombra: una instalación a medias nunca
# queda en el lugar de la buena (y la app puede estar corriendo).
rm -rf "$PREFIX.new"
mkdir -p "$PREFIX.new"
cp -a "$APPDIR/." "$PREFIX.new/"
rm -rf "$PREFIX"
mv "$PREFIX.new" "$PREFIX"
chmod +x "$PREFIX/singevery"

# Comando en el PATH (~/.local/bin/singevery)
mkdir -p "$BIN_DIR"
if [[ -e "$BIN_DIR/singevery" && ! -L "$BIN_DIR/singevery" ]]; then
  warn "$BIN_DIR/singevery ya existe y no es un enlace de Singevery; no se toca."
else
  ln -sfn "$PREFIX/singevery" "$BIN_DIR/singevery"
fi

# Icono: sale del propio repo (docs/icon.png) o del paquete. Se descarga a un
# temporal y se mueve encima: si la descarga falla se AVISA, pero nunca se
# borra un icono que ya estaba instalado.
mkdir -p "$ICON_DIR"
if [[ ! -f "$ICON_FILE" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${SCRIPT_PATH}")" && pwd)"
  if [[ -f "$SCRIPT_DIR/docs/icon.png" ]]; then
    cp "$SCRIPT_DIR/docs/icon.png" "$ICON_FILE"
  else
    ICON_URL="https://raw.githubusercontent.com/$REPO/${RELEASE_TAG}/docs/icon.png"
    if fetch "$ICON_URL" "$ICON_FILE.tmp" 2>/dev/null; then
      mv "$ICON_FILE.tmp" "$ICON_FILE"
    else
      rm -f "$ICON_FILE.tmp"
      warn "No se pudo bajar el icono; el lanzador quedará sin icono."
    fi
  fi
fi

# Lanzador. Se llama singevery.desktop a propósito: coincide con el app_id de
# la ventana (app.setDesktopName), así el escritorio asocia ventana, icono y
# atajos sin adivinar.
mkdir -p "$DESKTOP_DIR"
cat >"$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=Singevery
GenericName=Letras sincronizadas
Comment=Letra sincronizada tipo karaoke sobre tu escritorio
Exec="$PREFIX/singevery"
Icon=singevery
Terminal=false
Categories=AudioVideo;Audio;
Keywords=karaoke;letras;lyrics;teleprompter;cantar;
StartupNotify=true
StartupWMClass=singevery
EOF
chmod +x "$DESKTOP_FILE"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true

# --------------------------------------------------------------------------
# Resumen
# --------------------------------------------------------------------------
INSTALLED_VERSION="${INSTALLED_VERSION:-$RELEASE_TAG}"

step "$MSG_OK"
say "  $MSG_NEXT"
say "      $MSG_CMD"
say ""
say "  Ctrl+Alt+S  Cantar (SING)"
say "  Ctrl+Alt+T  Modo tangible (que los clics atraviesen el widget)"
say ""
say "  Ajustes y caché: ~/.config/singevery-desktop"
say "  Desinstalar: bash install.sh --uninstall"
say ""
ok "Singevery $INSTALLED_VERSION en $PREFIX"
