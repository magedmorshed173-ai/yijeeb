# Yijeeb Android — TWA

حزمة Trusted Web Activity كاملة (WS-3.1): تفتح نطاق يجيب داخل Android
بلا واجهة متصفح، وتتحقق من الملكية عبر `/.well-known/assetlinks.json`
الذي يقدمه الخادم ديناميكيًا.

| المسار | الوصف |
|---|---|
| `app/build.gradle` | وحدة التطبيق — توقيع من متغيرات البيئة حصرًا |
| `app/src/main/AndroidManifest.xml` | LauncherActivity + intent filter بالنطاق + بيان الملكية العكسي |
| `app/src/main/res/` | strings (asset_statements) + ألوان + أنماط + أيقونات تكيفية مولدة |
| `twa-manifest.json` | تكوين **Bubblewrap** — المسار الأسرع للبناء والتوقيع |
| `gradlew` + `gradle/wrapper/` | Gradle Wrapper 8.7 مضمّن — البناء فورًا دون تثبيت Gradle |

البناء والنشر خطوة بخطوة: **[docs/android.md](../docs/android.md)**

> ملاحظة أمنية: لا تضع أي keystore أو كلمات مرور في هذا المجلد أو git —
> التوقيع يُقرأ من `ANDROID_KEYSTORE*` في البيئة فقط، و`yijeeb-android.keystore`
> يُولَّد محليًا ويُحفظ خارج المستودع (مخرجات البناء والمفاتيح مستثناة في `.gitignore`).
