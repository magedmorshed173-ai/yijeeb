const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { stmts } = require("./db");
const metrics = require("./metrics");

const router = express.Router();

const JWT_SECRET = process.env.JWT_SECRET || "dev-only-insecure-change-me";
const JWT_EXPIRES = "30d";

if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === "production") {
    console.error("FATAL: JWT_SECRET must be set in production");
    process.exit(1);
  }
  // إصلاح N-05 (مراجعة v2.0): تحذير صارخ دائمًا عند سر التطوير الثابت — هذا الوضع للاختبار المحلي فقط
  console.error("⚠ تحذير أمني: JWT_SECRET غير مضبوط — يعمل الخادم بسر تطوير ثابت معروف. ممنوع في أي نشر عام!");
}

const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;

/* ================== Base32 / TOTP (بدون اعتماديات) ================== */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const s = String(str || "").replace(/=+$/, "").toUpperCase().replace(/\s/g, "");
  let bits = 0, val = 0; const out = [];
  for (const c of s) {
    const idx = B32.indexOf(c);
    if (idx < 0) throw new Error("bad base32");
    val = (val << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", key).update(buf).digest();
  const off = h[h.length - 1] & 0x0f;
  return String((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
function verifyTotp(secret, code, window = 1) {
  const c = Math.floor(Date.now() / 30000);
  const given = String(code || "").replace(/\s/g, "").padEnd(6, "0");
  const gb = Buffer.from(given);
  for (let i = -window; i <= window; i++) {
    const eb = Buffer.from(hotp(secret, c + i));
    if (eb.length === gb.length && crypto.timingSafeEqual(eb, gb)) return true;
  }
  return false;
}
// للمحاكاة في الاختبارات فقط — لا يُستدعى في مسار الإنتاج
function generateTotpCode(secret, offset = 0) {
  return hotp(secret, Math.floor(Date.now() / 30000) + offset);
}
function hashCode(code) {
  return crypto.createHash("sha256").update(String(code || "").trim()).digest("hex");
}
function generateRecoveryCodes(count = 8) {
  return Array.from({ length: count }, () => crypto.randomBytes(10).toString("base64url"));
}
function verifySecondFactor(row, code) {
  if (!code) return false;
  if (row.totp_secret && verifyTotp(row.totp_secret, code)) return true;
  const h = hashCode(code);
  const rec = stmts.getRecoveryCode.get(row.id, h);
  if (rec) { stmts.useRecoveryCode.run(Date.now(), row.id, h); return true; }
  return false;
}

/* ================== هوية عامة آمنة ================== */
function publicUser(row) {
  return {
    id: row.id, username: row.username, locale: row.locale,
    public_key: row.public_key, created_at: row.created_at,
    token_version: row.token_version || 0,
    totp_enabled: !!row.totp_enabled,
  };
}

/* ================== رموز وجلسات ================== */
function createSession(userId, req, deviceId = null) {
  const id = crypto.randomUUID();
  const now = Date.now();
  stmts.insertSession.run(id, userId, now, now, String(req.get("user-agent") || "").slice(0, 300), String(req.ip || ""), deviceId);
  return id;
}

/* ================== الأجهزة (WS-3.2) ================== */
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
// مفتاح عام للجهاز (WS-3.2b): base64 قياسي بطول معقول — يُرفض الصامت إن كان تالفًا
const DEVICE_PK_RE = /^[A-Za-z0-9+/=]+$/;
function validDevicePublicKey(pk) {
  return typeof pk === "string" && pk.length >= 80 && pk.length <= 400 && DEVICE_PK_RE.test(pk);
}
// سقف الأجهزة النشطة لكل مستخدم — معرّف الجهاز تحكم عميل، وبدون سقف ينمو الجدول
// بلا حدود. تجاوز السقف يُبطّل الأقدم استخدامًا (نفس دلالات الفصل: جلساته ومفاتيحه تُحذف).
const DEVICE_LIMIT = Math.min(Math.max(Number(process.env.DEVICE_LIMIT) || 20, 5), 100);
function evictOldestDeviceIfFull(userId, now) {
  try {
    if (stmts.countActiveDevices.get(userId).c < DEVICE_LIMIT) return;
    const oldest = stmts.oldestActiveDeviceId.get(userId);
    if (!oldest) return;
    stmts.revokeDevice.run(now, oldest.id, userId);
    stmts.deleteSessionsForDevice.run(userId, oldest.id);
    stmts.deleteDeviceKeyWrap.run(userId, oldest.id);
    metrics.inc("device_revocations");
  } catch { /* السقف تحسين سلامة — فشله لا يمنع التسجيل */ }
}
// يُسجّل جهاز العميل عند التسجيل/الدخول ويُعيده إن كان صالحًا ونشطًا، وإلا null.
// جهاز مُبطل لا يُعاد إحياؤه — حتى بإعادة الدخول من نفس المعرف.
function resolveDevice(userId, body) {
  const d = body && body.device;
  if (!d || typeof d !== "object") return null;
  if (typeof d.id !== "string" || !DEVICE_ID_RE.test(d.id)) return null;
  const name = typeof d.name === "string" ? d.name.slice(0, 80) : "";
  const platform = typeof d.platform === "string" ? d.platform.slice(0, 40) : "";
  const publicKey = validDevicePublicKey(d.public_key) ? d.public_key : null;
  const now = Date.now();
  const existing = stmts.getDeviceForUser.get(d.id, userId);
  if (existing) {
    if (existing.revoked_at) return null;
    stmts.touchDevice.run(name, platform, publicKey, now, d.id, userId);
    return d.id;
  }
  evictOldestDeviceIfFull(userId, now);
  stmts.insertDevice.run(d.id, userId, name, platform, publicKey, now, now);
  metrics.inc("devices_registered");
  return d.id;
}
function signToken(user, jti = null) {
  // إصلاح H-05: الرمز مختوم بإصدار token_version — رفع الإصدار يقتل كل الجلسات القديمة فورًا
  // إضافة jti (P0-2): كل دخول جلسة قابلة للإبطال على حدة
  const payload = { sub: user.id, username: user.username, tv: user.token_version || 0 };
  if (jti) payload.jti = jti;
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}
function verifyToken(token) {
  try { return jwt.verify(token, JWT_SECRET); } catch { return null; }
}
// الجلسات القديمة (قبل إضافة jti) تبقى صالحة حتى انتهاء صلاحيتها أو رفع token_version
function sessionValid(p, user) {
  if (!p || !p.jti) return true;
  const s = stmts.getSession.get(p.jti);
  if (!s || s.user_id !== user.id || s.revoked_at) return false;
  // تحديث آخر نشاط بمعدل مخفَّض (لا كتابة مع كل طلب)
  if (!s.last_seen_at || Date.now() - s.last_seen_at > 300000) stmts.touchSession.run(Date.now(), p.jti);
  return true;
}
function authRequired(req, res, next) {
  const h = req.headers.authorization || "";
  const t = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!t) { metrics.inc("auth_failures"); return res.status(401).json({ error: "unauthorized" }); }
  const p = verifyToken(t);
  if (!p) { metrics.inc("auth_failures"); return res.status(401).json({ error: "unauthorized" }); }
  const user = stmts.findUserById.get(p.sub);
  if (!user) { metrics.inc("auth_failures"); return res.status(401).json({ error: "unauthorized" }); }
  // إصلاح H-05: رمز بإصدار أقدم من الحالي (بعد تغيير كلمة المرور) مرفوض
  if ((p.tv || 0) !== (user.token_version || 0)) { metrics.inc("auth_failures"); return res.status(401).json({ error: "unauthorized" }); }
  if (!sessionValid(p, user)) { metrics.inc("auth_failures"); return res.status(401).json({ error: "unauthorized" }); }
  req.user = user;
  req.auth = p;
  next();
}

/* ================== تسجيل ودخول ================== */
// WS-X: bcrypt يقص بصمت بعد 72 بايت — والحدّ يجب أن يكون بالبايتات لا بالأحرف
// (الحرف العربي 2–4 بايت). والحد الأدنى 8 (كان 6).
const LOCALES = new Set(["ar", "en", "fr"]);
function validPassword(p) {
  if (typeof p !== "string") return false;
  // حد أدنى 8 أحرف + سقف 72 بايت (bcrypt يقص بعد 72 بايت بصمت — والحرف العربي 2–4 بايت)
  return p.length >= 8 && Buffer.byteLength(p, "utf8") <= 72;
}

router.post("/register", async (req, res) => {
  const { username, password, publicKey, locale } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "invalid payload" });
  }
  const u = username.trim();
  if (!USERNAME_RE.test(u)) return res.status(400).json({ error: "bad username" });
  if (!validPassword(password)) return res.status(400).json({ error: "bad password" });
  if (typeof publicKey !== "string" || publicKey.length < 80) return res.status(400).json({ error: "public key required" });
  const loc = LOCALES.has(locale) ? locale : "ar";

  if (stmts.findUserByUsername.get(u)) return res.status(409).json({ error: "username taken" });

  const hash = await bcrypt.hash(password, 10);
  let info;
  try {
    info = stmts.insertUser.run(u, hash, publicKey, loc, Date.now());
  } catch (e) {
    return res.status(409).json({ error: "username taken" });
  }
  const user = stmts.findUserById.get(info.lastInsertRowid);
  const deviceId = resolveDevice(user.id, req.body);
  const jti = createSession(user.id, req, deviceId);
  res.json({ token: signToken(user, jti), user: publicUser(user) });
});

router.post("/login", async (req, res) => {
  const { username, password, code } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "invalid payload" });
  }
  const row = stmts.findUserByUsername.get(username.trim());
  if (!row) return res.status(401).json({ error: "wrong credentials" });
  const ok = await bcrypt.compare(password, row.password_hash);
  if (!ok) return res.status(401).json({ error: "wrong credentials" });
  // إصلاح H-05 (تكميل): كائن المستخدم يجب أن يحمل token_version — كان تسجيل الدخول
  // يصدر رمزًا بـ tv=0 بعد أي رفع للإصدار فيفشل الدخول التالي
  const user = publicUser(row);
  if (row.totp_enabled) {
    if (!code) return res.json({ totp_required: true, user });
    if (!verifySecondFactor(row, code)) return res.status(401).json({ error: "invalid 2fa code" });
  }
  const jti = createSession(row.id, req, resolveDevice(row.id, req.body));
  res.json({ token: signToken(user, jti), user });
});

router.get("/me", authRequired, (req, res) => res.json({ user: publicUser(req.user) }));

router.get("/users/:username", authRequired, (req, res) => {
  const u = stmts.findUserByUsername.get(req.params.username);
  if (!u) return res.status(404).json({ error: "not found" });
  res.json({ user: { id: u.id, username: u.username, public_key: u.public_key } });
});

router.post("/update-public-key", authRequired, async (req, res) => {
  const { publicKey, oldPassword } = req.body || {};
  if (typeof publicKey !== "string" || publicKey.length < 80) return res.status(400).json({ error: "invalid" });
  // إصلاح N-04 (مراجعة v2.0): تبديل هوية E2EE قرار حسّاس — يتطلب تأكيد كلمة المرور
  // ورفع token_version (يُبطِل كل الجلسات الأخرى فورًا) لمنع الانحراف الصامت برمز مسروق
  if (typeof oldPassword !== "string" || !oldPassword) return res.status(400).json({ error: "password confirmation required" });
  const row = stmts.findUserByUsername.get(req.user.username);
  const ok = await bcrypt.compare(oldPassword, row.password_hash);
  if (!ok) return res.status(401).json({ error: "wrong password" });
  stmts.updatePublicKey.run(publicKey, req.user.id);
  stmts.bumpTokenVersion.run(req.user.id);
  stmts.deleteSessionsForUser.run(req.user.id);
  // WS-3.2b: هوية جديدة = كل تغليفات الأجهزة القديمة تغلّف مفتاحًا ملغى — تُحذف
  // وسيعيد كل جهاز يملك الهوية الجديدة تغليفها عند أول مزامنة
  stmts.deleteDeviceKeyWrapsForUser.run(req.user.id);
  res.json({ ok: true, relogin: true });
});

router.post("/change-password", authRequired, async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (typeof oldPassword !== "string" || typeof newPassword !== "string") return res.status(400).json({ error: "invalid" });
  if (!validPassword(newPassword)) return res.status(400).json({ error: "bad password" });
  const row = stmts.findUserByUsername.get(req.user.username);
  const ok = await bcrypt.compare(oldPassword, row.password_hash);
  if (!ok) return res.status(401).json({ error: "wrong password" });
  stmts.updatePassword.run(await bcrypt.hash(newPassword, 10), req.user.id);
  stmts.bumpTokenVersion.run(req.user.id);
  stmts.deleteSessionsForUser.run(req.user.id);
  // إصلاح H-05: إبطال كل الجلسات القديمة فورًا — يتضمن الرمز الحالي نفسه
  res.json({ ok: true, relogin: true });
});

/* ================== إدارة الجلسات (P0-2) ================== */
router.get("/sessions", authRequired, (req, res) => {
  const rows = stmts.listSessions.all(req.user.id);
  res.json({
    sessions: rows.map((s) => ({
      id: s.id, created_at: s.created_at, last_seen_at: s.last_seen_at,
      user_agent: s.user_agent, ip: s.ip,
      device_id: s.device_id || null,
      device_name: s.device_name || null,
      current: req.auth.jti === s.id,
    })),
  });
});

router.delete("/sessions/:id", authRequired, (req, res) => {
  const id = String(req.params.id || "");
  const r = stmts.revokeSession.run(Date.now(), id, req.user.id);
  if (!r.changes) return res.status(404).json({ error: "session not found" });
  res.json({ ok: true, relogin: req.auth.jti === id });
});

/* ================== إدارة الأجهزة (WS-3.2) ================== */
router.get("/devices", authRequired, (req, res) => {
  const rows = stmts.listDevices.all(req.user.id);
  const cur = req.auth.jti ? stmts.getSession.get(req.auth.jti) : null;
  const curId = cur ? cur.device_id : null;
  res.json({
    devices: rows.map((d) => ({ ...d, current: !!curId && d.id === curId })),
  });
});

// فصل جهاز: يُبطل الجهاز وجميع جلساته — الجهاز الحالي = خروج فوري
// كما يحذف حمولة مفاتيحه المغلّفة فورًا: جهاز مُفصول لا يُعاد إحياؤه ولا يُحَفَّظ له شيء
router.delete("/devices/:id", authRequired, (req, res) => {
  const id = String(req.params.id || "");
  const r = stmts.revokeDevice.run(Date.now(), id, req.user.id);
  if (!r.changes) return res.status(404).json({ error: "device not found" });
  const cur = req.auth.jti ? stmts.getSession.get(req.auth.jti) : null;
  const isCurrentDevice = !!(cur && cur.device_id === id);
  stmts.deleteSessionsForDevice.run(req.user.id, id);
  stmts.deleteDeviceKeyWrap.run(req.user.id, id);
  metrics.inc("device_revocations");
  res.json({ ok: true, relogin: isCurrentDevice });
});

/* ================== نقل المفاتيح بين الأجهزة (WS-3.2b) ==================
   جهاز المالك يغلّف مفاتيح الحساب (هويته) إلى المفتاح العام لجهاز آخر من
   أجهزته: ECDH(جهاز المرسل، جهاز المستقبل) + AES-GCM. المخدم ينقل الحمولة
   معتمًا فقط — لا يملك أي مفتاح خاص فلا يستطيع فكها أبدًا. تُرفض التغليفة
   إن لم يكن المرسل/المستقبل جهازَي المالك نفسه، أو لم يطق مفتاح المرسل
   المعلن مفتاحَ جهازه المسجّل فعليًا (سلامة السلسلة). */
const WRAP_FIELD_RE = /^[A-Za-z0-9+/=]+$/;
function validWrapPayload(p) {
  if (!p || typeof p !== "object") return false;
  return ["wrapped_key", "iv", "sender_public_key"].every((k) =>
    typeof p[k] === "string" && p[k].length >= 16 && p[k].length <= 4096 && WRAP_FIELD_RE.test(p[k])
  );
}
// المرسل يغلّف مفاتيح الحساب إلى جهاز مستقبل مسجّل لنفس المستخدم
router.post("/devices/key-wrap", authRequired, (req, res) => {
  const { deviceId, fromDeviceId, payload } = req.body || {};
  if (typeof deviceId !== "string" || typeof fromDeviceId !== "string" || !validWrapPayload(payload)) {
    metrics.inc("device_key_wrap_rejects");
    return res.status(400).json({ error: "invalid payload" });
  }
  const target = stmts.getDeviceForUser.get(deviceId, req.user.id);
  if (!target || target.revoked_at) return res.status(404).json({ error: "device not found" });
  // جهاز بلا مفتاح عام لا يستطيع الفك أبدًا — التغليفة له بلا جدوى
  if (!target.device_public_key) return res.status(400).json({ error: "target device has no device key" });
  const sender = stmts.getDeviceForUser.get(fromDeviceId, req.user.id);
  if (!sender || sender.revoked_at) return res.status(404).json({ error: "sender device not found" });
  if (!sender.device_public_key || payload.sender_public_key !== sender.device_public_key) {
    metrics.inc("device_key_wrap_rejects");
    return res.status(400).json({ error: "sender key mismatch" });
  }
  stmts.upsertDeviceKeyWrap.run(deviceId, req.user.id, JSON.stringify(payload), fromDeviceId, Date.now());
  metrics.inc("device_key_wraps");
  res.json({ ok: true });
});
// المستقبل (الجهاز الحالي للجلسة) يجلب حمولته المغلّفة ليفكّها محليًا بمفتاح جهازه
router.get("/devices/key-wrap", authRequired, (req, res) => {
  const cur = req.auth.jti ? stmts.getSession.get(req.auth.jti) : null;
  if (!cur || !cur.device_id) return res.status(404).json({ error: "no device bound to session" });
  const row = stmts.getDeviceKeyWrap.get(cur.device_id, req.user.id);
  if (!row) return res.status(404).json({ error: "no wrap for this device" });
  res.json({ payload: JSON.parse(row.payload), from_device_id: row.from_device_id, updated_at: row.updated_at });
});

/* ================== 2FA / TOTP (P0-2) ================== */
router.post("/2fa/setup", authRequired, (req, res) => {
  const row = stmts.findTotpById.get(req.user.id);
  if (row.totp_enabled) return res.status(400).json({ error: "2FA already enabled" });
  const secret = base32Encode(crypto.randomBytes(20));
  stmts.setTotpSecret.run(secret, req.user.id);
  const label = encodeURIComponent("Yijeeb:" + row.username);
  res.json({
    secret,
    otpauth_url: `otpauth://totp/${label}?secret=${secret}&issuer=Yijeeb&algorithm=SHA1&digits=6&period=30`,
  });
});

router.post("/2fa/verify", authRequired, (req, res) => {
  const { code } = req.body || {};
  const row = stmts.findTotpById.get(req.user.id);
  if (!row || !row.totp_secret) return res.status(400).json({ error: "run setup first" });
  if (row.totp_enabled) return res.status(400).json({ error: "2FA already enabled" });
  if (!verifyTotp(row.totp_secret, code)) return res.status(401).json({ error: "invalid 2fa code" });
  stmts.enableTotp.run(row.id);
  stmts.clearRecoveryCodes.run(row.id);
  const codes = generateRecoveryCodes();
  for (const c of codes) stmts.insertRecoveryCode.run(row.id, hashCode(c));
  // تفعيل 2FA يُبطل كل الجلسات الأخرى (ورمز الحالي) — إعادة دخول بـ2FA
  stmts.bumpTokenVersion.run(row.id);
  stmts.deleteSessionsForUser.run(row.id);
  res.json({ ok: true, relogin: true, recovery_codes: codes });
});

router.post("/2fa/disable", authRequired, async (req, res) => {
  const { password, code } = req.body || {};
  const row = stmts.findTotpById.get(req.user.id);
  if (!row || !row.totp_enabled) return res.status(400).json({ error: "2FA not enabled" });
  const ok = await bcrypt.compare(String(password || ""), row.password_hash);
  if (!ok) return res.status(401).json({ error: "wrong password" });
  if (!verifySecondFactor(row, code)) return res.status(401).json({ error: "invalid 2fa code" });
  stmts.disableTotp.run(row.id);
  stmts.clearRecoveryCodes.run(row.id);
  stmts.bumpTokenVersion.run(row.id);
  stmts.deleteSessionsForUser.run(row.id);
  res.json({ ok: true, relogin: true });
});

/* ================== Key Backup ================== */
router.post("/key-backup", authRequired, (req, res) => {
  const { ciphertext, iv, salt, iterations } = req.body || {};
  if (typeof ciphertext !== "string" || typeof iv !== "string" || typeof salt !== "string") {
    return res.status(400).json({ error: "invalid payload" });
  }
  if (!Number.isInteger(iterations) || iterations < 100000) return res.status(400).json({ error: "iterations too low" });
  stmts.upsertKeyBackup.run(req.user.id, ciphertext, iv, salt, iterations, Date.now());
  res.json({ ok: true });
});

router.get("/key-backup", authRequired, (req, res) => {
  const row = stmts.getKeyBackup.get(req.user.id);
  if (!row) return res.status(404).json({ error: "no backup" });
  res.json(row);
});

router.delete("/key-backup", authRequired, (req, res) => {
  stmts.deleteKeyBackup.run(req.user.id);
  res.json({ ok: true });
});

module.exports = { router, verifyToken, JWT_SECRET, authRequired, sessionValid, generateTotpCode, resolveDevice };
