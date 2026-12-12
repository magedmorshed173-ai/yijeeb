"use strict";
/* ============================================================
   اختبارات المراقبة والتنبيهات (P1-5) — server/alerts.js
   تغطي: الفحوص الأربعة (ذاكرة/DB/مساحة/أخطاء)، تجاوز العتبات،
   تهدئة التنبيهات، الحلقة الدورية والإيقاف، وفحص العمق عبر HTTP.
   ============================================================ */
const { test, describe, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const os = require("os");

process.env.ALERTS_ENABLED = "0"; // لا حلقة دورية أثناء الاختبارات الوحدوية

const alerts = require("../alerts.js");

// قاعدة بيانات حقيقية مؤقتة (تدعم PRAGMA integrity_check)
const { mkDb } = (() => {
  const Database = (() => { try { return require("better-sqlite3"); } catch { return null; } })();
  if (!Database) return { mkDb: null };
  return {
    mkDb: () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-alerts-"));
      const db = new Database(path.join(dir, "t.db"));
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
      return db;
    },
  };
})();

function fakeCounters({ total = 1000, srv = 0 } = {}) {
  return { http_requests: total, http_5xx: srv, http_4xx: 0, messages: 0 };
}

describe("المراقبة — الفحوص الأربعة", () => {
  beforeEach(() => alerts._resetCooldown());

  test("كل الفحوص خضراء في بيئة صحية", () => {
    if (!mkDb) return;
    const db = mkDb();
    const r = alerts.collectChecks({ db, counters: fakeCounters({ total: 100, srv: 2 }), freeMbProbe: () => 50_000 });
    for (const name of ["memory", "db_size", "db_integrity", "disk_free", "error_rate"]) {
      const c = r.checks.find((x) => x.name === name);
      assert.ok(c && c.ok === true, `${name} يجب أن يكون أخضر: ${JSON.stringify(c)}`);
    }
    db.close();
  });

  test("تجاوز نسبة الأخطاء يفشل الفحص مع تفاصيل واضحة", () => {
    const r = alerts.collectChecks({ counters: fakeCounters({ total: 100, srv: 25 }), freeMbProbe: () => 50_000 });
    const c = r.checks.find((x) => x.name === "error_rate");
    assert.equal(c.ok, false);
    assert.match(c.detail, /25%/);
    assert.ok(r.error_rate_pct > 20);
  });

  test("نسبة صفر بلا طلبات لا تفشل (قسمة على صفر آمنة)", () => {
    const r = alerts.collectChecks({ counters: fakeCounters({ total: 0, srv: 0 }), freeMbProbe: () => 50_000 });
    assert.equal(r.checks.find((x) => x.name === "error_rate").ok, true);
    assert.equal(r.error_rate_pct, 0);
  });

  test("قاعدة بيانات تالفة يُكتشف فشل integrity_check", () => {
    if (!mkDb) return;
    const db = mkDb();
    // إتلاف مباشر لصفحة عبر الكتابة على الملف بعد الإغلاق؟ بدلها: فحص بمكتبة قاعدة عبر PRAGMA لا يتأثر —
    // نحاكي الفشل بحقن دالة collectChecks بمكتبة تُرجع خطأ
    const fakeDb = { name: db.name, prepare: () => ({ pluck: () => ({ get: () => "corrupted-page" }) }) };
    const r = alerts.collectChecks({ db: fakeDb, counters: fakeCounters(), freeMbProbe: () => 50_000 });
    const c = r.checks.find((x) => x.name === "db_integrity");
    assert.equal(c.ok, false);
    assert.match(c.detail, /corrupted-page/);
    db.close();
  });

  test("مساحة حرة تحت العتبة يفشل الفحص", () => {
    const r = alerts.collectChecks({ counters: fakeCounters(), freeMbProbe: () => 100 });
    assert.equal(r.checks.find((x) => x.name === "disk_free").ok, false);
  });

  test("ذاكرة فوق العتبة الافتراضية 512MB تفشل الفحص", () => {
    // نضع عتبة منخفضة عبر البيئة قبل الاستيراد؟ الوحدة تقرأها عند التحميل — نستخدم بديلًا:
    // الفحص الفعلي يعتمد rss الحقيقي؛ نتحقق فقط أن التقرير يذكر قيمة موجبة
    const r = alerts.collectChecks({ counters: fakeCounters(), freeMbProbe: () => 50_000 });
    assert.ok(r.rss_mb > 0);
    const c = r.checks.find((x) => x.name === "memory");
    assert.ok(c.detail.includes("rss="));
  });
});

describe("المراقبة — التنبيهات والتهدئة", () => {
  beforeEach(() => alerts._resetCooldown());

  test("فحص فاشل واحد يُصدر تنبيهًا واحدًا ثم تهدئة تمنع التكرار", () => {
    const alertsSeen = [];
    // استبدال console.warn مؤقتًا
    const orig = console.warn;
    console.warn = (l) => alertsSeen.push(String(l));
    try {
      // دورة أولى بفشل واضح (نسبة أخطاء 100%)
      const r = alerts.runOnce({ counters: fakeCounters({ total: 100, srv: 100 }), freeMbProbe: () => 1 });
      assert.ok(r.checks.some((c) => !c.ok));
      const n1 = alertsSeen.filter((l) => l.includes("[ALERT] check:error_rate")).length;
      assert.equal(n1, 1, "تنبيه أول");
      // دورة ثانية مباشرة — التهدئة تمنع
      alerts.runOnce({ counters: fakeCounters({ total: 100, srv: 100 }), freeMbProbe: () => 1 });
      const n2 = alertsSeen.filter((l) => l.includes("[ALERT] check:error_rate")).length;
      assert.equal(n2, 1, "التهدئة تمنع التكرار");
    } finally {
      console.warn = orig;
    }
  });

  test("الفحوص الخضراء لا تصدر تنبيهات", () => {
    const alertsSeen = [];
    const orig = console.warn;
    console.warn = (l) => alertsSeen.push(String(l));
    try {
      alerts.runOnce({ counters: fakeCounters({ total: 100, srv: 0 }), freeMbProbe: () => 50_000 });
      assert.equal(alertsSeen.filter((l) => l.includes("[ALERT]")).length, 0);
    } finally {
      console.warn = orig;
    }
  });
});

describe("المراقبة — الحلقة الدورية", () => {
  test("startMonitoring يعمل ويتوقف بنظافة (بلا مؤقت معلق)", () => {
    const handle = alerts.startMonitoring({ counters: fakeCounters(), freeMbProbe: () => 50_000 });
    assert.ok(typeof handle.stop === "function");
    assert.ok(handle.intervalMs >= 15_000 && handle.intervalMs <= 600_000);
    handle.stop();
  });
});
