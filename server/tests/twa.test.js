"use strict";
/* ============================================================
   اختبارات TWA — Digital Asset Links (WS-3.1)
   وحدة: تطبيع بصمات SHA-256 وشكل البيان بمختلف الإدخالات.
   تكاملية: خادم حقيقي يخدم /.well-known/assetlinks.json قبل التوجيه الثابت
   مع رؤوس content-type/تخزين صحيحة.
   التشغيل: node --test tests/twa.test.js
   ============================================================ */
const test = require("node:test");
const assert = require("node:assert");
const { before, after } = require("node:test");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { normalizeFingerprint, fingerprintList, assetLinksStatement } = require("../twa");

test("تطبيع البصمات: نقطتان/أي حالة/بلا نقطتين → الشكل القياسي", () => {
  const f = "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99";
  assert.equal(normalizeFingerprint(f), f.toUpperCase());
  const nocolon = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";
  assert.equal(normalizeFingerprint(nocolon), "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99");
});

test("تطبيع البصمات: تالفة/قصيرة/غير سلسلة = null", () => {
  assert.equal(normalizeFingerprint("not-a-fingerprint"), null);
  assert.equal(normalizeFingerprint("AA:BB:CC"), null);
  assert.equal(normalizeFingerprint("zz".repeat(32)), null);
  assert.equal(normalizeFingerprint(null), null);
  assert.equal(normalizeFingerprint(42), null);
});

test("قائمة البصمات: التالفة تُتَجاهل والمفصولة بفواصل", () => {
  const valid1 = "aa".repeat(32);
  const valid2 = "bb".repeat(32);
  const list = fingerprintList({ ANDROID_CERT_FINGERPRINTS: valid1 + ", garbage , " + valid2 });
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((x) => x.slice(0, 5)), ["AA:AA", "BB:BB"]);
});

test("البيان: بلا تهيئة = [] وبلا بصمات صالحة = []", () => {
  assert.deepEqual(assetLinksStatement({}), []);
  assert.deepEqual(assetLinksStatement({ ANDROID_PACKAGE_NAME: "app.yijeeb.twa" }), []);
  const junk = { ANDROID_PACKAGE_NAME: "app.yijeeb.twa", ANDROID_CERT_FINGERPRINTS: "xx".repeat(32) };
  assert.deepEqual(assetLinksStatement(junk), []);
});

test("البيان الكامل: namespace + relation + package + بصمات مطبّعة", () => {
  const fp1 = "aa".repeat(32);
  const fp2 = "BB".repeat(32);
  const s = assetLinksStatement({ ANDROID_PACKAGE_NAME: "app.yijeeb.twa", ANDROID_CERT_FINGERPRINTS: fp1 + "," + fp2 });
  assert.equal(s.length, 1);
  // انحدار: namespace إلزامي لتحقق Android App Links — بدونه يُفسَّر الهدف كموقع ويب
  assert.equal(s[0].target.namespace, "android_app");
  assert.deepEqual(s[0].relation, ["delegate_permission/common.handle_all_urls"]);
  assert.equal(s[0].target.package_name, "app.yijeeb.twa");
  assert.equal(s[0].target.sha256_cert_fingerprints.length, 2);
  assert.equal(s[0].target.sha256_cert_fingerprints[0], fp1.toUpperCase().match(/../g).join(":"));
  assert.equal(s[0].target.sha256_cert_fingerprints[1], fp2.toUpperCase().match(/../g).join(":"));
});

/* ================== تكاملية بخادم حقيقي ================== */
const PORT = 3222;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-twa-test-"));
const SERVER = path.join(__dirname, "..", "server.js");
let child = null;
let logs = "";

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + "/health"); if (r.ok) return; } catch { /* */ }
    await wait(100);
  }
  throw new Error("server did not start\n" + logs);
}

before(async () => {
  child = spawn(process.execPath, [SERVER], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR: TMP, JWT_SECRET: "twa-test-secret-123",
      AGENTS_ENABLED: "0",
      ANDROID_PACKAGE_NAME: "app.yijeeb.twa",
      ANDROID_CERT_FINGERPRINTS: "cc".repeat(32) + ",zz".repeat(32),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { logs += d; });
  child.stderr.on("data", (d) => { logs += d; });
  await waitHealth();
});

after(async () => {
  if (child) { try { child.kill("SIGTERM"); } catch { /* */ } await wait(300); }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* */ }
});

test("المسار يُخدم قبل التوجيه الثابت بـ JSON وصحة الرؤوس", async () => {
  const r = await fetch(BASE + "/.well-known/assetlinks.json");
  assert.equal(r.status, 200);
  assert.ok((r.headers.get("content-type") || "").startsWith("application/json"));
  assert.ok((r.headers.get("cache-control") || "").includes("max-age=3600"));
  const j = await r.json();
  // بصمة واحدة صالحة فقط (التالفة "zz..." تُتَجاهل صامتًا)
  assert.equal(j.length, 1);
  // انحدار: namespace="android_app" إلزامي في الاستجابة الفعلية للخادم
  assert.equal(j[0].target.namespace, "android_app");
  assert.equal(j[0].target.package_name, "app.yijeeb.twa");
  assert.equal(j[0].target.sha256_cert_fingerprints[0], "CC".repeat(32).match(/../g).join(":"));
  assert.deepEqual(j[0].relation, ["delegate_permission/common.handle_all_urls"]);
});
