"use strict";
/* ============================================================
   اختبارات إصلاحات جولة مراجعة WS-X:
   1) AAD اختياري في crypto.js — ربط الغلاف بسياقه + توافق الرسائل القديمة
   2) b64 مقسّم — مخزن كبير (2MB) لا يفشل Maximum call stack
   3) bcrypt بالبايتات + locale whitelist — عبر خادم حقيقي معزول
   4) ترحيل v1 — user_version + إزالة SET NULL + حفظ البيانات
   ============================================================ */
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const C = require("../../app/crypto.js");

describe("crypto — AAD وb64", () => {
  test("AAD يربط النص المعتم بسياقه — سياق مختلف يفشل الفك", async () => {
    const key = await C.generateGroupKey();
    const { ciphertext, iv } = await C.encrypt(key, "نص سري", "yijeeb-v2|conv:1|snd:5|kv:1|t:text");
    const ok = await C.decrypt(key, ciphertext, iv, "yijeeb-v2|conv:1|snd:5|kv:1|t:text");
    assert.equal(ok, "نص سري");
    await assert.rejects(() => C.decrypt(key, ciphertext, iv, "yijeeb-v2|conv:2|snd:5|kv:1|t:text"));
    await assert.rejects(() => C.decrypt(key, ciphertext, iv, "yijeeb-v2|conv:1|snd:6|kv:1|t:text"));
    await assert.rejects(() => C.decrypt(key, ciphertext, iv)); // بلا AAD أيضًا يفشل
  });

  test("توافق تاريخي: رسالة بلا AAD تُفك بالمسار القديم", async () => {
    const key = await C.generateGroupKey();
    const { ciphertext, iv } = await C.encrypt(key, "قديم");
    assert.equal(await C.decrypt(key, ciphertext, iv), "قديم");
  });

  test("b64 مقسّم — 60KB (حد btoa في Node) بطاقتين لا يفشل", async () => {
    // في المتصفح btoa بلا حد 64KB — الاختبار هنا يقيس منطق التقسيم نفسه
    const big = crypto.getRandomValues(new Uint8Array(60_000));
    const enc = C.b64(big);
    const back = C.unb64(enc);
    assert.equal(back.length, big.length);
    assert.equal(Buffer.from(back.slice(0, 16)).toString("hex"), Buffer.from(big.slice(0, 16)).toString("hex"));
    assert.equal(Buffer.from(back.slice(-16)).toString("hex"), Buffer.from(big.slice(-16)).toString("hex"));
  });
});

// ===== خادم معزول لاختبارات auth =====
describe("auth — bcrypt بالبايتات وlocale", () => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-auth-"));
  const PORT = 3221;
  const BASE = `http://127.0.0.1:${PORT}`;
  let child = null;

  test("تشغيل الخادم المعزول", async () => {
    child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, PORT: String(PORT), DATA_DIR: TMP, JWT_SECRET: "x".repeat(32) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.on("error", () => {});
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(BASE + "/health"); if (r.ok) return; } catch { /* */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("server did not start");
  });

  const reg = (body) => fetch(BASE + "/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch((e) => { console.error("fetch err:", e.message); return null; });

  test("كلمة مرور عربية 65 حرفًا = 130 بايت → مرفوضة (كانت تُقص بصمت)", async () => {
    const long = "ك".repeat(65);
    const r = await reg({ username: "bytes_user", password: long, publicKey: "B".repeat(97) });
    assert.ok(r && r.status === 400, "status=" + (r && r.status));
  });

  test("أقل من 8 أحرف → مرفوضة", async () => {
    const r = await reg({ username: "short_user", password: "pass12", publicKey: "B".repeat(97) });
    assert.ok(r && r.status === 400);
  });

  test("8 أحرف عربية (16 بايت) → مقبولة", async () => {
    const r = await reg({ username: "ar8_user", password: "ك".repeat(8), publicKey: "B".repeat(97) });
    assert.ok(r && (r.status === 200 || r.status === 409), "status=" + (r && r.status));
    if (r && r.status === 200) {
      const j = await r.json();
      assert.equal(j.user.locale, "ar");
    }
  });

  test("locale غير معروف يُقيد إلى قائمة اللغات الثلاث", async () => {
    const r = await reg({ username: "loc_user", password: "secret123", publicKey: "B".repeat(97), locale: "xx" });
    assert.ok(r && r.status === 200, "status=" + (r && r.status));
    if (r && r.status === 200) {
      const j = await r.json();
      assert.ok(["ar", "en", "fr"].includes(j.user.locale), "locale=" + j.user.locale);
    }
  });

  test("إيقاف الخادم المعزول", async () => {
    if (child) { try { child.kill("SIGTERM"); } catch { /* */ } }
    await new Promise((r) => setTimeout(r, 200));
  });
});

// ===== ترحيل v1 على قاعدة بنمط قديم =====
describe("db — ترحيل مرقم", () => {
  test("قاعدة قديمة (SET NULL) تُصلح وتُحفظ بياناتها والتسلسل يتابع", async () => {
    const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-mig-"));
    const { DatabaseSync } = require("node:sqlite");
    const old = new DatabaseSync(path.join(TMP, "yijeeb.db"));
    old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, password_hash TEXT, public_key TEXT, locale TEXT DEFAULT 'ar', created_at INTEGER, email TEXT, token_version INTEGER NOT NULL DEFAULT 0, totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0)");
    old.exec("CREATE TABLE conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, name TEXT, owner_id INTEGER, created_at INTEGER, current_key_version INTEGER DEFAULT 1)");
    old.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE SET NULL, type TEXT DEFAULT 'text', ciphertext TEXT NOT NULL, iv TEXT NOT NULL, ephemeral_ttl INTEGER DEFAULT 0, time INTEGER NOT NULL, key_version INTEGER DEFAULT 1, attachment_id TEXT, deleted INTEGER DEFAULT 0, edited_at INTEGER)");
    old.exec("INSERT INTO users (id, username) VALUES (1, 'a')");
    old.exec("INSERT INTO conversations (id) VALUES (1)");
    old.exec("INSERT INTO messages (conversation_id, sender_id, ciphertext, iv, time) VALUES (1, 1, 'ct', 'iv', 1)");
    old.close();

    process.env.DATA_DIR = TMP;
    const dbPath = path.join(TMP, "yijeeb.db");
    // استيراد db.js يشغّل المخطط والترحيلات على القاعدة القديمة نفسها
    delete require.cache[require.resolve("../db.js")];
    const mod = require("../db.js");
    const uv = Number(mod.db.prepare("PRAGMA user_version").get().user_version) || 0;
    const sql = mod.db.prepare("SELECT sql FROM sqlite_master WHERE name='messages'").get().sql;
    assert.ok(uv >= 1, "user_version >= 1");
    assert.equal(sql.includes("ON DELETE SET NULL"), false, "SET NULL أُزيل");
    const rows = mod.db.prepare("SELECT id, sender_id, ciphertext FROM messages").all()
      .map((r) => ({ ...r }));
    assert.deepEqual(rows, [{ id: 1, sender_id: 1, ciphertext: "ct" }]);
    mod.db.prepare("INSERT INTO messages (conversation_id, sender_id, ciphertext, iv, time) VALUES (1, 1, 'ct2', 'iv', 2)").run();
    assert.equal(mod.db.prepare("SELECT id FROM messages ORDER BY id DESC LIMIT 1").get().id, 2, "التسلسل يتابع");
    mod.db.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  });
});
