"use strict";
/* وكيل الجدولة — P1-4: جدولة إجراء مستقبلي (مهمة/إشعار/ملاحظة) بموافقة مرتبطة.
   الإجراء يُخزَّن كاملًا مع معرف الموافقة، ويُنفَّذ عند استحقاقه عبر المحرك نفسه
   (سياسة ← تنفيذ ← تحقق مستقل ← سجل تدقيق) — لا اختصارات خارج البوابات. */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");
const { parseWhen } = require("../execution/tools");

class SchedulingAgent extends Agent {
  constructor() {
    super();
    this.name = "scheduling";
    this.description = "جدولة إجراءات مستقبلية بموافقة مرتبطة — تنفيذ آمن عند الاستحقاق عبر المحرك";
  }

  run(package_, user, rt) {
    void user;
    const m = package_.request.message;
    void rt;

    // عرض: «جدولاتي» / «الجدولة المجدولة»
    if (/(جدولاتي|الجدولة المجدولة|اعرض الجدول|my schedules)/i.test(m)) {
      return AgentOutput(this.name, "أعرض جدولاتك القادمة من المخزن الدائم…", [
        ProposedAction({ tool: "schedule.manage", args: { op: "list" }, summary: "عرض الجدولة القادمة" }),
      ]);
    }

    // إلغاء: «ألغِ الجدولة sched_…»
    const cancel = m.match(/(?:ألغِ|الغي|الغِ|ألغ|cancel)\s+(?:الجدولة\s*)?(sched_[0-9a-f]+)/i);
    if (cancel) {
      return AgentOutput(this.name, "سألغي هذه الجدولة.", [
        ProposedAction({
          tool: "schedule.manage", args: { op: "cancel", schedule_id: cancel[1] },
          summary: "إلغاء الجدولة " + cancel[1],
          requires_approval: true,
          approval_reason: "إلغاء إجراء مجدول يتطلب موافقة مرتبطة",
        }),
      ]);
    }

    const at = parseWhen(m);
    const stripTime = (s) => s
      .replace(/\s*(?:بعد|الساعة|غدا|غداً)[^،]*$/i, "")
      .replace(/[،,]\s*$/, "")
      .trim();

    // «جدول مهمة: العنوان بعد ساعة»
    const taskM = m.match(/(?:جدول|جدولة)\s*(?:مهمة|task)\s*[:：]\s*([\s\S]+)$/i);
    if (taskM) {
      if (!at) return AgentOutput(this.name, "حدد وقت التنفيذ: «جدول مهمة: العنوان بعد ساعة» أو «الساعة 9 مساءً».", []);
      const title = stripTime(taskM[1]).slice(0, 200);
      if (!title) return AgentOutput(this.name, "اكتب عنوان المهمة المجدولة.", []);
      return AgentOutput(this.name, "سأجدول إنشاء المهمة عند الاستحقاق — بموافقتك الآن، وينفَّذ عبر المحرك نفسه بتحقق مستقل.", [
        ProposedAction({
          tool: "schedule.manage",
          args: { op: "create", text: "مهمة: " + title.slice(0, 60), at_ms: at, action: { tool: "task.create", args: { title }, summary: "إنشاء مهمة مجدولة: " + title.slice(0, 60) } },
          summary: "جدولة إنشاء مهمة: " + title.slice(0, 60),
          requires_approval: true,
          approval_reason: "جدولة إجراء مستقبلي يتطلب موافقة مرتبطة بالإجراء والوقت",
        }),
      ]);
    }

    // «جدول إشعار: النص بعد 10 دقائق»
    const notifM = m.match(/(?:جدول|جدولة)\s*(?:إشعار|اشعار|notification)\s*[:：]?\s*([\s\S]+)$/i);
    if (notifM) {
      if (!at) return AgentOutput(this.name, "حدد وقت التنفيذ: «جدول إشعار: النص بعد 10 دقائق».", []);
      const text = stripTime(notifM[1]).slice(0, 500);
      if (!text) return AgentOutput(this.name, "اكتب نص الإشعار المجدول.", []);
      return AgentOutput(this.name, "سأجدول إشعارك عند الاستحقاق — بموافقتك الآن.", [
        ProposedAction({
          tool: "schedule.manage",
          args: { op: "create", text: "إشعار: " + text.slice(0, 60), at_ms: at, action: { tool: "notification.manage", args: { op: "send", text }, summary: "إشعار مجدول: " + text.slice(0, 60) } },
          summary: "جدولة إشعار: " + text.slice(0, 60),
          requires_approval: true,
          approval_reason: "جدولة إجراء مستقبلي يتطلب موافقة مرتبطة بالإجراء والوقت",
        }),
      ]);
    }

    // «جدول ملاحظة: المحتوى بعد ساعة»
    const kbM = m.match(/(?:جدول|جدولة)\s*(?:ملاحظة|note)\s*[:：]\s*([\s\S]+)$/i);
    if (kbM) {
      if (!at) return AgentOutput(this.name, "حدد وقت التنفيذ: «جدول ملاحظة: المحتوى بعد ساعة».", []);
      const content = stripTime(kbM[1]).slice(0, 2000);
      if (!content) return AgentOutput(this.name, "اكتب محتوى الملاحظة المجدولة.", []);
      const key = "جدولة " + new Date(at).toISOString().slice(0, 10);
      return AgentOutput(this.name, "سأجدول حفظ الملاحظة عند الاستحقاق — بموافقتك الآن.", [
        ProposedAction({
          tool: "schedule.manage",
          args: { op: "create", text: "ملاحظة: " + content.slice(0, 60), at_ms: at, action: { tool: "kb.write", args: { key, value: content }, summary: "ملاحظة مجدولة: " + content.slice(0, 60) } },
          summary: "جدولة ملاحظة: " + content.slice(0, 60),
          requires_approval: true,
          approval_reason: "جدولة إجراء مستقبلي يتطلب موافقة مرتبطة بالإجراء والوقت",
        }),
      ]);
    }

    return AgentOutput(this.name,
      "للجدولة: «جدول مهمة: العنوان بعد ساعة» · «جدول إشعار: النص بعد 10 دقائق» · «جدول ملاحظة: المحتوى بعد ساعة».\nللعرض: «جدولاتي» — وللإلغاء: «ألغِ الجدولة sched_…».", []);
  }
}

module.exports = { SchedulingAgent };
