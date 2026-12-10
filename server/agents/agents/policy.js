"use strict";
/* الوكيل التقريري للسياسات — يشرح العقود وأسباب الرفض. قراءة فقط، لا ينفذ شيئًا. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

class PolicyAgent extends Agent {
  constructor() {
    super();
    this.name = "policy";
    this.description = "شرح السياسات والصلاحيات وأسباب الرفض (تقريري — لا تنفيذ)";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    const toolMatch = m.match(/(?:سياسة|صلاحيات|لماذا رفض|لماذا مُنع|شرح)\s+(?:أداة|أداتِ)?\s*([a-z]+(?:\.[a-z_]+)+)/i);
    if (toolMatch) {
      return AgentOutput(this.name, "سأشرح عقد هذه الأداة: صلاحيتها ومتطلب الموافقة ومخطط مدخلاتها.", [
        ProposedAction({ tool: "policy.explain", args: { tool: toolMatch[1] }, summary: "شرح عقد «" + toolMatch[1] + "»" }),
      ]);
    }
    return AgentOutput(this.name,
      "بوابة السياسات حتمية: كل إجراء يمر فحص الصلاحية قبل التنفيذ، وأدوات التصدير/الاستيراد/المسودات تتطلب موافقة مرتبطة من صاحب الطلب فقط (تنتهي بعد 5 دقائق)، والوكيل لا يستطيع تجاوز متطلب العقد مهما اقترح.\n" +
      "لتفصيل أداة بعينها اسأل: «سياسة export.data» أو «شرح أداة comm.draft».", []);
  }
}

module.exports = { PolicyAgent };
