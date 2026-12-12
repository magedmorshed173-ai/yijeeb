"use strict";
/* وكيل التذكيرات — تذكيرات شخصية دائمة على الخادم تُطلق إشعارًا عند الاستحقاق. */
const { Agent } = require("./base");
const { ProposedAction, AgentOutput } = require("../core/models");

class ReminderAgent extends Agent {
  constructor() {
    super();
    this.name = "reminder";
    this.description = "إدارة التذكيرات الشخصية: إنشاء وعرض وإلغاء — تخزين خادمي دائم";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;

    // إلغاء: «ألغِ التذكير <id>»
    const cancelMatch = m.match(/(?:ألغِ|الغي|الغِ|ألغ|cancel)\s+(?:التذكير\s*)?(rem_[0-9a-f]+)/i);
    if (cancelMatch) {
      return AgentOutput(this.name, "سألغي هذا التذكير.", [
        ProposedAction({ tool: "reminder.manage", args: { op: "dismiss", reminder_id: cancelMatch[1] }, summary: "إلغاء التذكير " + cancelMatch[1] }),
      ]);
    }

    // عرض: «تذكيراتي» / «اعرض التذكيرات»
    if (/(تذكيراتي|اعرض التذكيرات|قائمة التذكيرات|my reminders)/i.test(m) && !/ذكّرني|ذكرني/.test(m)) {
      return AgentOutput(this.name, "أعرض تذكيراتك النشطة…", [
        ProposedAction({ tool: "reminder.manage", args: { op: "list" }, summary: "عرض التذكيرات النشطة" }),
      ]);
    }

    // إنشاء: «ذكّرني <بماذا> <متى>»
    const createMatch = m.match(/^(?:ذكّرني|ذكرني|تذكير|remind me)\s+([\s\S]+)$/i);
    if (createMatch) {
      const raw = createMatch[1].trim();
      // النص = ما قبل صيغة الوقت («بعد …» أو «الساعة …» أو «غدا …»)
      const text = raw
        .replace(/\s*بعد\s*[^،]*$/, "")
        .replace(/\s*الساعة\s*[^،]*$/, "")
        .replace(/\s*غدا\??\s*[^،]*$/, "")
        .replace(/^بـ|^about|^to\s+/i, "")
        .trim() || raw.slice(0, 60);
      return AgentOutput(this.name, "سأجدول تذكيرك على الخادم (يصمد لإعادة التشغيل ويرسل إشعارًا عند الاستحقاق).", [
        ProposedAction({ tool: "reminder.manage", args: { op: "create", text, raw_text: raw }, summary: "تذكير: «" + text.slice(0, 50) + "»" }),
      ]);
    }

    return AgentOutput(this.name, "أعرض تذكيراتك… (لإنشاء: «ذكّرني بالاجتماع بعد ساعة»)", [
      ProposedAction({ tool: "reminder.manage", args: { op: "list" }, summary: "عرض التذكيرات" }),
    ]);
  }
}

module.exports = { ReminderAgent };
