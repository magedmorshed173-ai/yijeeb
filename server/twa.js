"use strict";
/* ============================================================
   TWA — Digital Asset Links لتطبيق أندرويد (WS-3.1)
   تطبيق TWA يتحقق من ملكية النطاق عبر /.well-known/assetlinks.json:
   relation = delegate_permission/common.handle_all_urls + target يضم
   معرف الحزمة وبصمة SHA-256 لشهادة توقيعها.
   البصمات تُقرأ من البيئة فقط (لا كود ولا قاعدة بيانات) — نمط rtc.js:
     ANDROID_PACKAGE_NAME=app.yijeeb.twa
     ANDROID_CERT_FINGERPRINTS=AA:BB:..:FF,11:22:..:99
   بلا تهيئة يعيد [] (JSON صالح دائمًا — يفشل التحقق بهدوء بدل 404).
   ============================================================ */

const FINGERPRINT_HEX_RE = /^[0-9a-f]{64}$/;

// يطبّع بصمة SHA-256 (مع أو بدون نقطتين، أي حالة أحرف) إلى الشكل القياسي
// "AA:BB:…:FF" المطلوب في assetlinks.json. تالفة/غير مكتملة = null (تُتَجاهل).
function normalizeFingerprint(raw) {
  if (typeof raw !== "string") return null;
  const hex = raw.trim().replace(/[:\s]/g, "").toLowerCase();
  if (!FINGERPRINT_HEX_RE.test(hex)) return null;
  return hex.match(/../g).join(":").toUpperCase();
}

// قائمة البصمات من البيئة — مفصولة بفواصل، التالفة تُتَجاهل صامتًا
function fingerprintList(env) {
  const raw = String((env && env.ANDROID_CERT_FINGERPRINTS) || "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  return raw.map(normalizeFingerprint).filter(Boolean);
}

// البيان النهائي: بلا حزمة أو بلا بصمات صالحة = [] (لا شيء يُدّعى)
// ملاحظة حرجة: target.namespace = "android_app" إلزامي — بدونه يُفسَّر الهدف
// كموقع ويب (namespace="web") ويفشل تحقق App Links مهما صحت البصمات.
function assetLinksStatement(env) {
  const pkg = String((env && env.ANDROID_PACKAGE_NAME) || "").trim();
  const fps = fingerprintList(env);
  if (!pkg || !fps.length) return [];
  return [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: fps },
  }];
}

// معالج المسار — يُسجَّل قبل express.static لضمان الأولوية
function assetLinksHandler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  // ساعة واحدة: تغيير الشهادة (تدوير توقيع) ينتشر خلال ساعة بدل الأبد
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.status(200).json(assetLinksStatement(process.env));
}

module.exports = { normalizeFingerprint, fingerprintList, assetLinksStatement, assetLinksHandler };
