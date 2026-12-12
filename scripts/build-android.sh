#!/usr/bin/env bash
# ============================================================
# بناء حزمة أندرويد TWA (WS-3.1) — مسار bubblewrap أو gradle يدوي
# المتطلبات: JDK 17 + Node 18+ (bubblewrap يدير تنزيل SDK تلقائيًا؛
#            Gradle Wrapper مضمّن في android/ فلا حاجة لتثبيت Gradle)
# الاستخدام:
#   YIJEEB_HOST=https://app.example.com ANDROID_PACKAGE_NAME=app.yijeeb.twa \
#     ./scripts/build-android.sh
# ثم فعّل الربط على الخادم (docs/android.md §assetlinks):
#   ANDROID_PACKAGE_NAME=app.yijeeb.twa
#   ANDROID_CERT_FINGERPRINTS=<بصمة SHA-256 يطبعها هذا السكربت>
# ============================================================
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PKG="${ANDROID_PACKAGE_NAME:-app.yijeeb.twa}"
PLACEHOLDER_HOST="https://app.yijeeb.example"
# إصلاح: مرشح النوايا يعلن android:host بلا مخطط — استبدال العنوان الكامل وحده
# كان يتركه على النطاق الوهمي فيفشل تحقق App Links رغم نجاح البناء
PLACEHOLDER_HOSTNAME="app.yijeeb.example"
PLACEHOLDER_PKG="app.yijeeb.twa"

echo "== 1) عناصر النطاق ومعرّف الحزمة =="
# نسخ احتياطية قبل أي تعديل — تُستعاد بالعناصر النائبة عند خروج السكربت
# (حتى لا تُلزَم ملفات بنطاق إنتاجي داخل المستودع)
TMPBACKUP="$(mktemp -d)"
trap 'cp "$TMPBACKUP"/AndroidManifest.xml "$ROOT/android/app/src/main/AndroidManifest.xml" 2>/dev/null; cp "$TMPBACKUP"/strings.xml "$ROOT/android/app/src/main/res/values/strings.xml" 2>/dev/null; cp "$TMPBACKUP"/twa-manifest.json "$ROOT/android/twa-manifest.json" 2>/dev/null; rm -rf "$TMPBACKUP"' EXIT
cp android/app/src/main/AndroidManifest.xml "$TMPBACKUP/" 2>/dev/null
cp android/app/src/main/res/values/strings.xml "$TMPBACKUP/" 2>/dev/null
cp android/twa-manifest.json "$TMPBACKUP/" 2>/dev/null
if [[ -n "${YIJEEB_HOST:-}" ]]; then
  # اسم المضيف المجرد (بلا مخطط ولا مائل نهائي) لسمة android:host
  HOST_NAME="${YIJEEB_HOST#http://}"; HOST_NAME="${HOST_NAME#https://}"; HOST_NAME="${HOST_NAME%%/*}"
  if [[ -z "$HOST_NAME" ]]; then echo "✗ YIJEEB_HOST لا يحوي اسم مضيف صالحًا: $YIJEEB_HOST"; exit 1; fi
  echo "   استبدال النطاق $PLACEHOLDER_HOST → $YIJEEB_HOST (وأسماء المضيف المجردة → $HOST_NAME)"
  sed -i "s|$PLACEHOLDER_HOST|$YIJEEB_HOST|g; s|$PLACEHOLDER_HOSTNAME|$HOST_NAME|g" \
    android/app/src/main/AndroidManifest.xml \
    android/app/src/main/res/values/strings.xml \
    android/twa-manifest.json
else
  echo "   تنبيه: YIJEEB_HOST غير معرف — تبقى العناصر النائبة (بناء تجريبي فقط)"
fi
# معرّف الحزمة يجب أن يطابق ANDROID_PACKAGE_NAME على الخادم — وإلا يفشل تحقق assetlinks
if [[ "$PKG" != "$PLACEHOLDER_PKG" ]]; then
  echo "   استبدال معرّف الحزمة $PLACEHOLDER_PKG → $PKG"
  sed -i "s|$PLACEHOLDER_PKG|$PKG|g" \
    android/app/build.gradle \
    android/app/src/main/AndroidManifest.xml \
    android/twa-manifest.json
else
  echo "   معرّف الحزمة: $PKG (افتراضي — مطابق للعناصر النائبة)"
fi

echo "== 2) فحص المتطلبات =="
command -v java >/dev/null || { echo "✗ JDK 17 مطلوب — ثبّته أولًا"; exit 1; }
java -version 2>&1 | head -1
command -v node >/dev/null || { echo "✗ Node مطلوب لـ bubblewrap"; exit 1; }
if [[ ! -x android/gradlew ]]; then
  echo "   gradlew مفقود — محاولة توليده محليًا (يتطلب gradle مثبتًا)"
  command -v gradle >/dev/null && (cd android && gradle wrapper --gradle-version 8.7) \
    || { echo "✗ android/gradlew مفقود ولا يمكن توليده — ثبّت Gradle أو استأنف الملف من المستودع"; exit 1; }
fi

if [[ "${ANDROID_BUILD_MODE:-bubblewrap}" == "bubblewrap" ]]; then
  echo "== 3) البناء عبر bubblewrap (يدير Android SDK تلقائيًا) =="
  npx --yes @bubblewrap/cli build \
    --directory "$ROOT/android" \
    --skipPwaValidation
  APK="$ROOT/android/app-release-signed.apk"
else
  echo "== 3) البناء اليدوي gradle عبر الـWrapper المضمّن (يتطلب ANDROID_HOME) =="
  : "${ANDROID_HOME:?ANDROID_HOME مطلوب للبناء اليدوي}"
  (cd android && ./gradlew --no-daemon assembleRelease)
  APK="$ROOT/android/app/build/outputs/apk/release/app-release-unsigned.apk"
  [[ -f "$APK" ]] || APK="$ROOT/android/app/build/outputs/apk/release/app-release.apk"
fi

echo "== 4) التوقيع والبصمة =="
if [[ -n "${ANDROID_KEYSTORE:-}" && -f "$ANDROID_KEYSTORE" ]]; then
  echo "   keystore: $ANDROID_KEYSTORE (alias: ${ANDROID_KEY_ALIAS:-yijeeb})"
  : "${ANDROID_KEYSTORE_PASS:?ANDROID_KEYSTORE_PASS مطلوب للتوقيع}"
  # apksigner من build-tools المثبتة (توقيع v1+v2 يفحصه apksigner verify)
  APKSIGNER="$(ls -1 "${ANDROID_HOME:-}"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1 || true)"
  if [[ -n "$APKSIGNER" && "${ANDROID_BUILD_MODE:-bubblewrap}" != "bubblewrap" ]]; then
    UNSIGNED="$APK"
    APK="${APK%-unsigned.apk}-signed.apk"
    cp "$UNSIGNED" "$APK"
    "$APKSIGNER" sign \
      --ks "$ANDROID_KEYSTORE" --ks-key-alias "${ANDROID_KEY_ALIAS:-yijeeb}" \
      --ks-pass "pass:${ANDROID_KEYSTORE_PASS}" \
      ${ANDROID_KEY_PASS:+--key-pass "pass:$ANDROID_KEY_PASS"} \
      --out "$APK" "$UNSIGNED"
    "$APKSIGNER" verify --print-certs "$APK" | sed 's/^/   /'
    rm -f "$UNSIGNED"
    echo "   ✓ موقّع ومُتحقق: $APK"
  else
    echo "   (التوقيع تم عبر bubblewrap أو apksigner غير متوفر — التحقق بـ apksigner verify)"
  fi
  KEYTOOL="$(command -v keytool || true)"
  if [[ -z "$KEYTOOL" && -n "${JAVA_HOME:-}" ]]; then KEYTOOL="$JAVA_HOME/bin/keytool"; fi
  "$KEYTOOL" -list -v -keystore "$ANDROID_KEYSTORE" \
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
