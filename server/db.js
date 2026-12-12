const path = require("path");
const fs = require("fs");

// node:sqlite — متاح في Node 22.13+ بدون علامات
let DatabaseSync;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (e) {
  console.error("FATAL: node:sqlite غير متاح. تحتاج Node 22.13+");
  process.exit(1);
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const dbPath = path.join(DATA_DIR, "yijeeb.db");
const db = new DatabaseSync(dbPath);
// صلاحية ملف القاعدة: بيانات المستخدمين لا تُقرأ لكل مستخدمي النظام
try { fs.chmodSync(dbPath, 0o600); } catch { /* بعض الأنظمة */ }

db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA synchronous = NORMAL");
db.exec("PRAGMA foreign_keys = ON");
// ملفات WAL/SHM تحمل بيانات أيضًا — نفس صلاحية الملف الرئيسي
for (const suffix of ["-wal", "-shm"]) {
  try { fs.chmodSync(dbPath + suffix, 0o600); } catch { /* قد لا يكون موجودًا */ }
}

// ===== المخطط =====
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  email TEXT UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  public_key TEXT,
  locale TEXT DEFAULT 'ar',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK(type IN ('dm','group','channel')),
  name TEXT,
  description TEXT,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  current_key_version INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT DEFAULT 'member',
  joined_at INTEGER NOT NULL,
  last_read_id INTEGER DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT DEFAULT 'text',
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  ephemeral_ttl INTEGER DEFAULT 0,
  time INTEGER NOT NULL,
  key_version INTEGER DEFAULT 1,
  attachment_id TEXT,
  deleted INTEGER DEFAULT 0,
  edited_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_msg_conv_time ON messages(conversation_id, time DESC);
CREATE TABLE IF NOT EXISTS group_keys (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wrapped_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wrapped_key TEXT NOT NULL,
  iv TEXT NOT NULL,
  key_version INTEGER DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  uploader_id INTEGER NOT NULL REFERENCES users(id) ON DELETE SET NULL,
  size_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_att_conv ON attachments(conversation_id);
CREATE TABLE IF NOT EXISTS stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  type TEXT DEFAULT 'text',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_keys (
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wrapped_key TEXT NOT NULL,
  iv TEXT NOT NULL,
  PRIMARY KEY (story_id, user_id)
);
CREATE TABLE IF NOT EXISTS story_views (
  story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
  viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at INTEGER NOT NULL,
  PRIMARY KEY (story_id, viewer_id)
);
CREATE TABLE IF NOT EXISTS key_backups (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  salt TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_token_user ON device_tokens(user_id);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  user_agent TEXT DEFAULT '',
  ip TEXT DEFAULT '',
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, revoked_at);
CREATE TABLE IF NOT EXISTS totp_recovery (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at INTEGER,
  PRIMARY KEY (user_id, code_hash)
);
-- مزامنة الأجهزة (WS-3.2 الأساس): سجل لكل جهاز مسجّل لكل مستخدم.
-- المفتاح الأساسي مزدوج لأن نفس المتصفح قد يسجّل الدخول لحسابين مختلفين.
CREATE TABLE IF NOT EXISTS devices (
  id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT DEFAULT '',
  platform TEXT DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id, revoked_at);
-- نقل المفاتيح بين الأجهزة (WS-3.2b): حمولة مغلّفة معتمة للمخدم — تشفير من
-- جهاز المالك إلى جهازه الآخر: ECDH(مفتاح جهاز المرسل، مفتاح جهاز المستقبل)
-- + AES-GCM. المخدم لا يملك أي مفتاح خاص فلا يستطيع فكها أبدًا.
CREATE TABLE IF NOT EXISTS device_key_wraps (
  device_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  from_device_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (device_id, user_id)
);
`);

// ترحيل H-05: إصدار الرموز — تغيير كلمة المرور يرفع الإصدار فتُرفض كل الجلسات القديمة
// (IF NOT EXISTS غير مدعوم في ALTER TABLE — نُلتهم الخطأ إذا كان العمود موجودًا)
try { db.exec("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0"); }
catch (e) { /* العمود موجود مسبقًا — لا شيء */ }
// ترحيل P0-2: 2FA (TOTP) — سر مؤقت حتى التفعيل، وعلم التفعيل
try { db.exec("ALTER TABLE users ADD COLUMN totp_secret TEXT"); } catch { /* موجود */ }
try { db.exec("ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0"); } catch { /* موجود */ }
// ترحيل WS-3.2: ربط كل جلسة بجهازها — إبطال الجهاز يبطل جلساته كلها
try { db.exec("ALTER TABLE sessions ADD COLUMN device_id TEXT"); } catch { /* موجود */ }
// ترحيل WS-3.2b: المفتاح العام للجهاز نفسه — يُستخدم لتغليف مفاتيح الحساب بين
// أجهزة المالك. قابل للفراغ (أجهزة سجلت قبل هذه النسخة) حتى الدخول التالي.
try { db.exec("ALTER TABLE devices ADD COLUMN device_public_key TEXT"); } catch { /* موجود */ }

// ===== ترحيلات مرقّمة (PRAGMA user_version) =====
// CREATE TABLE IF NOT EXISTS لا يعدّل قواعدًا موجودة — كل تغيير هيكلي لاحق
// يُضاف هنا برقم متسلسل، ويُسجَّل الإنجاز في user_version فلا يتكرر.
const MIGRATIONS = [
  {
    v: 1,
    // WS-X: sender_id كان NOT NULL + ON DELETE SET NULL — تناقض يجعل حذف أي
    // مستخدم أرسل رسائل يفشل بخطأ قيد. النموذج الجديد: RESTRICT (حذف المرسل
    // يُرفض فشلًا صريحًا بدل غموض SET NULL مع NOT NULL).
    up(db) {
      const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='messages'").get();
      if (!row || !row.sql || !row.sql.includes("ON DELETE SET NULL")) return; // قاعدة جديدة أو مُصلحة
      db.exec(`
        CREATE TABLE messages_v1 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          sender_id INTEGER NOT NULL REFERENCES users(id),
          type TEXT DEFAULT 'text',
          ciphertext TEXT NOT NULL,
          iv TEXT NOT NULL,
          ephemeral_ttl INTEGER DEFAULT 0,
          time INTEGER NOT NULL,
          key_version INTEGER DEFAULT 1,
          attachment_id TEXT,
          deleted INTEGER DEFAULT 0,
          edited_at INTEGER
        );
        INSERT INTO messages_v1 (id, conversation_id, sender_id, type, ciphertext, iv, ephemeral_ttl, time, key_version, attachment_id, deleted, edited_at)
          SELECT id, conversation_id, sender_id, type, ciphertext, iv, ephemeral_ttl, time, key_version, attachment_id, deleted, edited_at FROM messages;
        DROP TABLE messages;
        ALTER TABLE messages_v1 RENAME TO messages;
        CREATE INDEX IF NOT EXISTS idx_msg_conv_time ON messages(conversation_id, time DESC);
      `);
    },
  },
];

function runMigrations() {
  let applied = 0;
  try { applied = Number(db.prepare("PRAGMA user_version").get().user_version) || 0; } catch { applied = 0; }
  for (const m of MIGRATIONS) {
    if (m.v <= applied) continue;
    db.exec("BEGIN");
    try {
      m.up(db);
      db.exec(`PRAGMA user_version = ${m.v}`);
      db.exec("COMMIT");
      console.log(`[db] migration v${m.v} applied`);
    } catch (e) {
      db.exec("ROLLBACK");
      console.error(`[db] migration v${m.v} FAILED:`, e.message);
      throw e;
    }
  }
}
runMigrations();

// ===== استعلامات جاهزة =====
const stmts = {
  insertMessage: db.prepare(
    `INSERT INTO messages (conversation_id, sender_id, type, ciphertext, iv, ephemeral_ttl, time, key_version, attachment_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ),
  history: db.prepare(
    `SELECT id, conversation_id AS conversationId, sender_id AS senderId,
            (SELECT username FROM users WHERE id = m.sender_id) AS senderName,
            type, ciphertext, iv, ephemeral_ttl, time, key_version, attachment_id AS attachmentId,
            deleted, edited_at
     FROM messages m
     WHERE conversation_id = ?
       AND (m.ephemeral_ttl = 0 OR (m.time + m.ephemeral_ttl * 1000) > ?)
     ORDER BY time DESC, id DESC LIMIT ?`
  ),
  // ترقيم مؤشري (P0-5): جلب ما قبل معرّف رسالة — بلا OFFSET مكلف
  historyBefore: db.prepare(
    `SELECT id, conversation_id AS conversationId, sender_id AS senderId,
            (SELECT username FROM users WHERE id = m.sender_id) AS senderName,
            type, ciphertext, iv, ephemeral_ttl, time, key_version, attachment_id AS attachmentId,
            deleted, edited_at
     FROM messages m
     WHERE conversation_id = ?
       AND id < ?
       AND (m.ephemeral_ttl = 0 OR (m.time + m.ephemeral_ttl * 1000) > ?)
     ORDER BY time DESC, id DESC LIMIT ?`
  ),
  lastMsgId: db.prepare(`SELECT MAX(id) AS m FROM messages WHERE conversation_id = ?`),
  countMsgs: db.prepare(`SELECT COUNT(*) AS c FROM messages`),
  countUsers: db.prepare(`SELECT COUNT(*) AS c FROM users`),
  countConvs: db.prepare(`SELECT COUNT(*) AS c FROM conversations`),
  countMsgs24h: db.prepare(`SELECT COUNT(*) AS c FROM messages WHERE time > ?`),
  findUserByUsername: db.prepare(`SELECT * FROM users WHERE username = ?`),
  findUserById: db.prepare(`SELECT id, username, email, locale, public_key, created_at, token_version, totp_enabled FROM users WHERE id = ?`),
  // بيانات 2FA فقط — لا تُعرض في أي واجهة عميلة
  findTotpById: db.prepare(`SELECT id, username, password_hash, totp_secret, totp_enabled FROM users WHERE id = ?`),
  insertUser: db.prepare(
    `INSERT INTO users (username, password_hash, public_key, locale, created_at) VALUES (?, ?, ?, ?, ?)`
  ),
  updatePublicKey: db.prepare(`UPDATE users SET public_key = ? WHERE id = ?`),
  updatePassword: db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`),
  convById: db.prepare(`SELECT * FROM conversations WHERE id = ?`),
  insertConv: db.prepare(
    `INSERT INTO conversations (type, name, owner_id, created_at) VALUES (?, ?, ?, ?)`
  ),
  addMember: db.prepare(
    `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)`
  ),
  removeMember: db.prepare(`DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?`),
  isMember: db.prepare(`SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?`),
  memberRole: db.prepare(`SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?`),
  // قائمة المحادثات مع عدّاد غير المقروء + آخر نشاط + بيانات الطرف في DM
  convList: db.prepare(`
    SELECT c.id, c.type, c.name, c.owner_id AS ownerId, c.created_at AS createdAt, c.current_key_version AS keyVersion,
           (SELECT COUNT(*) FROM conversation_members WHERE conversation_id = c.id) AS members,
           (SELECT MAX(time) FROM messages WHERE conversation_id = c.id) AS lastTime,
           (SELECT COUNT(*) FROM messages m
             WHERE m.conversation_id = c.id AND m.id > cm.last_read_id AND m.sender_id != cm.user_id) AS unread,
           (SELECT u2.id FROM conversation_members cm2 JOIN users u2 ON u2.id = cm2.user_id
             WHERE cm2.conversation_id = c.id AND cm2.user_id != ? LIMIT 1) AS peerId,
           (SELECT u2.username FROM conversation_members cm2 JOIN users u2 ON u2.id = cm2.user_id
             WHERE cm2.conversation_id = c.id AND cm2.user_id != ? LIMIT 1) AS peerUsername,
           (SELECT u2.public_key FROM conversation_members cm2 JOIN users u2 ON u2.id = cm2.user_id
             WHERE cm2.conversation_id = c.id AND cm2.user_id != ? LIMIT 1) AS peerPublicKey
    FROM conversations c
    JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
    ORDER BY COALESCE(lastTime, c.created_at) DESC
  `),
  membersOf: db.prepare(`
    SELECT u.id, u.username, u.public_key, cm.role, cm.joined_at
    FROM conversation_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id = ? ORDER BY cm.joined_at ASC
  `),
  upsertGroupKey: db.prepare(`
    INSERT INTO group_keys (conversation_id, user_id, wrapped_by, wrapped_key, iv, key_version, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(conversation_id, user_id) DO UPDATE SET
      wrapped_by = excluded.wrapped_by,
      wrapped_key = excluded.wrapped_key,
      iv = excluded.iv,
      key_version = excluded.key_version,
      updated_at = excluded.updated_at
  `),
  getGroupKey: db.prepare(`
    SELECT gk.wrapped_key, gk.iv, gk.wrapped_by, gk.key_version, u.public_key AS owner_public_key
    FROM group_keys gk JOIN users u ON u.id = gk.wrapped_by
    WHERE gk.conversation_id = ? AND gk.user_id = ?
  `),
  setKeyVersion: db.prepare(`UPDATE conversations SET current_key_version = ? WHERE id = ?`),
  insertAttachment: db.prepare(
    `INSERT INTO attachments (id, conversation_id, uploader_id, size_bytes, created_at) VALUES (?, ?, ?, ?, ?)`
  ),
  getAttachment: db.prepare(`SELECT conversation_id, size_bytes FROM attachments WHERE id = ?`),
  getMessage: db.prepare(`SELECT * FROM messages WHERE id = ?`),
  deleteMessage: db.prepare(`DELETE FROM messages WHERE id = ?`),
  updateMessage: db.prepare(`UPDATE messages SET ciphertext = ?, iv = ?, edited_at = ? WHERE id = ?`),
  deleteGroupKeyForUser: db.prepare(`DELETE FROM group_keys WHERE conversation_id = ? AND user_id = ?`),
  insertStory: db.prepare(
    `INSERT INTO stories (user_id, ciphertext, iv, type, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`
  ),
  insertStoryKey: db.prepare(
    `INSERT OR IGNORE INTO story_keys (story_id, user_id, wrapped_key, iv) VALUES (?, ?, ?, ?)`
  ),
  // H-04 الجذري: القصة تُعاد لمن يملك مفتاحها المغلَّف فقط (المؤلف + دائرة المشتركين)
  // — ولا مفتاح لغير صاحبه في أي ناتج
  listStories: db.prepare(`
    SELECT s.id, s.user_id AS userId, u.username, u.public_key AS authorPublicKey,
           s.ciphertext, s.iv, s.type,
           sk.wrapped_key AS wrappedKey, sk.iv AS keyIv,
           s.created_at AS createdAt, s.expires_at AS expiresAt
    FROM stories s
    JOIN users u ON u.id = s.user_id
    JOIN story_keys sk ON sk.story_id = s.id AND sk.user_id = ?
    WHERE s.expires_at > ?
    ORDER BY s.created_at DESC
  `),
  storyViewers: db.prepare(`
    SELECT DISTINCT b.user_id AS uid FROM conversation_members a
    JOIN conversation_members b ON a.conversation_id = b.conversation_id
    WHERE a.user_id = ?
  `),
  upsertKeyBackup: db.prepare(`
    INSERT INTO key_backups (user_id, ciphertext, iv, salt, iterations, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      ciphertext = excluded.ciphertext,
      iv = excluded.iv,
      salt = excluded.salt,
      iterations = excluded.iterations,
      created_at = excluded.created_at
  `),
  getKeyBackup: db.prepare(`SELECT ciphertext, iv, salt, iterations, created_at FROM key_backups WHERE user_id = ?`),
  deleteKeyBackup: db.prepare(`DELETE FROM key_backups WHERE user_id = ?`),
  upsertDeviceToken: db.prepare(`
    INSERT INTO device_tokens (token, user_id, platform, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at
  `),
  deleteDeviceToken: db.prepare(`DELETE FROM device_tokens WHERE token = ?`),
  // حذف الاشتراك لمالكه فقط — يمنع حذف اشتراك دفع مستخدم آخر
  deleteDeviceTokenForUser: db.prepare(`DELETE FROM device_tokens WHERE token = ? AND user_id = ?`),
  userTokens: db.prepare(`SELECT token FROM device_tokens WHERE user_id = ?`),
  bumpTokenVersion: db.prepare(`UPDATE users SET token_version = token_version + 1 WHERE id = ?`),
  /* ---------------- الجلسات (P0-2) ---------------- */
  insertSession: db.prepare(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, user_agent, ip, device_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ),
  getSession: db.prepare(`SELECT * FROM sessions WHERE id = ?`),
  touchSession: db.prepare(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`),
  revokeSession: db.prepare(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`),
  listSessions: db.prepare(
    `SELECT s.id, s.created_at, s.last_seen_at, s.user_agent, s.ip, s.revoked_at,
            d.name AS device_name, d.platform AS device_platform
     FROM sessions s LEFT JOIN devices d ON d.id = s.device_id AND d.user_id = s.user_id
     WHERE s.user_id = ? AND s.revoked_at IS NULL ORDER BY s.created_at DESC LIMIT 50`
  ),
  deleteSessionsForUser: db.prepare(`DELETE FROM sessions WHERE user_id = ?`),
  /* ---------------- 2FA / TOTP (P0-2) ---------------- */
  setTotpSecret: db.prepare(`UPDATE users SET totp_secret = ? WHERE id = ?`),
  enableTotp: db.prepare(`UPDATE users SET totp_enabled = 1 WHERE id = ?`),
  disableTotp: db.prepare(`UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?`),
  insertRecoveryCode: db.prepare(`INSERT OR IGNORE INTO totp_recovery (user_id, code_hash) VALUES (?, ?)`),
  getRecoveryCode: db.prepare(`SELECT * FROM totp_recovery WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`),
  useRecoveryCode: db.prepare(`UPDATE totp_recovery SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`),
  clearRecoveryCodes: db.prepare(`DELETE FROM totp_recovery WHERE user_id = ?`),
  /* ---------------- الأجهزة (WS-3.2) ---------------- */
  insertDevice: db.prepare(
    `INSERT OR IGNORE INTO devices (id, user_id, name, platform, device_public_key, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ),
  // لا تُبعث جهازًا مُبطلاً — الشرط revoked_at IS NULL يمنع الإحياء الصامت
  // COALESCE: جهاز بلا مفتاح عام (إصدار أقدم) لا يفقد ما لديه إلا عند وصول مفتاح صالح
  touchDevice: db.prepare(
    `UPDATE devices SET name = ?, platform = ?, device_public_key = COALESCE(?, device_public_key), last_seen_at = ?
     WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
  ),
  getDeviceForUser: db.prepare(`SELECT * FROM devices WHERE id = ? AND user_id = ?`),
  listDevices: db.prepare(
    `SELECT id, name, platform, device_public_key, created_at, last_seen_at FROM devices
     WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 50`
  ),
  countActiveDevices: db.prepare(`SELECT COUNT(*) AS c FROM devices WHERE user_id = ? AND revoked_at IS NULL`),
  oldestActiveDeviceId: db.prepare(
    `SELECT id FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at ASC LIMIT 1`
  ),
  revokeDevice: db.prepare(
    `UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
  ),
  deleteSessionsForDevice: db.prepare(`DELETE FROM sessions WHERE user_id = ? AND device_id = ?`),
  /* ---------------- نقل المفاتيح بين الأجهزة (WS-3.2b) ---------------- */
  upsertDeviceKeyWrap: db.prepare(
    `INSERT INTO device_key_wraps (device_id, user_id, payload, from_device_id, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(device_id, user_id) DO UPDATE SET
       payload = excluded.payload, from_device_id = excluded.from_device_id, updated_at = excluded.updated_at`
  ),
  getDeviceKeyWrap: db.prepare(
    `SELECT payload, from_device_id, updated_at FROM device_key_wraps WHERE device_id = ? AND user_id = ?`
  ),
  deleteDeviceKeyWrap: db.prepare(`DELETE FROM device_key_wraps WHERE device_id = ? AND user_id = ?`),
  // دوران هوية الحساب يجعل كل التغليفات القديمة ميتة (تغلّف مفتاحًا ملغى) — تُحذف
  deleteDeviceKeyWrapsForUser: db.prepare(`DELETE FROM device_key_wraps WHERE user_id = ?`),
};

// ===== واجهات عامة =====
function saveMessage({ conversationId, userId, type, ciphertext, iv, ephemeralTtl, time, keyVersion, attachmentId }) {
  const info = stmts.insertMessage.run(
    conversationId, userId, type || "text", ciphertext, iv, ephemeralTtl || 0, time, keyVersion || 1, attachmentId || null
  );
  return {
    id: info.lastInsertRowid, conversationId, senderId: userId,
    type: type || "text", ciphertext, iv, time,
    ephemeral_ttl: ephemeralTtl || 0, key_version: keyVersion || 1,
    attachmentId: attachmentId || null,
  };
}

function getHistory(conversationId, limit = 100, beforeId = null) {
  // إصلاح H-03: الرسالة الزوالية المنتهية لا تُعاد أبدًا — حتى لو أعيد تشغيل الخادم
  // جلب حد + 1 لمعرفة وجود صفحة أقدم دون طلب إضافي
  const rows = beforeId == null
    ? stmts.history.all(conversationId, Date.now(), limit + 1)
    : stmts.historyBefore.all(conversationId, Number(beforeId), Date.now(), limit + 1);
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse(), hasMore };
}

function stats() {
  return {
    totalUsers: stmts.countUsers.get().c,
    totalConversations: stmts.countConvs.get().c,
    totalMessages: stmts.countMsgs.get().c,
    messagesLast24h: stmts.countMsgs24h.get(Date.now() - 86400000).c,
  };
}

module.exports = {
  db, dbPath, stmts,
  saveMessage, getHistory, stats,
};
