"use strict";
/* محرك التنفيذ (ExecutionEngine) — الحارس الوحيد لأي أداة.
   لا أداة تُستدعى من خارج هذا المحرك. كل استدعاء يمر:
   بوابة سياسات → بوابة موافقة من العقد → تنفيذ → أدلة (probe) →
   تحقق مستقل → سجل تدقيق.
   (نفس عقود wakil core/engine.py؛ التحسين: الموافقات والسجلات دائمة في agents.db) */
const { newId, utcnow, ExecutionRecord, ToolResult, ApprovalRequest, ApprovalDecision } = require("./models");

const APPROVAL_TTL_MS = 5 * 60 * 1000; // تنتهي الموافقة تلقائيًا بعد 5 دقائق — نفس سياسة بطاقة العميل
const MAX_PENDING_APPROVALS = 20;     // حد الموافقات المعلقة لكل مستخدم — يمنع إغراق المخزن
const MAX_FINAL_RESULTS = 500;        // حد سجلات التنفيذ في الذاكرة — يمنع تسرب ذاكرة عبر الوقت

class ExecutionEngine {
  constructor({ registry, guard, verifier, ledger, store, users }) {
    this.registry = registry;
    this.guard = guard;
    this.verifier = verifier;
    this.ledger = ledger;
    this.store = store;
    this.users = users;              // دالة: userId → UserIdentity
    this.finalResults = new Map();   // job_id → ExecutionRecord (سجل الجلسة الحية)
  }

  _remember(rec) {
    this.finalResults.set(rec.job_id, rec);
    while (this.finalResults.size > MAX_FINAL_RESULTS) {
      const oldest = this.finalResults.keys().next().value;
      this.finalResults.delete(oldest);
    }
  }

  /* -------------------------- الموافقات -------------------------- */
  registerApproval(action, userId) {
    // حد الموافقات المعلقة لكل مستخدم — إغراق طلبات الموافقة هجوم حجب خدمة
    if (this.store.countPendingApprovals(String(userId)) >= MAX_PENDING_APPROVALS) return null;
    const appr = ApprovalRequest({
      approval_id: newId("appr"),
      action, user_id: String(userId),
      expires_at: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    });
    this.store.insertApproval(appr);
    this.ledger.append("approval.requested", String(userId), {
      approval_id: appr.approval_id, tool: action.tool, summary: action.summary,
    });
    return appr;
  }

  getApproval(approvalId) {
    return this.store.getApproval(approvalId);
  }

  listApprovals(userId, { includeDone = false } = {}) {
    return this.store.listApprovals(String(userId), includeDone);
  }

  // قرار الموافقة — حتمي: قرار صحيح + من صاحب الطلب نفسه فقط + داخل المهلة
  decideApproval({ approval_id, decision, decided_by, note = "" }) {
    const appr = this.store.getApproval(approval_id);
    if (!appr) return { ok: false, reason: "طلب موافقة غير معروف" };
    if (decision !== "approved" && decision !== "rejected") {
      return { ok: false, reason: "قرار غير صالح" };
    }
    if (appr.user_id !== String(decided_by)) {
      // لا أحد يعتمد طلب غيره — الاعتماد مرتبط بصاحب الطلب حصرًا
      return { ok: false, reason: "الاعتماد متاح لصاحب الطلب فقط" };
    }
    if (appr.status !== "pending") return { ok: false, reason: "الطلب مُقرر سابقًا (" + appr.status + ")" };
    if (appr.expires_at && new Date(appr.expires_at).getTime() < Date.now()) {
      this.store.updateApprovalStatus(approval_id, "expired");
      this.ledger.append("approval.expired", String(decided_by), { approval_id });
      return { ok: false, reason: "انتهت مهلة الموافقة (5 دقائق)" };
    }
    this.store.updateApprovalStatus(approval_id, decision, String(decided_by));
    this.ledger.append("approval." + decision, String(decided_by), { approval_id, tool: appr.tool });
    return { ok: true, approval: this.store.getApproval(approval_id) };
  }

  executeApproved(approvalId, actorId) {
    const appr = this.store.getApproval(approvalId);
    if (!appr) {
      const action = { tool: "?", args: {}, summary: "غير معروف" };
      return this._reject(action, String(actorId), "طلب موافقة غير معروف", approvalId);
    }
    if (appr.status !== "approved") {
      this.store.updateApprovalStatus(approvalId, appr.status === "pending" ? "rejected" : appr.status);
      return this._reject(appr.action, String(actorId),
        "الإجراء مرفوض أو لم يُعتمد صراحةً — لا تنفيذ", approvalId);
    }
    if (appr.user_id !== String(actorId)) {
      return this._reject(appr.action, String(actorId), "التنفيذ متاح لصاحب الطلب فقط", approvalId);
    }
    const rec = this.execute(appr.action, String(actorId), approvalId);
    if (rec.status === "verified" || rec.status === "failed") {
      this.store.updateApprovalStatus(approvalId, "executed");
    }
    return rec;
  }

  /* -------------------------- التنفيذ -------------------------- */
  _reject(action, userId, error, approvalId = null) {
    const job_id = newId("job");
    const rec = ExecutionRecord({
      job_id, user_id: userId, action, status: "rejected",
      tool_result: ToolResult({ success: false, error }), approval_id: approvalId,
    });
    this._remember(rec);
    this.ledger.append("execution.done", userId, {
      job_id, tool: action.tool, status: "rejected", reason: error,
    });
    return rec;
  }

  execute(action, actorId, approvalId = null) {
    const job_id = newId("job");
    this.ledger.append("execution.started", String(actorId), { job_id, tool: action.tool });

    const tool = this.registry.get(action.tool);
    if (!tool) return this._reject(action, actorId, "أداة غير معروفة: " + action.tool, approvalId);

    const user = this.users(String(actorId));
    const decision = this.guard.decide(action.tool, user, action.args);
    if (!decision.allowed) {
      return this._reject(action, actorId, decision.reasons.join("؛ "), approvalId);
    }

    // بوابة الموافقة الحتمية: قراءة من عقد الأداة لا من اقتراح الوكيل —
    // أي أداة requires_approval=true لا تنفَّذ هنا إلا عبر execute_approved.
    if (decision.requires_approval && approvalId == null) {
      return this._reject(action, actorId,
        "هذا الإجراء يتطلب موافقة مرتبطة قبل التنفيذ (بوابة العقد الحتمية)", approvalId);
    }

    let result;
    try {
      // إرفاق معرف الموافقة بالإجراء — الأدوات المركّبة (مثل الجدولة) تحفظه
      // ليعود التنفيذ عند الاستحقاق عبر المحرك نفسه ببواباته
      action.approval_id = approvalId;
      result = tool.execute(action.args, String(actorId), action);
    } catch (exc) {
      // عزل أعطال الأدوات عن المنظومة مقصود — فشل الأداة لا يُسقط الخادم
      return this._reject(action, actorId, "استثناء في الأداة: " + (exc && exc.message), approvalId);
    }

    let evidence = [];
    try {
      evidence = tool.probe(action, String(actorId), result) || [];
    } catch { /* فشل جمع الأدلة لا يجب أن يُسقط التنفيذ — المدقق يرى النتيجة بلا أدلة */ }
    result.evidence = [...(result.evidence || []), ...evidence];

    const verdict = this.verifier.verify(action, result, result.evidence, tool.contract);

    let status;
    if (!result.success) status = "failed";
    else if (verdict.valid) status = "verified";
    else status = "failed";

    const rec = ExecutionRecord({
      job_id, user_id: String(actorId), action, status,
      tool_result: result, verified: verdict, approval_id: approvalId,
    });
    this._remember(rec);
    this.ledger.append("execution.done", String(actorId), { job_id, tool: action.tool, status });
    this.ledger.append("verification.done", "verifier", {
      job_id, valid: verdict.valid, checks: verdict.checks.length, reasons: verdict.reasons.length,
    });
    return rec;
  }

  getRecord(jobId) {
    return this.finalResults.get(jobId) || null;
  }
}

module.exports = { ExecutionEngine, APPROVAL_TTL_MS };
