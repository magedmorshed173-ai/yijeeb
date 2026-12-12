"use strict";
/* ============================================================
   اختبار تكاملي: نقل المفاتيح بين الأجهزة (WS-3.2b)
   تشفير حقيقي بـ WebCrypto مطابق للعميل تمامًا:
   ECDH P-256 + HKDF(info=yijeeb-v1) + AES-256-GCM — ثم التحقق من
   أن الخادم يخزن/يعيد الحمولة معتمًا ويفرض الملكية وسلامة سلسلة المرسل،
   وأن الفصل/الدوران يمسحان كل شيء.
   التشغيل: node --test tests/device-keys.test.js
   ============================================================ */
const test = require("node:test");
const assert = require("node:assert");
const { before, after } = require("node:test");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = 3221;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-devkeys-test-"));
const SERVER = path.join(__dirname, "..", "server.js");
let child = null;
let logs = "";

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + "/health");
      if (r.ok) return;
    } catch { /* لم يبدأ بعد */ }
    await wait(100);
  }
  throw new Error("server did not start\n" + logs);
}

async function api(p, { method = "POST", token = null, body = null } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
}

/* ===== WebCrypto مطابق لـ app/crypto.js ===== */
const enc = new TextEncoder();
const b64 = (buf) => Buffer.from(buf).toString("base64");
const unb64 = (s) => new Uint8Array(Buffer.from(s, "base64"));

async function genDevKeypair() {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"]);
  return {
    publicKey: b64(await crypto.subtle.exportKey("raw", kp.publicKey)),
    privateKey: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)),
  };
}
async function deriveShared(myPrivB64, theirPubB64) {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: await crypto.subtle.importKey("raw", unb64(theirPubB64), { name: "ECDH", namedCurve: "P-256" }, false, []) },
    await crypto.subtle.importKey("pkcs8", unb64(myPrivB64), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey", "deriveBits"]),
    256
  );
  const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode("yijeeb-v1") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}
async function wrapDevice(sender, targetPubB64, plaintext) {
  const shared = await deriveShared(sender.privateKey, targetPubB64);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, shared, enc.encode(plaintext));
  return { wrapped_key: b64(ct), iv: b64(iv), sender_public_key: sender.publicKey };
}
async function unwrapDevice(wrapped, myPrivB64) {
  const shared = await deriveShared(myPrivB64, wrapped.sender_public_key);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(wrapped.iv) }, shared, unb64(wrapped.wrapped_key));
  return new TextDecoder().decode(pt);
}

const IDENTITY = { publicKey: "X".repeat(88), privateKey: "Y".repeat(120) };

let DEV1, DEV2, tA1 = "", tA2 = "";

before(async () => {
  child = spawn(process.execPath, [SERVER], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), DATA_DIR: TMP, JWT_SECRET: "devkeys-test-secret-123", AGENTS_ENABLED: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => { logs += d; });
  child.stderr.on("data", (d) => { logs += d; });
  await waitHealth();
  DEV1 = await genDevKeypair();
  DEV2 = await genDevKeypair();
});

after(async () => {
  if (child) { try { child.kill("SIGTERM"); } catch { /* */ } await wait(300); }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* */ }
});

test("تسجيل ودخول بجهازين يحفظ المفتاح العام لكل جهاز", async () => {
  const r1 = await api("/api/auth/register", {
    body: { username: "dk_alice", password: "secret123", publicKey: IDENTITY.publicKey, locale: "ar",
      device: { id: "dev-key-1", name: "Phone", platform: "Android", public_key: DEV1.publicKey } },
  });
  assert.equal(r1.status, 200);
  tA1 = r1.data.token;
  const r2 = await api("/api/auth/login", {
    body: { username: "dk_alice", password: "secret123", device: { id: "dev-key-2", name: "Laptop", platform: "Linux", public_key: DEV2.publicKey } },
  });
  assert.equal(r2.status, 200);
  tA2 = r2.data.token;
  const d = await api("/api/auth/devices", { method: "GET", token: tA1 });
  assert.equal(d.status, 200);
  const byId = Object.fromEntries(d.data.devices.map((x) => [x.id, x]));
  assert.equal(byId["dev-key-1"].device_public_key, DEV1.publicKey);
  assert.equal(byId["dev-key-2"].device_public_key, DEV2.publicKey);
});

test("تغليفة حقيقية E2EE تُخزّن وتُجلب وتُفكّ بالضبط كما فعلها المرسل", async () => {
  const payload = await wrapDevice(DEV1, DEV2.publicKey, JSON.stringify(IDENTITY));
  const up = await api("/api/auth/devices/key-wrap", {
    token: tA1, body: { deviceId: "dev-key-2", fromDeviceId: "dev-key-1", payload },
  });
  assert.equal(up.status, 200);
  const got = await api("/api/auth/devices/key-wrap", { method: "GET", token: tA2 });
  assert.equal(got.status, 200);
  assert.equal(got.data.from_device_id, "dev-key-1");
  // الحمولة معتمة: شكلها فقط {wrapped_key, iv, sender_public_key}
  assert.equal(got.data.payload.sender_public_key, DEV1.publicKey);
  assert.ok(got.data.payload.wrapped_key.length > 16);
  const plain = await unwrapDevice(got.data.payload, DEV2.privateKey);
  const identity = JSON.parse(plain);
  assert.deepEqual(identity, IDENTITY); // بقاء المفاتيح دون أي تحريف أثناء النقل
});

test("الجهاز المرسل (بلا تغليفة موجّهة إليه) يجيب 404", async () => {
  const r = await api("/api/auth/devices/key-wrap", { method: "GET", token: tA1 });
  assert.equal(r.status, 404);
});

test("حمولة تالفة (بلا iv) تُرفض 400", async () => {
  const payload = await wrapDevice(DEV1, DEV2.publicKey, JSON.stringify(IDENTITY));
  delete payload.iv;
  const r = await api("/api/auth/devices/key-wrap", { token: tA1, body: { deviceId: "dev-key-2", fromDeviceId: "dev-key-1", payload } });
  assert.equal(r.status, 400);
});

test("عدم مطابقة مفتاح المرسل المعلن لمفتاح جهازه المسجّل يُرفض 400", async () => {
  const payload = await wrapDevice(DEV1, DEV2.publicKey, JSON.stringify(IDENTITY));
  payload.sender_public_key = "Z".repeat(88); // مفتاح مدّعى غير مفتاح dev-k-1
  const r = await api("/api/auth/devices/key-wrap", { token: tA1, body: { deviceId: "dev-key-2", fromDeviceId: "dev-key-1", payload } });
  assert.equal(r.status, 400);
});

test("جهاز مستخدم آخر لا يصلح مستقبلًا ولا مرسلًا", async () => {
  const rb = await api("/api/auth/register", {
    body: { username: "dk_bob", password: "secret123", publicKey: "B".repeat(80),
      device: { id: "dev-bob-1", name: "BobPhone", platform: "Android", public_key: "C".repeat(88) } },
  });
  assert.equal(rb.status, 200);
  const tB = rb.data.token;
  // مستقبل من حساب آخر = 404 (حمولة موقّعة بمفتاح dev-key-1 الحقيقي لكن المستقبل ليس ل أليس)
  const p = { wrapped_key: "W".repeat(120), iv: "I".repeat(16), sender_public_key: DEV1.publicKey };
  const r1 = await api("/api/auth/devices/key-wrap", { token: tA1, body: { deviceId: "dev-bob-1", fromDeviceId: "dev-key-1", payload: p } });
  assert.equal(r1.status, 404);
  // مرسل من حساب آخر = 404 (حتى مع حمولة موقّعة بمفتاحه المزعوم)
  const pb = { wrapped_key: "W".repeat(120), iv: "I".repeat(16), sender_public_key: "C".repeat(88) };
  const r2 = await api("/api/auth/devices/key-wrap", { token: tB, body: { deviceId: "dev-key-2", fromDeviceId: "dev-bob-1", payload: pb } });
  assert.equal(r2.status, 404);
});

test("دخول بلا جهاز مرتبط لا يجلب تغليفة (404)", async () => {
  const r = await api("/api/auth/login", { body: { username: "dk_alice", password: "secret123" } });
  assert.equal(r.status, 200);
  const g = await api("/api/auth/devices/key-wrap", { method: "GET", token: r.data.token });
  assert.equal(g.status, 404);
});

test("جهاز بلا مفتاح عام (إصدار أقدم) يُرفض مستقبلًا حتى تُحدّث بمفتاح", async () => {
  const r3 = await api("/api/auth/login", {
    body: { username: "dk_alice", password: "secret123", device: { id: "dev-key-3", name: "OldClient", platform: "Web" } },
  });
  assert.equal(r3.status, 200);
  const p = await wrapDevice(DEV1, DEV2.publicKey, JSON.stringify(IDENTITY));
  const up = await api("/api/auth/devices/key-wrap", { token: tA1, body: { deviceId: "dev-key-3", fromDeviceId: "dev-key-1", payload: p } });
  assert.equal(up.status, 400); // بلا مفتاح جهاز لا يستطيع الفك أبدًا
  // الدخول اللاحق بالمفتاح يُحدّث الجهاز (COALESCE) فيصبح مستقبلًا صالحًا
  const DEV3 = await genDevKeypair();
  const r4 = await api("/api/auth/login", {
    body: { username: "dk_alice", password: "secret123", device: { id: "dev-key-3", name: "OldClient", platform: "Web", public_key: DEV3.publicKey } },
  });
  assert.equal(r4.status, 200);
  const up2 = await api("/api/auth/devices/key-wrap", { token: tA1, body: { deviceId: "dev-key-3", fromDeviceId: "dev-key-1", payload: p } });
  assert.equal(up2.status, 200);
});

test("فصل جهاز المستقبل يحذف تغليفته ويمنع التغليف إليه", async () => {
  const del = await api("/api/auth/devices/dev-key-2", { method: "DELETE", token: tA1 });
  assert.equal(del.status, 200);
  const p = await wrapDevice(DEV1, DEV2.publicKey, JSON.stringify(IDENTITY));
  const up = await api("/api/auth/devices/key-wrap", { token: tA1, body: { deviceId: "dev-key-2", fromDeviceId: "dev-key-1", payload: p } });
  assert.equal(up.status, 404); // جهاز مُفصول لا يُقبَل مستقبلًا ولا يُحفظ له شيء
});

test("دوران مفتاح الهوية يمسح كل التغليفات (بقايا مفتاح ملغى)", async () => {
  // بوب: جهازان ثم تغليفة إلى جهازه الثاني
  const rb2 = await api("/api/auth/login", {
    body: { username: "dk_bob", password: "secret123", device: { id: "dev-bob-2", name: "BobLaptop", platform: "Linux", public_key: "D".repeat(88) } },
  });
  assert.equal(rb2.status, 200);
  const tB2 = rb2.data.token;
  // حمولة صالحة الشكل موقّعة بمفتاح dev-bob-1 المسجّل ("C".repeat(88))
  const pb = { wrapped_key: "W".repeat(120), iv: "I".repeat(16), sender_public_key: "C".repeat(88) };
  const up = await api("/api/auth/devices/key-wrap", { token: rb2.data.token, body: { deviceId: "dev-bob-2", fromDeviceId: "dev-bob-1", payload: pb } });
  assert.equal(up.status, 200);
  // دوران المفتاح يتطلب كلمة مرور — ثم يُمسح كل التغليفات
  const rot = await api("/api/auth/update-public-key", { token: tB2, body: { publicKey: "N".repeat(80), oldPassword: "secret123" } });
  assert.equal(rot.status, 200);
  // الجلسة انتهت برفع token_version — دخول جديد ثم جلب التغليفة = 404
  const re = await api("/api/auth/login", {
    body: { username: "dk_bob", password: "secret123", device: { id: "dev-bob-2", name: "BobLaptop", platform: "Linux", public_key: "D".repeat(88) } },
  });
  assert.equal(re.status, 200);
  const g = await api("/api/auth/devices/key-wrap", { method: "GET", token: re.data.token });
  assert.equal(g.status, 404); // التغليفة القديمة ميتة — لن يعتمد جهاز جديد مفتاحًا ملغى
});
