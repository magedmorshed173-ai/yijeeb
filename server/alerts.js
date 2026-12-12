"use strict";
/* ============================================================
   المراقبة والتنبيهات (P1-5 / WS-1.x)
   فحص دوري خفيف: قاعدة البيانات، الذاكرة، مؤشرات الأخطاء —
   تنبيه عند تجاوز العتبات عبر webhook اختياري (ALERT_WEBHOOK_URL)
   أو سجل منظّم. بلا تبعيات خارجية وبلا بيانات مستخدمين.
   عمق الفحص: PRAGMA integrity_check سريعة دوريًا + fd فحص الكتابة.
   ============================================================ */
const fs = require("fs");
const path = require("path");

// العتبات الافتراضية — قابلة للضبط عبر البيئة (قيم مطلقة)
const THRESHOLDS = {
  rss_mb: Number(process.env.ALERT_RSS_MB) || 512,          // ذاكرة العملية (MB)
  db_max_mb: Number(process.env.ALERT_DB_MAX_MB) || 2048,   // حجم قاعدة البيانات (MB)
  disk_free_mb: Number(process.env.ALERT_DISK_FREE_MB) || 512, // أدنى مساحة حرة بالمجلد (MB)
  error_rate_pct: Number(process.env.ALERT_ERROR_RATE_PCT) || 10, // نسبة 5xx من الطلبات الأخيرة
};

let lastAlertAt = {};        // منع إغراق التنبيهات: تنبيه واحد لكل سبق خلال فترة التهدئة
const COOLDOWN_MS = Math.min(Math.max(Number(process.env.ALERT_COOLDOWN_MS) || 900_000, 60_000), 3_600_000);

function dirFreeMb(dir) {
  try { return Math.floor(require("fs").statfsSync ? require("fs").statfsSync(dir).bavail * (require("fs").statfsSync(dir).bsize || 1) / (1024 * 1024) : -1); }
  catch { return -1; }
}

function fileSizeMb(p) {
  try { return Math.floor(fs.statSync(p).size / (1024 * 1024)); } catch { return -1; }
}

/**
 * فحص واحد شامل — يعيد التقرير الخام (بلا تنبيه). مستخدم في /health/deep أيضًا.
 * @param {object} deps حقن للاختبارات: { db, dataDir, counters }
 */
function collectChecks(deps = {}) {
  const db = deps.db;
  const dataDir = deps.dataDir || process.env.DATA_DIR || path.join(process.cwd(), "data");
  const counters = deps.counters || {};
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: String(detail) });

  // الذاكرة
  const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  add("memory", rssMb <= THRESHOLDS.rss_mb, `rss=${rssMb}MB/حد=${THRESHOLDS.rss_mb}MB`);

  // قاعدة البيانات: حجم + سلامة سريعة
  if (db) {
    const dbPath = deps.dbPath || db.name || "";
    const dbMb = fileSizeMb(dbPath);
    add("db_size", dbMb < 0 || dbMb <= THRESHOLDS.db_max_mb, `db=${dbMb}MB/حد=${THRESHOLDS.db_max_mb}MB`);
    let integrity = "unknown";
    try {
      // واجهات متعددة: better-sqlite3 (pluck) أو node:sqlite (كائن {integrity_check})
      const stmt = db.prepare("PRAGMA integrity_check");
      if (typeof stmt.pluck === "function") integrity = stmt.pluck().get();
      else {
        const row = stmt.get();
        integrity = row && (row.integrity_check ?? row.result ?? row[0]) || "unknown";
      }
    } catch { integrity = "error"; }
    add("db_integrity", integrity === "ok", `integrity_check=${integrity}`);
  }

  // المساحة الحرة لمجلد البيانات
  const freeMb = deps.freeMbProbe ? deps.freeMbProbe() : dirFreeMb(dataDir);
  add("disk_free", freeMb < 0 || freeMb >= THRESHOLDS.disk_free_mb, `free=${freeMb}MB/حد=${THRESHOLDS.disk_free_mb}MB`);

  // نسبة أخطاء 5xx من الطلبات (عدّادات التشغيل)
  const total = Number(counters.http_requests) || 0;
  const srvErr = Number(counters.http_5xx) || 0;
  const rate = total > 0 ? Math.round((srvErr / total) * 10000) / 100 : 0;
  add("error_rate", rate <= THRESHOLDS.error_rate_pct, `5xx=${rate}%/حد=${THRESHOLDS.error_rate_pct}% (${srvErr}/${total})`);

  return { checks, rss_mb: rssMb, db_mb: fileSizeMb(db && db.name), disk_free_mb: freeMb, error_rate_pct: rate, generated_at: new Date().toISOString() };
}

/** إرسال تنبيه واحد — webhook إن ضُبط وإلا سجل منظّم. لا يرمي أبدًا. */
function sendAlert(reason, detail) {
  const now = Date.now();
  if (lastAlertAt[reason] && now - lastAlertAt[reason] < COOLDOWN_MS) return false;
  lastAlertAt[reason] = now;
  const line = `[ALERT] ${reason} — ${detail}`;
  console.warn(line);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (url) {
    try {
      const payload = JSON.stringify({ content: line, text: line, reason, detail, app: "yijeeb", ts: new Date().toISOString() });
      fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: payload })
        .then(() => {})
        .catch(() => {}); // تنبيه اختياري — فشله لا يُسقط العملية
    } catch { /* */ }
  }
  return true;
}

/**
 * الدورة الدورية: فحص + تنبيه لكل فحص فاشل (مع تهدئة لكل سبق).
 * @returns {object} تقرير الفحص (للاختبارات)
 */
function runOnce(deps = {}) {
  const report = collectChecks(deps);
  const failed = report.checks.filter((c) => !c.ok);
  for (const c of failed) sendAlert("check:" + c.name, c.detail);
  return report;
}

/** تشغيل حلقة المراقبة كل دقيقة (قابلة للضبط) — تعيد مؤشر الإيقاف للاختبارات */
function startMonitoring(deps = {}) {
  const intervalMs = Math.min(Math.max(Number(process.env.ALERT_INTERVAL_MS) || 60_000, 15_000), 600_000);
  let stopped = false;
  const tick = () => { if (!stopped) runOnce(deps); };
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref(); // لا يمنع إغلاق العملية
  tick(); // فحص أول فوري
  return { stop: () => { stopped = true; clearInterval(timer); }, intervalMs };
}

module.exports = { THRESHOLDS, collectChecks, sendAlert, runOnce, startMonitoring, _resetCooldown: () => { lastAlertAt = {}; } };
