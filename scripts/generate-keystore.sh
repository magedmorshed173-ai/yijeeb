#!/usr/bin/env bash
# ============================================================
# توليد مخزن مفاتيح إنتاجي لتوقيع حزمة أندرويد (WS-3.1 / خطوة النشر)
# الاستخدام:
#   ANDROID_KEYSTORE=/path/yijeeb-android.keystore \
#   ANDROID_KEY_ALIAS=yijeeb \
#   ANDROID_KEYSTORE_PASS='<سر قوي>' \
#   ./scripts/generate-keystore.sh
# ملاحظات:
#   - المخزن PKCS12، RSA-2048، صلاحية 10000 يوم (متطلب Play).
#   - احتفظ بالملف وسرّه في مكان آمن خارج المستودع — فقدانه = فقدان
#     تحديثات التطبيق (لا يمكن نشر تحديث بنفس معرّف الحزمة بمفتاح آخر).
#   - البصمة التي سيطبعها هذا السكربت تُضاف إلى ANDROID_CERT_FINGERPRINTS
#     في بيئة الخادم ليُخدم assetlinks.json الصحيح.
# ============================================================
set -euo pipefail

KS="${ANDROID_KEYSTORE:?ANDROID_KEYSTORE مطلوب}"
ALIAS="${ANDROID_KEY_ALIAS:-yijeeb}"
PASS="${ANDROID_KEYSTORE_PASS:?ANDROID_KEYSTORE_PASS مطلوب}"
DNAME="${ANDROID_KEY_DNAME:-CN=Yijeeb,O=Yijeeb,L=Riyadh,C=SA}"

if [[ -f "$KS" ]]; then
  echo "✗ الملف موجود أصلًا: $KS — لن يُستبدل. اختر مسارًا آخر أو احذفه عمدًا."
  exit 1
fi

command -v keytool >/dev/null || { echo "✗ keytool مطلوب (JDK 17)"; exit 1; }

# طول كلمة السر: يرفض الأسرار القصيرة الصريحة — إنتاج لا يقبل أقل من 16
if [[ ${#PASS} -lt 16 ]]; then
  echo "✗ ANDROID_KEYSTORE_PASS قصير جدًا — استخدم 16 محرفًا على الأقل"
  exit 1
fi

keytool -genkeypair -v \
  -keystore "$KS" -storetype PKCS12 \
  -alias "$ALIAS" \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass "$PASS" -keypass "$PASS" \
  -dname "$DNAME" >/dev/null

echo "== مُخزن المفاتيح جاهز =="
echo "   الملف: $KS (alias: $ALIAS)"
KEYTOOL="$(command -v keytool)"
"$KEYTOOL" -list -v -keystore "$KS" -storepass "$PASS" -alias "$ALIAS" 2>/dev/null \
  | awk '/SHA256:/ {print "   " $0; exit}'
cat <<NOTE

== الخطوة التالية ==
  1) أضف البصمة أعلاه إلى بيئة الخادم:
       ANDROID_PACKAGE_NAME=<معرّف الحزمة>
       ANDROID_CERT_FINGERPRINTS=<البصمة>   (فواصل تسمح بأكثر من بصمة: debug + release)
  2) أعد نشر الخادم وتحقق:
       curl -s https://<نطاقك>/.well-known/assetlinks.json | python3 -m json.tool
  3) ابنئ الحزمة الموقعة:
       ANDROID_KEYSTORE=$KS ANDROID_KEYSTORE_PASS='$PASS' \\
         YIJEEB_HOST=https://<نطاقك> ./scripts/build-android.sh gradle
NOTE
