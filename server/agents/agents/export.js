"use strict";
/* وكيل التصدير — تصدير بيانات المستخدم إلى JSON موقّع ببصمة — موافقة إلزامية من العقد. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

const KIND_MAP = [
  [/ذاكر|memory/i, "memory"],
  [/معرف|knowledge/i, "kb"],
  [/تذكير|reminders?/i, "reminders"],
  [/إشعار|اشعار|notifications?/i, "notifications"],
];

class ExportAgent extends Agent {
  constructor() {
    super();
    this.name = "export";
    this.description = "تصدير بياناتك إلى ملف JSON موقّع — موافقة صريحة مرتبطة قبل التنفيذ";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    const kind = (KIND_MAP.find(([re]) => re.test(m)) || [null, "kb"])[1];
    return AgentOutput(this.name,
      "سأجهز ملف تصدير JSON لبياناتك («" + kind + "») موقّعًا ببصمة SHA-256، والمدقق سيعيد قراءة الملف ويطابق العدد والبصمة.\nهذا الإجراء يتطلب موافقتك الصريحة (تنتهي بعد 5 دقائق).", [
      ProposedAction({
        tool: "export.data", args: { kind },
        summary: "تصدير «" + kind + "»",
        requires_approval: true,
        approval_reason: "تصدير بيانات شخصية — موافقة مرتبطة بالنطاق",
      }),
    ]);
  }
}

module.exports = { ExportAgent };
