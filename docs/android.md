# دليل أندرويد — TWA (WS-3.1)

## نظرة عامة

حزمة Yijeeb لأندرويد هي **Trusted Web Activity (TWA)**: غلاف أصيل يفتح نطاق يجيب
داخل Chrome بنظام Trusted Web Activity — بلا شريط عنوان وبلا واجهة متصفح، مع
أيقونة مُشغّل وشاشة بداية وهوية تطبيق كاملة. القرار المعماري (ADR-003): TWA أولًا
منخفض التكلفة، والتغليف الأصيل (Kotlin/RN) عند الحاجة لكاميرا/إشعارات أصلية/مشاركة نظام.

| يعطيك TWA | لا يعطيك بعد |
|---|---|
| أيقونة وفتح فوري من الشاشة الرئيسية | إشعارات أصلية بلا Chrome حيًا (Web Push يعمل عبره) |
| التحقق من ملكية النطاق (assetlinks) | مشاركة نظام كاملة (intent filters) — قادمة |
| Web Push/الإشعارات عبر Chrome نفسه | الوصول الأصيل للكاميرا/الملفات خارج الويب |
| نشر على Play بمسار موثّق | — |

## المتطلبات

- JDK 17 (`java -version`)
- Node 18+ (لـ Bubblewrap — يدير تنزيل Android SDK تلقائيًا عند أول بناء)
- لتوزيع APK يدويًا على جهازك: `adb` (من platform-tools)

## المسار السريع — Bubblewrap (موصى به)

```bash
# 1) حدد النطاق ومعرّف الحزمة — السكربت يستبدل العناصر النائبة تلقائيًا
#    (النطاق app.yijeeb.example والمعرّف app.yijeeb.twa في الـManifest والـGradle):
#    يستبدل العنوان الكامل (default_url وtwa-manifest) واسم المضيف المجرد أيضًا
#    (android:host في مرشح النوايا — إغفاله كان يفشّل تحقق App Links رغم نجاح البناء):
YIJEEB_HOST=https://app.example.com ANDROID_PACKAGE_NAME=app.yijeeb.twa \
  ./scripts/build-android.sh

# 2) عند أول تشغيل سيولّد مفتاح التوقيع ويسأل عن كلمات مرور — احفظها بسلامة:
#    yijeeb-android.keystore (لا تضعه في git أبدًا)

# الناتج: android/app-release-signed.apk
```

أو يدويًا:

```bash
npm i -g @bubblewrap/cli
bubblewrap init --manifest=https://app.example.com/manifest.json
bubblewrap build
```

> `android/twa-manifest.json` جاهز كتكوين مرجعي (Bubblewrap) — عدّل `packageId`
> و`host` و`iconUrl` بنطاقك قبل البناء.

## البناء اليدوي — Gradle

الـGradle Wrapper (8.7) **مضمّن في `android/`** — لا حاجة لتثبيت Gradle، ولا لتوليد
الـwrapper محليًا. يلزم فقط JDK 17 وAndroid SDK:

```bash
cd android
export ANDROID_HOME=/path/to/android-sdk
export ANDROID_KEYSTORE=/secure/path/yijeeb-android.keystore
export ANDROID_KEYSTORE_PASSWORD=...
export ANDROID_KEY_ALIAS=yijeeb
export ANDROID_KEY_PASSWORD=...
./gradlew assembleRelease
# الناتج: app/build/outputs/apk/release/app-release.apk
```

### بناء تجريبي سريع (debug)

للتجربة على الجهاز دون إعداد مفاتيح إصدار — توقيعه آلي من `~/.android/debug.keystore`
ويُثبَّت مباشرة:

```bash
cd android
export ANDROID_HOME=/path/to/android-sdk
./gradlew assembleDebug
# الناتج: app/build/outputs/apk/debug/app-debug.apk

# بصمة شهادة الـdebug (تُضاف إلى ANDROID_CERT_FINGERPRINTS لتحقق كامل):
apksigner verify --print-certs app/build/outputs/apk/debug/app-debug.apk | grep SHA-256
```

> بناء الـdebug يفتح النطاق الموجود في `twa-manifest.json` — استبدله أولًا
> (`YIJEEB_HOST=... ./scripts/build-android.sh`) أو انشر النطاق الفعلي قبل التجربة.

> **تنبيه معرّف الحزمة:** `ANDROID_PACKAGE_NAME` على الخادم يجب أن يطابق `applicationId`
> في `android/app/build.gradle` حرفيًا — وإلا يفشل تحقق assetlinks حتى مع بصمات صحيحة.
> سكربت البناء يستبدل المعرّف تلقائيًا من `ANDROID_PACKAGE_NAME`.

الملفات الجاهزة في `android/`: manifest بـ `LauncherActivity` من `androidbrowserhelper`،
أيقونات مُشغّل تكيفية مولدة من أيقونات PWA (`scripts/make-android-icons.py`)، شاشة بداية،
وألوان الهوية الفيروزية.

## استخراج بصمة SHA-256

```bash
# مفتاحك الخاص:
keytool -list -v -keystore yijeeb-android.keystore -alias yijeeb | grep "SHA256:"

# مفتاح Play App Signing (بعد النشر على Play): من Play Console →
# الإصدار → تفاصيل الإصدار → مفتاح توقيع التطبيق → SHA-256
```

أضف **بصمتَي** المفتاح الخاص ومفتاح Play معًا في الخطوة التالية — التحديث من Play
يعاد توقيعه بمفتاح Play، وبصمة واحدة ناقصة = رابط الملكية مكسور.

## ربط النطاق (assetlinks)

الخادم يخدم الملف ديناميكيًا من متغيرات البيئة (بلا ملفات ثابتة في المستودع):

```bash
# في .env:
ANDROID_PACKAGE_NAME=app.yijeeb.twa
ANDROID_CERT_FINGERPRINTS=AA:BB:..:FF,11:22:..:99   # بصمات مفصولة بفواصل
```

تحقق من الناتج ثم من التطبيق:

```bash
curl -s https://app.example.com/.well-known/assetlinks.json | python3 -m json.tool

# على جهاز متصل:
adb install android/app-release-signed.apk
adb shell pm verify-app-links --re-verify app.yijeeb.twa
adb shell pm get-app-links app.yijeeb.twa   # الحالة المطلوبة: verified
```

> بلا تهيئة يعيد الملف `[]` — JSON صالح دائمًا، والتحقق يفشل بهدوء حتى تضيف البصمات.
> مدة التخزين ساعة واحدة: تغيير الشهادة ينتشر بسرعة.

## الإشعارات

- **الآن (TWA):** Web Push يعمل عبر Chrome/WebView داخل TWA تمامًا كالتثبيت من
  المتصفح — اشتراك VAPID مباشر بلا وسيط (`server/push.js`).
- **لاحقًا (تغليف أصيل):** إشعارات أصلية خلفية مستقرة حتى مع قتل Chrome —
  جزء من الانتقال إلى Kotlin/RN في خارطة WS-3.1.

## النشر على Google Play

1. أنشئ AAB: `bubblewrap build --targetBundle` (أو `./gradlew bundleRelease`).
2. Play Console → تطبيق جديد → سياسة خصوصية + تقييم محتوى + لقطات.
3. النسخة المغلقة (internal testing) أولًا — تحقق من الروابط وassetlinks.
4. أضف بصمة Play App Signing إلى `ANDROID_CERT_FINGERPRINTS` وأعد النشر.
5. الإنتاج.

## استكشاف الأخطاء

| العرض | السبب الأرجح | الحل |
|---|---|---|
| التطبيق يفتح Custom Tab بشريط عنوان | assetlinks لم يُتحقق | راجع البصمات، `pm verify-app-links`، تأكد أن النطاق في `strings.xml` وmanifest يطابق المُشغّل |
| الملف يعيد `[]` | متغيرات البيئة غير مضبوطة/غير منشورة | راجع `.env` وأعد نشر الخادم |
| أيقونة تظهر مقصوصة | أيقونة بلا maskable | استخدم `icon-512-maskable.png` في bubblewrap (المضبوطة افتراضيًا) |
| «App not installed» عند تثبيت فوق إصدار موقّع مختلف | توقيع مختلف | أزل القديم: `adb uninstall app.yijeeb.twa` |
| `Android resource linking failed: style/Theme.AppCompat... not found` عند الربط | appcompat غير معلن في `app/build.gradle` | هو معلن الآن — لا تحذف `androidx.appcompat:appcompat` من التبعيات |
| البناء يتوقف بـ429 من `repo.maven.apache.org` | حد معدل مؤقت من Maven Central | انتظر دقيقة وأعد `./gradlew assembleDebug` — المخزن يحتفظ بما نُزّل |


## التوقيع الإنتاجي (Release) — WS-3.1

المسار الكامل من مفاتيح صفرية إلى حزمة موقعة:

```bash
# 1) مخزن مفاتيح إنتاجي (PKCS12، RSA-2048، 10000 يوم) — خارج المستودع حصرًا
ANDROID_KEYSTORE=/secure/yijeeb-android.keystore \
ANDROID_KEYSTORE_PASS='<سر بحد أدنى 16 محرفًا>' \
  ./scripts/generate-keystore.sh

# 2) بناء وتوقيع release للنطاق الإنتاجي (يستخدم apksigner تلقائيًا)
ANDROID_BUILD_MODE=gradle ANDROID_HOME=<مسار-SDK> \
ANDROID_KEYSTORE=/secure/yijeeb-android.keystore \
ANDROID_KEYSTORE_PASS='<السر>' \
YIJEEB_HOST=https://<نطاقك> ANDROID_PACKAGE_NAME=app.yijeeb.twa \
  ./scripts/build-android.sh

# 3) ربط الخادم: البصمة المطبوعة تضاف إلى بيئة النشر (إلى جانب بصمة debug إن وجدت)
#    ANDROID_CERT_FINGERPRINTS=<بصمة release>,<بصمة debug>
#    ثم أعد النشر وتحقق: curl -s https://<نطاقك>/.well-known/assetlinks.json | python3 -m json.tool
```

ملاحظات حرجة:
- **افقد المفتاح = افقد التحديثات**: لا يمكن نشر تحديث بنفس `applicationId` بشهادة أخرى.
  احتفظ بنسخة احتياطية من المخزن والسر في مكان آمن (مدير أسرار، لا مستودع كود).
- lintVital معطلة لحزمة TWA (`lint { checkReleaseBuilds false }`) — التحقق الفعلي:
  `apksigner verify --print-certs` واختبار تثبيت حقيقي.
- متغيرات gradle: `ANDROID_KEYSTORE_PASSWORD`/`ANDROID_KEY_PASSWORD` للتوقيع عبر
  signingConfig، بينما `ANDROID_KEYSTORE_PASS` لـ apksigner في السكربت.
