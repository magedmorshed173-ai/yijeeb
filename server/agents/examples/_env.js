"use strict";
/* بيئة مشتركة لأمثلة التدفقات — إطار معزول في مجلد مؤقت يُنظف تلقائيًا.
   التشغيل: node examples/<اسم_المثال>.js */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { build_runtime } = require("../index");
const { AssistantRequest } = require("../core/models");

function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yijeeb-agents-example-"));
  const rt = build_runtime({ dataDir: dir, io: null, pushModule: { ready: false, sendToUser: async () => {} }, yijeebDbPath: null });
  const run = (uid, msg) => rt.orchestrator.handle(AssistantRequest({ user_id: uid, message: msg, mode: "execute" }));
  const hr = (t) => console.log("\n" + "─".repeat(58) + "\n◆ " + t + "\n" + "─".repeat(58));
  const show = (r) => {
    console.log(r.reply);
    for (const e of r.executions) {
      console.log("   [" + e.status + "] " + e.action.tool + " job=" + e.job_id);
      if (e.verified) {
        for (const c of e.verified.checks) console.log("      ✓ " + c);
        for (const w of e.verified.reasons) console.log("      ⚠ " + w);
      }
      if (e.tool_result && e.tool_result.error) console.log("      ✗ " + e.tool_result.error);
    }
    for (const p of r.pending_approvals) console.log("   [⏳ موافقة معلقة] " + p.approval_id + " — " + (p.action.summary || p.action.tool));
  };
  const cleanup = () => { rt.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { rt, run, hr, show, cleanup };
}

function decideAndExecute(rt, uid, approvalId) {
  const d = rt.engine.decideApproval({ approval_id: approvalId, decision: "approved", decided_by: uid });
  if (!d.ok) throw new Error(d.reason);
  return rt.orchestrator.executeApproved(approvalId, uid);
}

module.exports = { makeEnv, decideAndExecute };
