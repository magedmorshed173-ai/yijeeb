"use strict";
/* الأساس المشترك للوكلاء الخادميين — يجيب.
   كل وكيل: اسم + وصف + run(package, user, rt) → AgentOutput.
   الوكيل يقترح إجراءات فقط — التنفيذ يمر إجباريًا عبر
   Policy Guard → Approval → Engine → Independent Verifier → Audit Ledger.
   (نفس عقود wakil agents/base.py) */
const { AgentOutput } = require("../core/models");

class Agent {
  constructor() {
    this.name = "agent";
    this.description = "";
  }

  run(package_, user, rt) {
    void package_; void user; void rt;
    return AgentOutput(this.name, "غير منفذ", []);
  }
}

module.exports = { Agent };
