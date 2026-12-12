"use strict";
/* وكيل لوحة المعلومات — لحظة حالة شاملة لإطار الوكلاء وسجل التدقيق. */
const { Agent } = require("./base");
const { AgentOutput, ProposedAction } = require("../core/models");

class DashboardAgent extends Agent {
  constructor() {
    super();
    this.name = "dashboard";
    this.description = "لوحة معلومات: مؤشرات إطار الوكلاء وسلامة سجل التدقيق";
  }

  run(package_, user, rt) {
    void user; void rt;
    return AgentOutput(this.name, "أجمع لحظة الحالة: قاعدة معرفتك وذاكرتك وتذكيراتك وموافقاتك المعلقة + رأس سجل التدقيق وسلامته.", [
      ProposedAction({ tool: "dashboard.snapshot", args: {}, summary: "لحظة حالة الإطار" }),
    ]);
  }
}

module.exports = { DashboardAgent };
