#!/usr/bin/env bash
# Compila el prototipo sin Gradle: aapt2 → javac → d8 → zip → zipalign → apksigner.
# Uso: ./build.sh [SDK_DIR]   (por defecto $ANDROID_HOME o ~/Android/Sdk)
# Salida: build/singevery-lockscreen-debug.apk
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SDK="${1:-${ANDROID_HOME:-$HOME/Android/Sdk}}"
BT="$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)"
PLATFORM="$SDK/platforms/android-34/android.jar"
[ -f "$PLATFORM" ] || { echo "Falta $PLATFORM"; exit 1; }

KS="${ANDROID_USER_HOME:-$HOME/.config/.android}/debug.keystore"
OUT="$HERE/build"
rm -rf "$OUT" && mkdir -p "$OUT/gen" "$OUT/classes"

echo "[1/6] recursos (aapt2 compile)"
"$BT/aapt2" compile --dir "$HERE/res" -o "$OUT/res.zip"

echo "[2/6] enlazar manifiesto y R.java (aapt2 link)"
"$BT/aapt2" link -I "$PLATFORM" --manifest "$HERE/AndroidManifest.xml" \
  --auto-add-overlay -R "$OUT/res.zip" --java "$OUT/gen" -o "$OUT/base.apk"

echo "[3/6] javac"
find "$HERE/src" "$OUT/gen" -name "*.java" > "$OUT/sources.txt"
javac --release 8 -Xlint:-options -classpath "$PLATFORM" -d "$OUT/classes" @"$OUT/sources.txt"

echo "[4/6] d8 (dex)"
find "$OUT/classes" -name "*.class" > "$OUT/classes.txt"
mapfile -t CLASSES < "$OUT/classes.txt"
"$BT/d8" --min-api 26 --lib "$PLATFORM" --output "$OUT" "${CLASSES[@]}"

echo "[5/6] empaquetar y alinear"
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT" && zip -q -j unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

echo "[6/6] firmar con la clave de depuración"
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:android \
  --ks-key-alias androiddebugkey --key-pass pass:android \
  --out "$OUT/singevery-lockscreen-debug.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify "$OUT/singevery-lockscreen-debug.apk" && echo "OK: $OUT/singevery-lockscreen-debug.apk"
