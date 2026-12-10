"use strict";
/* الوكيل التقريري للتحقق — يعرض نتائج التحقق والأدلة لسجلات التنفيذ. قراءة فقط. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

class VerifierAgent extends Agent {
  constructor() {
    super();
    this.name = "verifier";
    this.description = "مراجعة نتائج التحقق والأدلة (تقريري — لا تنفيذ)";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    const jobMatch = m.match(/(job_[0-9a-f]+)/i);
    if (jobMatch) {
      return AgentOutput(this.name, "أسترجع سجل التنفيذ وحكم المدقق المستقل وأدلته.", [
        ProposedAction({ tool: "verify.history", args: { job_id: jobMatch[1] }, summary: "تاريخ التحقق لـ " + jobMatch[1] }),
      ]);
    }
    return AgentOutput(this.name,
      "المدقق المستقل يحكم بالأدلة لا بالادعاء: لقطات (snapshot) وقراءات عكسية (readback) وإيصالات (receipt) وبصمات هوية مستندات (document_identity) — أي دليل فاشل يرفض النتيجة كاملة.\n" +
      "لتتبع تنفيذ بعينه اذكر معرفه — مثال: «نتائج التحقق job_ab12…».", []);
  }
}

module.exports = { VerifierAgent };
