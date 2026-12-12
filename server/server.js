const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Server } = require("socket.io");
const { db, dbPath, stmts, saveMessage, getHistory, stats } = require("./db");
const { router: authRouter, verifyToken, authRequired, sessionValid } = require("./auth");
const security = require("./security");
const push = require("./push");
const metrics = require("./metrics");
const rtc = require("./rtc");
const twa = require("./twa");
const alerts = require("./alerts");

push.init();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  // إصلاح N-02 (مراجعة v2.0): قصر أصل Socket.IO بدل "*" — العميل يُقدّم من الخادم نفسه
  cors: { origin: process.env.ALLOWED_ORIGIN || false, methods: ["GET", "POST"] },
  maxHttpBufferSize: 1e6,
  pingTimeout: 30000,
});

app.set("trust proxy", (process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true") ? 1 : 0);
app.use(security.securityHeaders);
// مراقبة HTTP — عدّادات فقط، لا محتوى
app.use((req, res, next) => {
  metrics.inc("http_requests");
  res.on("finish", () => {
    if (res.statusCode >= 500) metrics.inc("http_5xx");
    else if (res.statusCode >= 400) metrics.inc("http_4xx");
  });
  next();
});
app.use(security.requireJson);
app.use(express.json({ limit: "64kb" }));
// TWA (WS-3.1): Digital Asset Links لتطبيق أندرويد — قبل التوجيه الثابت لضمان الأولوية.
// المسار الوحيد لهذا الملف — المعالج في server/twa.js (متغيرات ANDROID_PACKAGE_NAME /
// ANDROID_CERT_FINGERPRINTS). أي تعديل مستقبلي على البيان يمر عبر twa.js واختباراته.
app.get("/.well-known/assetlinks.json", twa.assetLinksHandler);
// إصلاح: لا تخزين عميق للواجهة — إعادة تحقق عبر ETag (304 للملفات دون تغيير).
// كان maxAge:1h يمنع المستخدمين من الحصول على تحديثات الواجهة فور نشرها.
app.use(express.static(path.join(__dirname, "..", "app"), { etag: true, lastModified: true, setHeaders(res, p) {
  // إصلاح M-03: sw.js بلا تخزين إطلاقًا — التخزين ليوم كامل كان يعيق تحديث عامل الخدمة حتى 24 ساعة
  if (p.endsWith("sw.js")) { res.setHeader("Cache-Control", "no-cache"); return; }
  // ملفات الأيقونات والمانيفست يمكن تخزينها يومًا كاملًا (نادرًا ما تتغير)
  if (p.includes(`${path.sep}icons${path.sep}`) || p.endsWith("manifest.json")) {
    res.setHeader("Cache-Control", "public, max-age=86400");
  }
} }));

// Rate limits
app.use("/api/auth/login", security.authLimiter);
app.use("/api/auth/register", security.authLimiter);
app.use("/api/", security.apiLimiter);
app.use("/api/attachments", security.uploadLimiter);
app.use("/api/auth", authRouter);

// ===== Health + Stats =====
// إصلاح N-10 (مراجعة v2.0): بلا إحصاءات أعمال للعامة — العدود المحمية خلف /api/stats
app.get("/health", (_q, res) => res.json({ ok: true, app: "yijeeb-chat", uptime: process.uptime() }));

// P1-5: فحص عميق — سلامة DB، الذاكرة، المساحة، نسبة الأخطاء (محمي بنفس مفتاح /metrics)
app.get("/health/deep", (req, res) => {
  if (!secureKeyCheck(req, "METRICS_KEY")) return res.status(403).json({ error: "forbidden" });
  const report = alerts.collectChecks({ db, dbPath, counters: metrics.counters });
  const failed = report.checks.filter((c) => !c.ok);
  res.json({ ok: failed.length === 0, app: "yijeeb-chat", uptime: process.uptime(), checks: report.checks });
});

// مفاتيح الوصول: ترويسة مفضلة + استعلام للتوافق — مقارنة ثابتة الزمن دائمًا
function secureKeyCheck(req, envName) {
  const expected = process.env[envName];
  if (!expected) return false;
  const provided = req.get("x-api-key") || req.query.key || "";
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) {
    // مقارنة هدر بزمن ثابت حتى حين يختلف الطول
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

app.get("/api/stats", (req, res) => {
  if (!secureKeyCheck(req, "STATS_KEY")) return res.status(403).json({ error: "forbidden" });
  res.json(stats());
});

// ===== مراقبة التشغيل (P1-5) — عدّادات مجهولة الهوية =====
app.get("/metrics", (req, res) => {
  if (!secureKeyCheck(req, "METRICS_KEY")) return res.status(403).json({ error: "forbidden" });
  res.json(metrics.snapshot());
});

// ===== إعدادات WebRTC (إصلاح L-10) — TURN/STUN ذاتي من البيئة بلا خدمات عامة ثابتة =====
// مع RTC_TURN_SECRET: اعتماديات TURN REST دورية موقّعة (متطابقة مع coturn --use-auth-secret)
app.get("/api/rtc/config", authRequired, (req, res) => {
  metrics.inc("rtc_configs");
  const { iceServers, mode, expiresAt } = rtc.iceServersFromEnv(req.user.id);
  res.json({ iceServers, mode, ...(expiresAt ? { expiresAt } : {}) });
});

// ===== المرفقات =====
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const MAX_FILE_SIZE = 30 * 1024 * 1024;

// WS-X: فحص العضوية قبل قراءة الجسم — كان 30MB يُستهلك من عضو مخترق/غير منتسب
function attachmentMemberGuard(req, res, next) {
  const convId = Number(req.query.conversationId);
  if (!Number.isInteger(convId)) return res.status(400).json({ error: "bad convId" });
  if (!stmts.isMember.get(convId, req.user.id)) return res.status(403).json({ error: "forbidden" });
  req.attachmentConvId = convId;
  next();
}

app.post(
  "/api/attachments",
  authRequired,
  attachmentMemberGuard,
  express.raw({ type: "application/octet-stream", limit: MAX_FILE_SIZE }),
  async (req, res) => {
    const convId = req.attachmentConvId;
    if (!req.body || !Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: "empty body" });

    const id = crypto.randomBytes(16).toString("hex");
    // إصلاح N-03 (مراجعة v2.0): كتابة غير متزامنة — كان writeFileSync يجمد حلقة الأحداث حتى 30MB
    await fs.promises.writeFile(path.join(UPLOAD_DIR, id + ".bin"), req.body);
    stmts.insertAttachment.run(id, convId, req.user.id, req.body.length, Date.now());
    res.json({ id, size: req.body.length });
  }
);

app.get("/api/attachments/:id", authRequired, (req, res) => {
  const row = stmts.getAttachment.get(req.params.id);
  if (!row) return res.status(404).json({ error: "not found" });
  if (!stmts.isMember.get(row.conversation_id, req.user.id)) return res.status(403).json({ error: "forbidden" });
  const p = path.join(UPLOAD_DIR, req.params.id + ".bin");
  if (!fs.existsSync(p)) return res.status(410).json({ error: "gone" });
  // إصلاح N-06 (مراجعة v2.0): الطول الفعلي من القرص لا من السجل — رفض عدم التطابق
  const st = fs.statSync(p);
  if (st.size !== row.size_bytes) return res.status(409).json({ error: "size mismatch" });
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Length", st.size);
  res.setHeader("Cache-Control", "private, max-age=86400");
  fs.createReadStream(p).pipe(res);
});

// ===== إطار الوكلاء الخادمي (server/agents) — بوابات: سياسة حتمية ← موافقة ← تنفيذ ← تحقق مستقل ← سجل تدقيق
// يُفعّل افتراضيًا؛ AGENTS_ENABLED=0 لتعطيله كليًا
let agentsRuntime = null;
if (process.env.AGENTS_ENABLED !== "0") {
  try {
    const { build_runtime } = require("./agents");
    agentsRuntime = build_runtime({ dataDir: DATA_DIR, io, pushModule: push, yijeebDbPath: dbPath });
    console.log(`[agents] جاهز — ${Object.keys(agentsRuntime.orchestrator.agents).length} وكلاء · ${agentsRuntime.registry.names().length} أداة`);
  } catch (e) {
    console.error("[agents] تعذر بناء بيئة الوكلاء:", e.message);
  }
}

// ===== نسخ احتياطي مجدول (P0-4) — يعمل فقط عند تحديد BACKUP_DIR =====
let backupTimer = null;
if (process.env.BACKUP_DIR) {
  const { backupAll } = require("./backup");
  const runBackup = () => {
    try {
      const r = backupAll({
        dataDir: DATA_DIR,
        backupDir: process.env.BACKUP_DIR,
        keep: Number(process.env.BACKUP_KEEP) || 7,
      });
      console.log("[backup]", r.ok ? "ok" : "failed", (r.results || []).map((x) => x.dest || x.error).join(" | "));
    } catch (e) { console.error("[backup]", e.message); }
  };
  setTimeout(runBackup, 10_000).unref();
  backupTimer = setInterval(runBackup, Number(process.env.BACKUP_INTERVAL_MS) || 24 * 3600 * 1000);
  if (backupTimer.unref) backupTimer.unref();
}

// ===== المحادثات =====
app.get("/api/conversations", authRequired, (req, res) => {
  res.json({ conversations: stmts.convList.all(req.user.id, req.user.id, req.user.id, req.user.id) });
});

app.post("/api/conversations", authRequired, (req, res) => {
  const { type, name, members } = req.body || {};
  if (!["dm", "group", "channel"].includes(type)) return res.status(400).json({ error: "bad type" });
  // إصلاح: تحقق من شكل قائمة الأعضاء — كانت أي قيمة تُكرَّر حرفًا حرفًا
  const memberList = Array.isArray(members)
    ? members.filter((u) => typeof u === "string" && u).slice(0, 50)
    : [];

  const info = stmts.insertConv.run(type, name || null, req.user.id, Date.now());
  const cid = info.lastInsertRowid;
  stmts.addMember.run(cid, req.user.id, "owner", Date.now());
  for (const uname of memberList) {
    const u = stmts.findUserByUsername.get(uname);
    if (u) stmts.addMember.run(cid, u.id, "member", Date.now());
  }
  res.json({ id: cid });
});

app.get("/api/conversations/:id/messages", authRequired, (req, res) => {
  if (!stmts.isMember.get(req.params.id, req.user.id)) return res.status(403).json({ error: "forbidden" });
  // ترقيم مؤشري (P0-5): `before` = معرّف أقدم رسالة معروضة — بلا OFFSET
  let before = null;
  if (req.query.before != null) {
    before = Number(req.query.before);
    if (!Number.isInteger(before) || before <= 0) return res.status(400).json({ error: "bad cursor" });
  }
  const { messages, hasMore } = getHistory(req.params.id, 100, before);
  res.json({ messages, hasMore });
});

app.get("/api/conversations/:id/members", authRequired, (req, res) => {
  if (!stmts.isMember.get(req.params.id, req.user.id)) return res.status(403).json({ error: "forbidden" });
  res.json({ members: stmts.membersOf.all(req.params.id) });
});

app.post("/api/conversations/:id/members", authRequired, (req, res) => {
  const { username } = req.body || {};
  if (!username) return res.status(400).json({ error: "username required" });
  const role = stmts.memberRole.get(req.params.id, req.user.id);
  if (!role || !["owner", "admin"].includes(role.role)) return res.status(403).json({ error: "not allowed" });

  const target = stmts.findUserByUsername.get(username);
  if (!target) return res.status(404).json({ error: "user not found" });
  if (!target.public_key) return res.status(400).json({ error: "target has no public key" });
  if (stmts.isMember.get(req.params.id, target.id)) return res.status(409).json({ error: "already a member" });

  stmts.addMember.run(req.params.id, target.id, "member", Date.now());
  io.to("conv:" + req.params.id).emit("member:added", { userId: target.id, username: target.username });
  res.json({ ok: true, member: { id: target.id, username: target.username, public_key: target.public_key } });
});

app.delete("/api/conversations/:id/members/:userId", authRequired, (req, res) => {
  const role = stmts.memberRole.get(req.params.id, req.user.id);
  if (!role || !["owner", "admin"].includes(role.role)) return res.status(403).json({ error: "not allowed" });
  const targetId = Number(req.params.userId);
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: "bad user id" });
  if (targetId === req.user.id) return res.status(400).json({ error: "cannot remove self" });
  // إصلاح: مالك المحادثة لا يُزيل من عضويتها — كان مدير آخر يستطيع تجريد المنشئ من الوصول
  const conv = stmts.convById.get(req.params.id);
  if (conv && conv.owner_id === targetId) return res.status(403).json({ error: "owner cannot be removed" });
  stmts.removeMember.run(req.params.id, targetId);
  stmts.deleteGroupKeyForUser.run(req.params.id, targetId);
  io.to("conv:" + req.params.id).emit("member:removed", { userId: targetId });
  res.json({ ok: true });
});

// ===== Group keys =====
app.post("/api/conversations/:id/group-key/bulk", authRequired, (req, res) => {
  const { entries, key_version } = req.body || {};
  if (!Array.isArray(entries) || !entries.length) return res.status(400).json({ error: "entries required" });
  const version = Number.isInteger(key_version) && key_version > 0 ? key_version : 1;

  const role = stmts.memberRole.get(req.params.id, req.user.id);
  if (!role || !["owner", "admin"].includes(role.role)) return res.status(403).json({ error: "not allowed" });

  const conv = stmts.convById.get(req.params.id);
  if (!conv) return res.status(404).json({ error: "conversation not found" });
  if (version <= conv.current_key_version) {
    return res.status(409).json({ error: "key_version too old", current: conv.current_key_version });
  }

  const memberIds = new Set(stmts.membersOf.all(req.params.id).map((m) => m.id));
  const now = Date.now();

  db.exec("BEGIN");
  let updated = 0;
  try {
    for (const e of entries) {
      if (!memberIds.has(e.userId)) continue;
      if (typeof e.wrapped_key !== "string" || typeof e.iv !== "string") continue;
      stmts.upsertGroupKey.run(req.params.id, e.userId, req.user.id, e.wrapped_key, e.iv, version, now);
      updated++;
    }
    stmts.setKeyVersion.run(version, req.params.id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    return res.status(500).json({ error: "transaction failed" });
  }

  io.to("conv:" + req.params.id).emit("group-key:updated", { by: req.user.id, key_version: version });
  // إصلاح L-11: العدّاد يعرض المحدّث فعلًا لا طول القائمة المرسلة
  res.json({ ok: true, updated, key_version: version });
});

app.get("/api/conversations/:id/group-key", authRequired, (req, res) => {
  if (!stmts.isMember.get(req.params.id, req.user.id)) return res.status(403).json({ error: "forbidden" });
  const row = stmts.getGroupKey.get(req.params.id, req.user.id);
  const conv = stmts.convById.get(req.params.id);
  res.json({
    ...(row || { wrapped_key: null }),
    current_key_version: conv?.current_key_version || 1,
  });
});

app.get("/api/conversations/:id/key-state", authRequired, (req, res) => {
  if (!stmts.isMember.get(req.params.id, req.user.id)) return res.status(403).json({ error: "forbidden" });
  const conv = stmts.convById.get(req.params.id);
  const mine = db.prepare("SELECT key_version FROM group_keys WHERE conversation_id = ? AND user_id = ?").get(req.params.id, req.user.id);
  res.json({
    current: conv?.current_key_version || 1,
    mine: mine?.key_version || 0,
    up_to_date: (mine?.key_version || 0) === (conv?.current_key_version || 1),
  });
});

// ===== Stories =====
app.post("/api/stories", authRequired, (req, res) => {
  const { ciphertext, iv, type, wrapped } = req.body || {};
  if (!ciphertext || !iv) return res.status(400).json({ error: "missing" });
  // إصلاح N-07 (مراجعة v2.0): قائمة بيضاء لأنواع القصص
  const storyType = ["text", "image", "voice"].includes(type) ? type : "text";
  // H-04 الجذري: قصة بلا مفاتيح مغلّفة = غير قابلة للقراءة لأي أحد — تُرفض
  if (!Array.isArray(wrapped) || !wrapped.length) {
    return res.status(400).json({ error: "wrapped keys required (author + audience)" });
  }
  // الجمهور المسموح: المؤلف + من يشاركه محادثة — لا مفتاح لخارج الدائرة
  const viewers = new Set([req.user.id, ...stmts.storyViewers.all(req.user.id).map((r) => r.uid)]);
  const keys = [];
  for (const w of wrapped.slice(0, 50)) {
    const uid = Number(w && w.userId);
    if (!Number.isInteger(uid) || !viewers.has(uid)) continue;
    if (typeof w.wrapped_key !== "string" || !w.wrapped_key || w.wrapped_key.length > 600) continue;
    if (typeof w.iv !== "string" || !w.iv || w.iv.length > 100) continue;
    keys.push({ userId: uid, wrapped_key: w.wrapped_key, iv: w.iv });
  }
  if (!keys.length) return res.status(400).json({ error: "no valid wrapped keys in audience" });

  const now = Date.now();
  const info = stmts.insertStory.run(req.user.id, ciphertext, iv, storyType, now, now + 24 * 3600 * 1000);
  const sid = info.lastInsertRowid;
  for (const k of keys) stmts.insertStoryKey.run(sid, k.userId, k.wrapped_key, k.iv);
  res.json({ id: sid, audience: keys.length });
});

app.get("/api/stories", authRequired, (req, res) => {
  // H-04 الجذري: لا قصة بلا مفتاح مغلق لصاحب الطلب — والمفتاح نفسه فقط لصاحبه
  res.json({ stories: stmts.listStories.all(req.user.id, Date.now()) });
});

// ===== Push (Web Push / VAPID) =====
app.get("/api/push/vapid-public", (_req, res) => {
  const k = push.vapidPublicKey();
  if (!k) return res.status(503).json({ error: "push disabled" });
  res.json({ publicKey: k });
});

app.post("/api/push/subscribe", authRequired, (req, res) => {
  const { subscription } = req.body || {};
  if (!subscription || typeof subscription.endpoint !== "string") {
    return res.status(400).json({ error: "invalid subscription" });
  }
  // حد حجم الاشتراك — منع تخزين سلسلة JSON ضخمة في القاعدة
  if (JSON.stringify(subscription).length > 8000) return res.status(400).json({ error: "subscription too large" });
  push.registerSubscription(req.user.id, subscription);
  res.json({ ok: true });
});

app.post("/api/push/unsubscribe", authRequired, (req, res) => {
  const { subscription } = req.body || {};
  // إصلاح: الإلغاء مقيد بمالك الاشتراك — كان أي مستخدم يملك JSON الاشتراك
  // يستطيع حذف اشتراك دفع مستخدم آخر
  if (subscription) push.unregisterSubscription(subscription, req.user.id);
  res.json({ ok: true });
});

// error handler أخيرًا
app.use(security.errorHandler);

// ===== Socket.IO =====
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error("unauthorized"));
  const p = verifyToken(token);
  if (!p) return next(new Error("unauthorized"));
  const user = stmts.findUserById.get(p.sub);
  if (!user) return next(new Error("unauthorized"));
  // إصلاح H-05: رمز صادر قبل رفع token_version (مثلًا بعد تغيير كلمة المرور) يُرفض
  if ((p.tv || 0) !== (user.token_version || 0)) return next(new Error("unauthorized"));
  // P0-2: الجلسة (jti) يجب أن تكون حية وغير مُبطلة
  if (!sessionValid(p, user)) return next(new Error("unauthorized"));
  socket.user = user;
  // إصلاح M-01: عدّادان منفصلان — عاصفة مرشحات ICE أثناء مكالمة لا تستهلك حد الرسائل
  socket._msgCount = 0;
  socket._msgWindow = Date.now();
  socket._callCount = 0;
  socket._callWindow = Date.now();
  next();
});

function checkSocketRate(socket) {
  const now = Date.now();
  if (now - socket._msgWindow > 10000) { socket._msgWindow = now; socket._msgCount = 0; }
  socket._msgCount++;
  if (socket._msgCount > 20) {
    socket.emit("message:rejected", { reason: "rate_limit" });
    return false;
  }
  return true;
}

function checkEphemeralOnlyRemoved() {} // إصلاح N-11: حذف الدالة الميتة — الاحتفاظ باسم موثق فارغ يمنع كسر أي مرجع قديم
void checkEphemeralOnlyRemoved;

const presence = new Map(); // userId -> Set(socketId)
function broadcastPresence(userId, online) {
  const convs = db.prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ?").all(userId);
  for (const c of convs) io.to("conv:" + c.conversation_id).emit("presence", { userId, online });
}

// ===== Calls (WebRTC signaling) — الوسائط تُنقل طرف-لططف عبر DTLS-SRTP، الخادم يمرر الإشارات فقط =====
const activeCalls = new Map(); // userId -> peerUserId

function emitToUser(userId, event, payload, exceptSocketId = null) {
  for (const [, s] of io.sockets.sockets) {
    if (s.user && s.user.id === userId && s.id !== exceptSocketId) s.emit(event, payload);
  }
}
function userOnline(userId) {
  for (const [, s] of io.sockets.sockets) if (s.user && s.user.id === userId) return true;
  return false;
}
function usersShareConversation(a, b) {
  const row = db.prepare(
    "SELECT COUNT(*) AS n FROM conversation_members a JOIN conversation_members b ON a.conversation_id = b.conversation_id WHERE a.user_id = ? AND b.user_id = ?"
  ).get(a, b);
  return row.n > 0;
}
function callBusyCheck(socket, to) {
  if (activeCalls.has(socket.user.id) || activeCalls.has(to)) {
    socket.emit("call:error", { reason: "busy" });
    return true;
  }
  return false;
}
function clearCall(a, b) { activeCalls.delete(a); activeCalls.delete(b); }

function checkCallRate(socket) {
  const now = Date.now();
  if (now - socket._callWindow > 10000) { socket._callWindow = now; socket._callCount = 0; }
  socket._callCount++;
  return socket._callCount <= 60; // مكالمات: ICE مرشحون كثيرون — حد مستقل عن الرسائل
}

io.on("connection", (socket) => {
  const uid = socket.user.id;
  metrics.inc("ws_connections");
  if (agentsRuntime) agentsRuntime.attach(socket); // أحداث الوكلاء: agent:run / agent:decide / agent:approvals
  if (!presence.has(uid)) presence.set(uid, new Set());
  presence.get(uid).add(socket.id);
  broadcastPresence(uid, true);

  const convs = db.prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ?").all(uid);
  for (const c of convs) socket.join("conv:" + c.conversation_id);

  // إصلاح H-02: لا تسريب حضور عابر للمحادثات — المتصلون المعروضون لكل مستخدم
  // يُقتصر على من يشاركه محادثة واحدة على الأقل في قاعدة البيانات.
  const sharedIds = new Set(
    db.prepare(
      "SELECT DISTINCT b.user_id AS uid FROM conversation_members a JOIN conversation_members b ON a.conversation_id = b.conversation_id WHERE a.user_id = ?"
    ).all(uid).map((r) => r.uid)
  );
  socket.emit("presence:init",
    [...presence.keys()].filter(id => id !== uid && sharedIds.has(id)));

  socket.on("join", ({ conversationId }) => {
    if (stmts.isMember.get(conversationId, uid)) socket.join("conv:" + conversationId);
  });

  socket.on("message", (payload) => {
    if (!checkSocketRate(socket)) return;
    const { conversationId, ciphertext, iv, type, ephemeral_ttl, key_version, attachmentId } = payload || {};
    if (!conversationId || !ciphertext || !iv) return;
    if (!stmts.isMember.get(conversationId, uid)) return;

    const conv = stmts.convById.get(conversationId);
    if (!conv) return;

    if (conv.type !== "dm") {
      const kv = Number.isInteger(key_version) ? key_version : 1;
      if (kv !== conv.current_key_version) {
        socket.emit("message:rejected", { conversationId, reason: "key_version_mismatch", expected: conv.current_key_version, got: kv });
        return;
      }
    }

    if (attachmentId) {
      const att = stmts.getAttachment.get(attachmentId);
      if (!att || att.conversation_id !== conversationId) {
        socket.emit("message:rejected", { conversationId, reason: "bad_attachment" });
        return;
      }
    }

    const saved = saveMessage({
      conversationId, userId: uid, type: type || "text",
      ciphertext, iv, ephemeralTtl: ephemeral_ttl || 0,
      time: Date.now(), keyVersion: key_version || 1, attachmentId,
    });
    metrics.inc("messages");
    saved.senderName = socket.user.username;
    io.to("conv:" + conversationId).emit("message", saved);

    if (saved.ephemeral_ttl > 0) {
      setTimeout(() => {
        stmts.deleteMessage.run(saved.id);
        io.to("conv:" + conversationId).emit("message:deleted", { id: saved.id });
      }, saved.ephemeral_ttl * 1000);
    }

    // Push لغير المتصلين
    const members = db.prepare(
      "SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?"
    ).all(conversationId, uid);
    const onlineUserIds = new Set();
    for (const [, s] of io.sockets.sockets) {
      if (s.user) onlineUserIds.add(s.user.id);
    }
    for (const m of members) {
      if (onlineUserIds.has(m.user_id)) continue;
      // الدفع اختياري — فشله لا يُسقط حلقة الرسائل ولا ينتج وعدًا غير معالج
      try {
        const p = push.sendToUser(m.user_id, {
          title: socket.user.username,
          body: saved.type === "text" ? "أرسل رسالة جديدة" : "أرسل مرفقًا",
          data: { conversationId: String(conversationId), messageId: String(saved.id) },
        });
        if (p && p.catch) p.catch(() => {});
      } catch { /* الدفع اختياري */ }
    }
  });

  socket.on("message:delete", ({ messageId }) => {
    if (!Number.isInteger(messageId)) return;
    const row = stmts.getMessage.get(messageId);
    if (!row) return;
    if (row.sender_id !== uid) {
      socket.emit("message:rejected", { reason: "not_owner" });
      return;
    }
    stmts.deleteMessage.run(messageId);
    io.to("conv:" + row.conversation_id).emit("message:deleted", { id: messageId });
  });

  socket.on("message:edit", ({ messageId, ciphertext, iv }) => {
    if (!Number.isInteger(messageId) || !ciphertext || !iv) return;
    const row = stmts.getMessage.get(messageId);
    if (!row) return;
    if (row.sender_id !== uid) return socket.emit("message:rejected", { reason: "not_owner" });
    if (row.type !== "text") return socket.emit("message:rejected", { reason: "cannot_edit_file" });
    const now = Date.now();
    stmts.updateMessage.run(ciphertext, iv, now, messageId);
    // WS-X: senderId + keyVersion في البث — يحتاجهما فك الغلاف المربوط بـ AAD لدى المستقبلين
    io.to("conv:" + row.conversation_id).emit("message:edited", {
      id: messageId, ciphertext, iv, edited_at: now,
      senderId: row.sender_id, keyVersion: row.key_version || 1,
    });
  });

  socket.on("typing", ({ conversationId, isTyping }) => {
    // إصلاح N-01 (مراجعة v2.0): فحص العضوية — كان البث إلى الغرفة ممكنًا بلا انتساب
    if (!stmts.isMember.get(conversationId, uid)) return;
    socket.to("conv:" + conversationId).emit("typing", {
      conversationId, userId: uid, name: socket.user.username, isTyping: !!isTyping,
    });
  });

  socket.on("read", ({ conversationId, messageId }) => {
    // إصلاح N-01 (مراجعة v2.0): فحص العضوية — لا أحداث قراءة في غرف أجنبية
    if (!stmts.isMember.get(conversationId, uid)) return;
    // إصلاح: لا يقبل معرّف رسالة اعتباطيًا — كان يمكن رفع last_read_id إلى رقم خيالي
    if (!Number.isInteger(messageId) || messageId < 0) return;
    const max = stmts.lastMsgId.get(conversationId);
    if (!max || !max.m || messageId > max.m) return;
    db.prepare("UPDATE conversation_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ?")
      .run(messageId, conversationId, uid);
    socket.to("conv:" + conversationId).emit("read", { conversationId, userId: uid, messageId });
  });

  // ===== Call signaling =====
  socket.on("call:offer", ({ to, offer, video }) => {
    if (!checkCallRate(socket)) return;
    if (!Number.isInteger(to) || to === uid || !offer || offer.type !== "offer" || typeof offer.sdp !== "string") return;
    if (!usersShareConversation(uid, to)) return socket.emit("call:error", { reason: "forbidden" });
    if (callBusyCheck(socket, to)) return;
    if (!userOnline(to)) return socket.emit("call:error", { reason: "offline" });
    activeCalls.set(uid, to);
    activeCalls.set(to, uid);
    emitToUser(to, "call:incoming", { from: uid, name: socket.user.username, offer, video: !!video });
  });

  socket.on("call:answer", ({ to, answer }) => {
    if (!checkCallRate(socket)) return;
    if (activeCalls.get(uid) !== to) return;
    if (!answer || answer.type !== "answer" || typeof answer.sdp !== "string") return;
    emitToUser(to, "call:answered", { from: uid, answer });
    // مزامنة بقية نوافذ نفس المستخدم (قبلت من نافذة — أغلق الرنين في الأخرى)
    emitToUser(uid, "call:taken", { from: uid }, socket.id);
  });

  socket.on("call:ice", ({ to, candidate }) => {
    if (!checkCallRate(socket)) return;
    if (activeCalls.get(uid) !== to) return;
    if (!candidate || typeof candidate !== "object" || typeof candidate.candidate !== "string") return;
    emitToUser(to, "call:ice", { from: uid, candidate });
  });

  socket.on("call:reject", ({ to }) => {
    // إصلاح: لا إذاع أحداث مكالمة لمستخدم بلا مكالمة قائمة معه — كان أي مصادق
    // يستطيع إرسال "رفض/انتهاء/إلغاء" وهمي لأي مستخدم آخر بلا علاقة
    if (activeCalls.get(uid) !== to) return;
    clearCall(uid, to);
    emitToUser(to, "call:rejected", { from: uid });
  });

  socket.on("call:end", ({ to }) => {
    if (activeCalls.get(uid) !== to) return;
    clearCall(uid, to);
    emitToUser(to, "call:ended", { from: uid });
  });

  socket.on("call:cancel", ({ to }) => {
    if (activeCalls.get(uid) !== to) return;
    clearCall(uid, to);
    emitToUser(to, "call:cancelled", { from: uid });
  });

  socket.on("disconnect", () => {
    presence.get(uid)?.delete(socket.id);
    if (presence.get(uid)?.size === 0) { presence.delete(uid); broadcastPresence(uid, false); }
    // إن قطع أثناء مكالمة: أبلغ الطرف الآخر
    const peer = activeCalls.get(uid);
    if (peer !== undefined) { clearCall(uid, peer); emitToUser(peer, "call:ended", { from: uid }); }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Yijeeb chat on http://localhost:${PORT}`);
  console.log(`DB: ${dbPath}`);
});

// P1-5: حلقة المراقبة الدورية — فحص DB/ذاكرة/مساحة/أخطاء + تنبيهات (webhook أو سجل)
if ((process.env.ALERTS_ENABLED || "1") !== "0") {
  alerts.startMonitoring({ db, dbPath, counters: metrics.counters });
}

// إصلاح H-03/M-08: مسح دوري — رسائل زوالية منتهية وقصص منتهية تُحذف من القاعدة
// حتى بعد إعادة التشغيل (المؤقت في الذاكرة وحده يفقد المهام عند restart فتنجو الزوالية)
const SWEEP_MS = 10 * 60 * 1000;
setInterval(() => {
  try {
    db.prepare("DELETE FROM messages WHERE ephemeral_ttl > 0 AND time + ephemeral_ttl * 1000 <= ?").run(Date.now());
    db.prepare("DELETE FROM stories WHERE expires_at <= ?").run(Date.now());
  } catch (e) { console.error("[sweep]", e.message); }
}, SWEEP_MS).unref();

// إصلاح N-09 (مراجعة v2.0): إغلاق رشيق عند SIGTERM/SIGINT — يشمل إطار الوكلاء (agents.db)
function gracefulShutdown(sig) {
  console.log(`[shutdown] ${sig} — إغلاق رشيق…`);
  if (backupTimer) { clearInterval(backupTimer); backupTimer = null; }
  if (agentsRuntime) { try { agentsRuntime.stop(); } catch { /* أُغلق سابقًا */ } }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
