"use strict";
/* وكيل المهام — إنشاء المهام وتحديث حالتها وعرضها.
   (نقل wakil agents/task.py مع تكيف يجيب: بلا KNOWN_USERS —
   المسؤول نص حر يبقى على مهمة المالك فقط، والمعرّف task_<hex>) */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

const TASK_ID_RE = /task_[0-9a-f]{6,16}/i;

class TaskAgent extends Agent {
  constructor() {
    super();
    this.name = "task";
    this.description = "إنشاء المهام وتحديث حالتها وعرضها — موافقة إلزامية على أي كتابة";
  }

  run(package_, user, rt) {
    void user;
    const m = package_.request.message.trim();

    // عرض: «مهامي» / «اعرض المهام» — قبل التحديث حتى لا يبتلع «مهامي» فرع الحالة
    if (/(مهامي|اعرض المهام|قائمة المهام|المهام المفتوحة|my tasks|المهام)/i.test(m)
        && !/أنشئ مهمة|أنجز|أكمل المهمة|أغلق المهمة|أعد فتح|صدّر|تصدير|export/.test(m)) {
      const onlyOpen = /المفتوحة/.test(m);
      return AgentOutput(this.name, "أعرض مهامك من المخزن الدائم…", [
        ProposedAction({ tool: "task.list", args: onlyOpen ? { status: "open" } : {}, summary: "عرض المهام" + (onlyOpen ? " المفتوحة" : "") }),
      ]);
    }

    // تحديث حالة مهمة
    if (/(أنجز|أكمل المهمة|أغلق المهمة|أعد فتح|ألغِ المهمة|ألغ المهمة)/i.test(m)) {
      const status = /أعد فتح/.test(m) ? "open" : /ألغِ|ألغ/.test(m) ? "cancelled" : "done";
      // استخراج المعرّف، وإلا مطابقة عنوانية على المهام المفتوحة —
      // اقتراح تحديث بمعرّف فارغ كان سيفشل حتميًا عند التنفيذ (عيب wakil المصحح)
      const mId = m.match(TASK_ID_RE);
      let taskId = mId ? mId[0] : "";
      if (!taskId) {
        for (const t of rt.store.listTasks(String(user.id), "open", 200)) {
          if (t.title && m.includes(t.title)) { taskId = t.id; break; }
        }
      }
      if (!taskId) {
        return AgentOutput(
          this.name,
          "اذكر معرف المهمة (task_…) أو عنوانها الحرفي لتحديث حالتها، مثل: «أنجز task_ab12cd34ef56» أو «أنجز المهمة: مراجعة التصميم».",
        );
      }
      return AgentOutput(this.name, "سأحدّث حالة المهمة " + taskId + " إلى «" + status + "» — بانتظار موافقتك.", [
        ProposedAction({
          tool: "task.update",
          args: { task_id: taskId, status },
          summary: "تحديث حالة المهمة " + taskId + " إلى: " + status,
          requires_approval: true,
          approval_reason: "تعديل حالة مهمة يتطلب موافقة مرتبطة بالمهمة",
        }),
      ]);
    }

    // إنشاء مهمة: «أنشئ مهمة: العنوان — المسؤول: سارة — الموعد: الخميس»
    const mTitle = m.match(/مهمة\s*[:：]\s*([\s\S]+?)(?:—|–|-|$)/);
    const title = (mTitle ? mTitle[1].trim() : m.replace(/^(?:أنشئ|سجل|أضف)?\s*(?:مهمة(?: جديدة)?)/, "").replace(/[—–-]\s*$/, "").trim(" :")) || "مهمة جديدة";

    let assignee = "";
    const mA = m.match(/المسؤول(?:ة)?\s*[:：]?\s*([^\s—–-]+)/);
    if (mA) assignee = mA[1].replace(/[،,]+$/, "");
    const mDue = m.match(/(?:الموعد|قبل)\s*[:：]?\s*(.+)$/);
    const due = mDue ? mDue[1].replace(/[—–-]+$/, "").trim() : "";

    return AgentOutput(
      this.name,
      "سأنشئ مهمة: «" + title + "»"
        + (assignee ? " وأُسندها إلى " + assignee : "")
        + (due ? " (الموعد: " + due + ")" : "")
        + " — بانتظار موافقتك.",
      [
        ProposedAction({
          tool: "task.create",
          args: { title, description: "مقترحة عبر وكيل المهام", assignee, due_date: due },
          summary: "إنشاء مهمة: " + title + (assignee ? " — المسؤول: " + assignee : ""),
          requires_approval: true,
          approval_reason: "إنشاء مهمة وإسنادها يتطلب موافقة مرتبطة بالتفاصيل",
        }),
      ],
    );
  }
}

module.exports = { TaskAgent };
