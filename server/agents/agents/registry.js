"use strict";
/* سجل فئات الوكلاء الـ21 — تجميع واحد تستخدمه بيئة التشغيل. */
const { ResearchAgent } = require("./research");
const { SearchAgent } = require("./search");
const { TranslationAgent } = require("./translation");
const { MemoryAgent } = require("./memory");
const { ReminderAgent } = require("./reminder");
const { DocumentAgent } = require("./document");
const { ReportAgent } = require("./report");
const { NotificationAgent } = require("./notification");
const { CommunicationAgent } = require("./communication");
const { ArchiveAgent } = require("./archive");
const { PolicyAgent } = require("./policy");
const { VerifierAgent } = require("./verifier");
const { AuditAgent } = require("./audit");
const { IntegrationAgent } = require("./integration");
const { DataAgent } = require("./data");
const { AnalyticsAgent } = require("./analytics");
const { DashboardAgent } = require("./dashboard");
const { ExportAgent } = require("./export");
const { ImportAgent } = require("./import_agent");
const { TaskAgent } = require("./task");
const { PlanningAgent } = require("./planning");
const { SchedulingAgent } = require("./scheduling");

const AGENT_CLASSES = [
  ResearchAgent, SearchAgent, TranslationAgent, MemoryAgent, ReminderAgent,
  DocumentAgent, ReportAgent, NotificationAgent, CommunicationAgent, ArchiveAgent,
  PolicyAgent, VerifierAgent, AuditAgent, IntegrationAgent, DataAgent,
  AnalyticsAgent, DashboardAgent, ExportAgent, ImportAgent, TaskAgent, PlanningAgent,
  SchedulingAgent,
];

function buildAgents() {
  const map = {};
  for (const Cls of AGENT_CLASSES) {
    const inst = new Cls();
    if (map[inst.name]) throw new Error("اسم وكيل مكرر: " + inst.name);
    map[inst.name] = inst;
  }
  return map;
}

module.exports = { AGENT_CLASSES, buildAgents };
