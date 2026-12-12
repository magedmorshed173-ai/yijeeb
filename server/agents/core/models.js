"use strict";
/* ============================================================
   النماذج الأساسية لإطار الوكلاء الخادمي — يجيب
   (نقل أمين للبنية المرجعية wakil v0.2.3 إلى بيئة Yijeeb: Node.js + node:sqlite)
   ------------------------------------------------------------
   صفر اعتماديات خارجية — node:crypto و node:sqlite فقط.
   كل الكيانات كائنات بسيطة (factories) قابلة للتسلسل عبر JSON
   لتصل العميل عبر Socket.IO دون تحويل إضافي.
   ============================================================ */
const crypto = require("crypto");

/* ----------------------------- أدوات عامة ----------------------------- */
function utcnow() { return new Date().toISOString(); }

function newId(prefix) {
  return prefix + "_" + crypto.randomBytes(8).toString("hex");
}

// تسلسل JSON ثابت الترتيب (مفاتيح مرتبة) ثم SHA-256 — لبصمات مستقلة قابلة لإعادة الحساب
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}

function fingerprint(obj) {
  return crypto.createHash("sha256").update(stableStringify(obj), "utf8").digest("hex");
}

function sha256Hex(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

/* ----------------------------- الصلاحيات ----------------------------- */
const Permission = Object.freeze({
  KB_READ: "kb.read",
  KB_WRITE: "kb.write",
  MEMORY_MANAGE: "memory.manage",
  TRANSLATE_RUN: "translate.run",
  REMINDER_MANAGE: "reminder.manage",
  NOTIFICATION_SEND: "notification.send",
  NOTIFICATION_READ: "notification.read",
  INTEGRATION_READ: "integration.read",
  ARCHIVE_MANAGE: "archive.manage",
  ARCHIVE_READ: "archive.read",
  REPORT_GENERATE: "report.generate",
  DOC_CREATE: "document.create",
  ANALYTICS_READ: "analytics.read",
  DATA_QUERY: "data.query",
  DASHBOARD_VIEW: "dashboard.view",
  EXPORT_DATA: "data.export",
  IMPORT_DATA: "data.import",
  COMM_DRAFT: "comm.draft",
  TASK_MANAGE: "task.manage",
  SCHEDULE_MANAGE: "schedule.manage",
  AUDIT_READ: "audit.read",
  POLICY_EXPLAIN: "policy.explain",
  VERIFY_EXEC: "verify.execute",
});

const ALL_PERMISSIONS = Object.freeze(new Set(Object.values(Permission)));

/* ----------------------------- الأنماط ----------------------------- */
const AssistantMode = Object.freeze({
  ASSIST: "assist",    // تقريري: ردّ فقط، لا تنفيذ
  PREPARE: "prepare",  // تحضيري: عرض الإجراءات دون تنفيذ
  EXECUTE: "execute",  // تنفيذي: تنفيذ فوري أو طلب موافقة أو رفض حتمي
});

/* ----------------------------- الكيانات ----------------------------- */
function AssistantRequest({ user_id, message, mode = AssistantMode.EXECUTE, conversation_id = null }) {
  return { user_id: String(user_id), message: String(message || ""), mode, conversation_id };
}

function UserIdentity({ id, name, permissions }) {
  const perms = permissions instanceof Set ? permissions : new Set(permissions || []);
  return {
    id: String(id), name: name || String(id), permissions: perms,
    has(perm) { return perm == null || perms.has(perm); },
  };
}

// إجراء مقترح من وكيل — يمر عبر بوابة السياسات قبل أي تنفيذ
function ProposedAction({ tool, args = {}, summary = "", requires_approval = false, approval_reason = "" }) {
  return { tool, args, summary, requires_approval, approval_reason };
}

function AgentOutput(agent, reply_text = "", proposed_actions = []) {
  return { agent, reply_text, proposed_actions };
}

function AssistantResponse({ reply, agent = "", proposed_actions = [], pending_approvals = [], executions = [] }) {
  return { reply, agent, proposed_actions, pending_approvals, executions };
}

/* ----------------------------- العقود والنتائج ----------------------------- */
// عقد الأداة: مصدر الحقيقة الوحيد للصلاحية والموافقة — الوكيل لا يستطيع تجاوزه
function ToolContract({ name, description, permission = null, requires_approval = false,
                        input_schema = {}, result_display = [] }) {
  return Object.freeze({ name, description, permission, requires_approval, input_schema, result_display });
}

// دليل مستقل ينتجه probe لكل أداة ليُحكم عليه من المدقق
// kind: snapshot | readback | receipt | document_identity
function EvidenceArtifact(kind, description, payload = {}) {
  return { kind, description, payload };
}

function ToolResult({ success, data = {}, error = null, evidence = [] }) {
  return { success: !!success, data, error, evidence };
}

function VerificationVerdict({ valid, checks = [], reasons = [], status = "pending" }) {
  return { valid, checks, reasons, status };
}

function ExecutionRecord({ job_id, user_id, action, status, tool_result = null, verified = null, approval_id = null, created_at = utcnow() }) {
  return { job_id, user_id, action, status, tool_result, verified, approval_id, created_at };
}

function ApprovalRequest({ approval_id, action, user_id, created_at = utcnow(), decision = null, expires_at = null }) {
  return { approval_id, action, user_id, created_at, decision, expires_at };
}

function ApprovalDecision({ approval_id, decision, decided_by, note = "" }) {
  return { approval_id, decision, decided_by, note };
}

/* ----------------------------- بيئة الوكيل ----------------------------- */
// ما يُمرَّر لكل وكيل عند التشغيل — واجهة موحّدة للطبقات التحتية
function AgentRuntime({ engine, guard, verifier, ledger, store, memory, router }) {
  return { engine, guard, verifier, ledger, store, memory, router };
}

module.exports = {
  utcnow, newId, stableStringify, fingerprint, sha256Hex,
  Permission, ALL_PERMISSIONS, AssistantMode,
  AssistantRequest, UserIdentity, ProposedAction, AgentOutput, AssistantResponse,
  ToolContract, EvidenceArtifact, ToolResult, VerificationVerdict,
  ExecutionRecord, ApprovalRequest, ApprovalDecision, AgentRuntime,
};
