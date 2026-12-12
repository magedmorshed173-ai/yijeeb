"use strict";
/* الوكيل التقريري للتدقيق — ذيل سجل التدقيق + التحقق من سلامة السلسلة والارتكازات. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

class AuditAgent extends Agent {
  constructor() {
    super();
    this.name = "audit";
    this.description = "فحص سجل التدقيق وسلامة السلسلة التشفيرية (تقريري — لا تنفيذ)";
  }

  run(package_, user, rt) {
    void user; void rt;
    const m = package_.request.message;
    const limitMatch = m.match(/(?:آخر|آخِر|last)\s+(\d+)/i);
    return AgentOutput(this.name, "أفحص سجل التدقيق وأعيد حساب السلسلة والارتكازات الموقعة (أي عبث يظهر فورًا).", [
      ProposedAction({ tool: "audit.query", args: { limit: limitMatch ? Math.min(Number(limitMatch[1]), 50) : 12 }, summary: "فحص سلامة سجل التدقيق" }),
    ]);
  }
}

module.exports = { AuditAgent };
