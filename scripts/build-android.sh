#!/usr/bin/env bash
# ============================================================
# بناء حزمة أندرويد TWA (WS-3.1) — مسار bubblewrap أو gradle يدوي
# المتطلبات: JDK 17 + Node 18+ (bubblewrap يدير تنزيل SDK تلقائيًا)
# الاستخدام:
#   YIJEEB_HOST=https://app.example.com ./scripts/build-android.sh
# ثم فعّل الربط على الخادم (docs/android.md §assetlinks):
#   ANDROID_PACKAGE_NAME=app.yijeeb.twa
#   ANDROID_CERT_FINGERPRINTS=<بصمة SHA-256 يطبعها هذا السكربت>
# ============================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PKG="${ANDROID_PACKAGE_NAME:-app.yijeeb.twa}"
PLACEHOLDER="https://app.yijeeb.example"

echo "== 1) عناصر النطاق =="
if [[ -n "${YIJEEB_HOST:-}" ]]; then
  echo "   استبدال $PLACEHOLDER → $YIJEEB_HOST"
  sed -i "s|$PLACEHOLDER|$YIJEEB_HOST|g" \
    android/app/src/main/AndroidManifest.xml \
    android/app/src/main/res/values/strings.xml \
    android/twa-manifest.json
else
  echo "   تنبيه: YIJEEB_HOST غير معرف — تبقى العناصر النائبة (بناء تجريبي فقط)"
fi

echo "== 2) فحص المتطلبات =="
command -v java >/dev/null || { echo "✗ JDK 17 مطلوب — ثبّته أولًا"; exit 1; }
java -version 2>&1 | head -1
command -v node >/dev/null || { echo "✗ Node مطلوب لـ bubblewrap"; exit 1; }

if [[ "${ANDROID_BUILD_MODE:-bubblewrap}" == "bubblewrap" ]]; then
  echo "== 3) البناء عبر bubblewrap (يدير Android SDK تلقائيًا) =="
  npx --yes @bubblewrap/cli build \
    --directory "$ROOT/android" \
    --skipPwaValidation
  APK="$ROOT/android/app-release-signed.apk"
else
  echo "== 3) البناء اليدوي gradle (يتطلب ANDROID_HOME) =="
  : "${ANDROID_HOME:?ANDROID_HOME مطلوب للبناء اليدوي}"
  (cd android && ./gradlew --no-daemon assembleRelease 2>/dev/null || gradle assembleRelease)
  APK="android/app/build/outputs/apk/release/app-release.apk"
fi

echo "== 4) التوقيع والبصمة =="
if [[ -n "${ANDROID_KEYSTORE:-}" && -f "$ANDROID_KEYSTORE" ]]; then
  echo "   keystore: $ANDROID_KEYSTORE (alias: ${ANDROID_KEY_ALIAS:-yijeeb})"
  "$JAVA_HOME/bin/keytool" -list -v -keystore "$ANDROID_KEYSTORE" \
    -alias "${ANDROID_KEY_ALIAS:-yijeeb}" 2>/dev/null \
    | awk '/SHA256:/ {print "   " $0}'
  cat <<NOTE

== 5) ربط الخادم (لا تُنسَ) ==
  أضف إلى .env:
    ANDROID_PACKAGE_NAME=$PKG
    ANDROID_CERT_FINGERPRINTS=<البصمة أعلاه>
  ثم أعد نشر الخادم وتحقق:
    curl -s https://<نطاقك>/.well-known/assetlinks.json | python3 -m json.tool
    adb install $APK
    adb shell pm verify-app-links --re-verify $PKG
    adb shell pm get-app-links $PKG   # يجب: verified
NOTE
else
  echo "   ✗ ANDROID_KEYSTORE غير معرف — لن يُنتج بناءً موقّعًا"
  echo "   ولّد مفتاحًا: keytool -genkeypair -v -keystore yijeeb-android.keystore -alias yijeeb -keyalg RSA -keysize 2048 -validity 10000"
fi

echo "== اكتمل البناء =="
ls -la "$APK" 2>/dev/null || true
