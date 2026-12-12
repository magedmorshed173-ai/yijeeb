"use strict";
/* مخزن الوكلاء (AgentStore) — مصدر الحقيقة الدائم لكل كيانات الإطار.
   node:sqlite (مثل باقي يجيب) — كل الاستعلامات محضرة بلا سلاسل مركبة،
   وفلتر المالك في SQL نفسه (ذواكر/تذكيرات/إشعارات معزولة بكل مستخدم).
   (المقابل الدائم لـ wakil execution/store.py) */
const path = require("path");
const fs = require("fs");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY, value TEXT
);
CREATE TABLE IF NOT EXISTS kb (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, key TEXT NOT NULL,
  value TEXT NOT NULL, source TEXT DEFAULT 'user', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_owner ON kb(owner_id);
CREATE INDEX IF NOT EXISTS idx_kb_key ON kb(owner_id, key);
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, scope TEXT DEFAULT 'personal',
  kind TEXT DEFAULT 'personal', content TEXT NOT NULL, source TEXT DEFAULT 'user',
  permanent INTEGER DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mem_owner ON memories(owner_id);
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, text TEXT NOT NULL,
  remind_at INTEGER NOT NULL, status TEXT DEFAULT 'active',
  created_at TEXT NOT NULL, fired_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_rem_user ON reminders(user_id, status);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, to_user_id TEXT NOT NULL, text TEXT NOT NULL,
  due_at TEXT DEFAULT '', sender_id TEXT DEFAULT '', status TEXT DEFAULT 'unread',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(to_user_id, status);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, tool TEXT NOT NULL,
  args_json TEXT NOT NULL, summary TEXT DEFAULT '', status TEXT DEFAULT 'pending',
  created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT,
  executed_at TEXT, expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_appr_user ON approvals(user_id, status);
CREATE TABLE IF NOT EXISTS ledger_events (
  seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, actor TEXT NOT NULL, ts TEXT NOT NULL,
  payload_json TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger_anchors (
  seq INTEGER PRIMARY KEY, chain_hash TEXT NOT NULL, signature TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS archives (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL, ref_id TEXT NOT NULL,
  name TEXT NOT NULL, content TEXT DEFAULT '', size_bytes INTEGER DEFAULT 0,
  reason TEXT DEFAULT '', archived_by TEXT DEFAULT '', archived_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS docs (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL, path TEXT NOT NULL,
  bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL,
  count INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
  text TEXT NOT NULL, status TEXT DEFAULT 'pending', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL,
  description TEXT DEFAULT '', assignee TEXT DEFAULT '', due_date TEXT DEFAULT '',
  status TEXT DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_task_owner ON tasks(owner_id, status);
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, text TEXT DEFAULT '',
  run_at INTEGER NOT NULL, action_json TEXT NOT NULL,
  approval_id TEXT DEFAULT '', status TEXT DEFAULT 'pending',
  created_at TEXT NOT NULL, executed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_owner ON schedules(owner_id, status);
`;

class AgentStore {
  constructor(dataDir) {
    const dir = path.join(dataDir, "agents");
    fs.mkdirSync(dir, { recursive: true });
    this.exportDir = path.join(dir, "exports");
    this.docsDir = path.join(dir, "docs");
    fs.mkdirSync(this.exportDir, { recursive: true });
    fs.mkdirSync(this.docsDir, { recursive: true });

    this.db = new DatabaseSync(path.join(dataDir, "agents.db"));
    // صلاحية ملف القاعدة: ذاكرات المستخدمين وسجل التدقيق لا تُقرأ لكل مستخدمي النظام
    try { fs.chmodSync(path.join(dataDir, "agents.db"), 0o600); } catch { /* بعض الأنظمة */ }
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec(SCHEMA);
    for (const suffix of ["-wal", "-shm"]) {
      try { fs.chmodSync(path.join(dataDir, "agents.db" + suffix), 0o600); } catch { /* قد لا يكون موجودًا */ }
    }
  }

  close() { try { this.db.close(); } catch { /* أُغلق سابقًا */ } }

  /* ---------------- meta ---------------- */
  setMeta(key, value) {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
  }
  getMeta(key) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row ? row.value : null;
  }

  /* ---------------- سجل التدقيق ---------------- */
  nextLedgerSeq() {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM ledger_events").get();
    return row.n;
  }
  ledgerHead() {
    return this.db.prepare("SELECT seq, hash FROM ledger_events ORDER BY seq DESC LIMIT 1").get() || null;
  }
  ledgerCount() {
    return this.db.prepare("SELECT COUNT(*) AS c FROM ledger_events").get().c;
  }
  insertLedgerEvent(seq, kind, actor, ts, payload, prevHash, hash) {
    this.db.prepare(
      "INSERT INTO ledger_events (seq, kind, actor, ts, payload_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(seq, kind, actor, ts, JSON.stringify(payload), prevHash, hash);
  }
  insertLedgerAnchor(seq, chainHash, signature) {
    this.db.prepare("INSERT OR REPLACE INTO ledger_anchors (seq, chain_hash, signature) VALUES (?, ?, ?)").run(seq, chainHash, signature);
  }
  allLedgerEvents() {
    return this.db.prepare("SELECT seq, kind, actor, ts, payload_json, prev_hash, hash FROM ledger_events ORDER BY seq ASC").all()
      .map((r) => ({ seq: r.seq, kind: r.kind, actor: r.actor, ts: r.ts, payload: JSON.parse(r.payload_json), prev_hash: r.prev_hash, hash: r.hash }));
  }
  allLedgerAnchors() {
    return this.db.prepare("SELECT seq, chain_hash, signature FROM ledger_anchors ORDER BY seq ASC").all();
  }
  ledgerTail(limit = 12) {
    return this.db.prepare("SELECT seq, kind, actor, ts, payload_json, hash FROM ledger_events ORDER BY seq DESC LIMIT ?").all(limit)
      .map((r) => ({ seq: r.seq, kind: r.kind, actor: r.actor, ts: r.ts, payload: JSON.parse(r.payload_json), hash: r.hash }));
  }
  // ذيل السجل خاص بمستخدم بعينه — منع تسريب نشاط المستخدمين الآخرين عبر أداة التدقيق
  ledgerTailByActor(actor, limit = 12) {
    return this.db.prepare("SELECT seq, kind, actor, ts, payload_json, hash FROM ledger_events WHERE actor = ? ORDER BY seq DESC LIMIT ?").all(String(actor), limit)
      .map((r) => ({ seq: r.seq, kind: r.kind, actor: r.actor, ts: r.ts, payload: JSON.parse(r.payload_json), hash: r.hash }));
  }

  /* ---------------- قاعدة المعرفة ---------------- */
  insertKb(e) {
    this.db.prepare(
      "INSERT INTO kb (id, owner_id, key, value, source, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(e.id, e.owner_id, e.key, e.value, e.source || "user", e.created_at);
  }
  listKb(ownerId, key = null, limit = 100) {
    if (key != null) {
      return this.db.prepare("SELECT * FROM kb WHERE owner_id = ? AND key = ? ORDER BY created_at DESC LIMIT ?").all(ownerId, key, limit);
    }
    return this.db.prepare("SELECT * FROM kb WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?").all(ownerId, limit);
  }
  getKb(id, ownerId) {
    return this.db.prepare("SELECT * FROM kb WHERE id = ? AND owner_id = ?").get(id, ownerId) || null;
  }
  deleteKb(id, ownerId) {
    return this.db.prepare("DELETE FROM kb WHERE id = ? AND owner_id = ?").run(id, ownerId).changes > 0;
  }

  /* ---------------- الذاكرة ---------------- */
  insertMemory(e) {
    this.db.prepare(
      "INSERT INTO memories (id, owner_id, scope, kind, content, source, permanent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(e.id, e.owner_id, e.scope, e.kind, e.content, e.source, e.permanent ? 1 : 0, e.created_at);
  }
  listMemories(ownerId, kinds = null, limit = 100) {
    if (kinds && kinds.length) {
      const ph = kinds.map(() => "?").join(",");
      return this.db.prepare("SELECT * FROM memories WHERE owner_id = ? AND kind IN (" + ph + ") ORDER BY created_at DESC LIMIT ?").all(ownerId, ...kinds, limit);
    }
    return this.db.prepare("SELECT * FROM memories WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?").all(ownerId, limit);
  }
  getMemory(id) {
    return this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id) || null;
  }
  deleteMemory(id, ownerId) {
    return this.db.prepare("DELETE FROM memories WHERE id = ? AND owner_id = ?").run(id, ownerId).changes > 0;
  }

  /* ---------------- التذكيرات ---------------- */
  insertReminder(e) {
    this.db.prepare(
      "INSERT INTO reminders (id, user_id, text, remind_at, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)"
    ).run(e.id, e.user_id, e.text, e.remind_at, e.created_at);
  }
  listReminders(userId, activeOnly = true, limit = 100) {
    if (activeOnly) return this.db.prepare("SELECT * FROM reminders WHERE user_id = ? AND status = 'active' ORDER BY remind_at ASC LIMIT ?").all(userId, limit);
    return this.db.prepare("SELECT * FROM reminders WHERE user_id = ? ORDER BY remind_at ASC LIMIT ?").all(userId, limit);
  }
  getReminder(id, userId) {
    return this.db.prepare("SELECT * FROM reminders WHERE id = ? AND user_id = ?").get(id, userId) || null;
  }
  dismissReminder(id, userId) {
    return this.db.prepare("UPDATE reminders SET status = 'dismissed' WHERE id = ? AND user_id = ? AND status = 'active'").run(id, userId).changes > 0;
  }
  dueReminders(nowMs) {
    return this.db.prepare("SELECT * FROM reminders WHERE status = 'active' AND remind_at <= ?").all(nowMs);
  }
  markReminderFired(id) {
    this.db.prepare("UPDATE reminders SET status = 'fired', fired_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }

  /* ---------------- الإشعارات ---------------- */
  insertNotification(e) {
    this.db.prepare(
      "INSERT INTO notifications (id, to_user_id, text, due_at, sender_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'unread', ?)"
    ).run(e.id, e.to_user_id, e.text, e.due_at || "", e.sender_id || "", e.created_at);
  }
  listNotifications(userId, unreadOnly = false, limit = 50) {
    if (unreadOnly) return this.db.prepare("SELECT * FROM notifications WHERE to_user_id = ? AND status = 'unread' ORDER BY created_at DESC LIMIT ?").all(userId, limit);
    return this.db.prepare("SELECT * FROM notifications WHERE to_user_id = ? ORDER BY created_at DESC LIMIT ?").all(userId, limit);
  }
  markNotificationRead(id, userId) {
    return this.db.prepare("UPDATE notifications SET status = 'read' WHERE id = ? AND to_user_id = ?").run(id, userId).changes > 0;
  }
  getNotification(id) {
    return this.db.prepare("SELECT * FROM notifications WHERE id = ?").get(String(id)) || null;
  }

  /* ---------------- الموافقات ---------------- */
  insertApproval(a) {
    this.db.prepare(
      "INSERT INTO approvals (id, user_id, tool, args_json, summary, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)"
    ).run(a.approval_id, a.user_id, a.action.tool, JSON.stringify(a.action.args || {}), a.action.summary || "", a.created_at, a.expires_at);
  }
  getApproval(id) {
    const r = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    if (!r) return null;
    return {
      approval_id: r.id, user_id: r.user_id, tool: r.tool,
      action: { tool: r.tool, args: JSON.parse(r.args_json), summary: r.summary },
      summary: r.summary, status: r.status, created_at: r.created_at,
      decided_at: r.decided_at, decided_by: r.decided_by, expires_at: r.expires_at,
    };
  }
  listApprovals(userId, includeDone = false) {
    const sql = includeDone
      ? "SELECT id FROM approvals WHERE user_id = ? ORDER BY created_at DESC LIMIT 50"
      : "SELECT id FROM approvals WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 50";
    return this.db.prepare(sql).all(userId).map((r) => this.getApproval(r.id));
  }
  updateApprovalStatus(id, status, decidedBy = null) {
    if (decidedBy) {
      this.db.prepare("UPDATE approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ?").run(status, new Date().toISOString(), decidedBy, id);
    } else if (status === "executed") {
      this.db.prepare("UPDATE approvals SET status = ?, executed_at = ? WHERE id = ?").run(status, new Date().toISOString(), id);
    } else {
      this.db.prepare("UPDATE approvals SET status = ? WHERE id = ?").run(status, id);
    }
  }
  countPendingApprovals(userId) {
    return this.db.prepare("SELECT COUNT(*) AS c FROM approvals WHERE user_id = ? AND status = 'pending'").get(String(userId)).c;
  }
  // تنظيف دوري: الموافقات المنتهية/المنفذة/المرفوضة تُحذف بعد 24 ساعة
  cleanupApprovals(beforeIso) {
    return this.db.prepare("DELETE FROM approvals WHERE status != 'pending' AND created_at < ?").run(beforeIso).changes;
  }
  expireStaleApprovals() {
    const nowIso = new Date().toISOString();
    return this.db.prepare("UPDATE approvals SET status = 'expired' WHERE status = 'pending' AND expires_at != '' AND expires_at < ?").run(nowIso).changes;
  }

  /* ---------------- الأرشيف ---------------- */
  insertArchive(e) {
    this.db.prepare(
      "INSERT INTO archives (id, owner_id, kind, ref_id, name, content, size_bytes, reason, archived_by, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(e.id, e.owner_id, e.kind, e.ref_id, e.name, e.content || "", e.size_bytes || 0, e.reason || "", e.archived_by || "", e.archived_at);
  }
  listArchives(ownerId, limit = 100) {
    return this.db.prepare("SELECT * FROM archives WHERE owner_id = ? ORDER BY archived_at DESC LIMIT ?").all(ownerId, limit);
  }
  getArchive(id, ownerId) {
    return this.db.prepare("SELECT * FROM archives WHERE id = ? AND owner_id = ?").get(id, ownerId) || null;
  }
  deleteArchive(id, ownerId) {
    return this.db.prepare("DELETE FROM archives WHERE id = ? AND owner_id = ?").run(id, ownerId).changes > 0;
  }

  /* ---------------- المستندات / التصدير / المسودات ---------------- */
  insertDoc(e) {
    this.db.prepare("INSERT INTO docs (id, owner_id, title, path, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(e.id, e.owner_id, e.title, e.path, e.bytes, e.sha256, e.created_at);
  }
  getDoc(id, ownerId) {
    return this.db.prepare("SELECT * FROM docs WHERE id = ? AND owner_id = ?").get(id, ownerId) || null;
  }
  listDocs(ownerId, limit = 50) {
    return this.db.prepare("SELECT id, title, bytes, sha256, created_at FROM docs WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?").all(ownerId, limit);
  }
  insertExport(e) {
    this.db.prepare("INSERT INTO exports (id, owner_id, kind, path, count, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(e.id, e.owner_id, e.kind, e.path, e.count, e.sha256, e.created_at);
  }
  getExport(id, ownerId) {
    return this.db.prepare("SELECT * FROM exports WHERE id = ? AND owner_id = ?").get(id, ownerId) || null;
  }
  insertDraft(e) {
    this.db.prepare("INSERT INTO drafts (id, owner_id, conversation_id, text, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
      .run(e.id, e.owner_id, e.conversation_id, e.text, e.created_at);
  }
  getDraft(id, ownerId) {
    return this.db.prepare("SELECT * FROM drafts WHERE id = ? AND owner_id = ?").get(id, ownerId) || null;
  }
  updateDraftStatus(id, ownerId, status) {
    return this.db.prepare("UPDATE drafts SET status = ? WHERE id = ? AND owner_id = ?").run(status, id, ownerId).changes > 0;
  }

  /* ---------------- المهام ---------------- */
  insertTask(e) {
    this.db.prepare(
      "INSERT INTO tasks (id, owner_id, title, description, assignee, due_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)"
    ).run(e.id, e.owner_id, e.title, e.description || "", e.assignee || "", e.due_date || "", e.created_at);
  }
  listTasks(ownerId, status = null, limit = 100) {
    if (status) {
      return this.db.prepare("SELECT * FROM tasks WHERE owner_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?").all(ownerId, status, limit);
    }
    return this.db.prepare("SELECT * FROM tasks WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?").all(ownerId, limit);
  }
  getTask(id, ownerId) {
    return this.db.prepare("SELECT * FROM tasks WHERE id = ? AND owner_id = ?").get(id, ownerId) || null;
  }
  updateTaskStatus(id, ownerId, status) {
    return this.db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND owner_id = ?").run(status, new Date().toISOString(), id, ownerId).changes > 0;
  }

  /* ---------------- الجدولة (وكيل الجدولة — P1-4) ---------------- */
  // كل جدولة تحمل الإجراء المقترح كاملًا + معرف الموافقة التي أقرّته عند الإنشاء —
  // التنفيذ عند الاستحقاق يمر بالمحرك نفسه (سياسة ← تنفيذ ← تحقق ← سجل)
  insertSchedule(e) {
    this.db.prepare(
      "INSERT INTO schedules (id, owner_id, text, run_at, action_json, approval_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)"
    ).run(e.id, e.owner_id, e.text || "", e.run_at, e.action_json, e.approval_id || "", e.created_at);
  }
  listSchedules(ownerId, pendingOnly = true, limit = 50) {
    const sql = pendingOnly
      ? "SELECT * FROM schedules WHERE owner_id = ? AND status = 'pending' ORDER BY run_at ASC LIMIT ?"
      : "SELECT * FROM schedules WHERE owner_id = ? ORDER BY run_at ASC LIMIT ?";
    return this.db.prepare(sql).all(String(ownerId), limit);
  }
  getSchedule(id, ownerId) {
    return this.db.prepare("SELECT * FROM schedules WHERE id = ? AND owner_id = ?").get(String(id), String(ownerId)) || null;
  }
  cancelSchedule(id, ownerId) {
    return this.db.prepare("UPDATE schedules SET status = 'cancelled' WHERE id = ? AND owner_id = ? AND status = 'pending'").run(id, String(ownerId)).changes > 0;
  }
  dueSchedules(nowMs) {
    return this.db.prepare("SELECT * FROM schedules WHERE status = 'pending' AND run_at <= ?").all(nowMs);
  }
  markScheduleExecuted(id, status = "executed") {
    this.db.prepare("UPDATE schedules SET status = ?, executed_at = ? WHERE id = ?").run(status, new Date().toISOString(), String(id));
  }
}

module.exports = { AgentStore };
