"use strict";
/* تدفق: جدولة مهمة مستقبلية بموافقة مرتبطة → استحقاق → تنفيذ عبر المحرك نفسه
   (سياسة ← تنفيذ ← تحقق مستقل ← سجل تدقيق) — بلا أي اختصار خارج البوابات */
const { makeEnv, decideAndExecute } = require("./_env");

const env = makeEnv();
env.hr("1) جدولة إنشاء مهمة بعد دقيقتين — موافقة إلزامية من العقد");
const r1 = env.run("11", "جدول مهمة: مراجعة الأرشيف بعد دقيقتين");
env.show(r1);

env.hr("2) الموافقة على الجدولة وتخزينها مع الإجراء المرتبط");
const rec1 = decideAndExecute(env.rt, "11", r1.pending_approvals[0].approval_id);
const sched = rec1.tool_result.data.schedules[0];
console.log("   [" + rec1.status + "] schedule.manage → " + sched.id + " @ " + sched.run_at);

env.hr("3) عرض الجدولة القادمة");
env.show(env.run("11", "جدولاتي"));

env.hr("4) محاكاة مرور الوقت → المسح ينفّذ عبر المحرك (سياسة←تنفيذ←تحقق←سجل)");
env.rt.store.db.prepare("UPDATE schedules SET run_at = ? WHERE id = ?").run(Date.now() - 1000, sched.id);
env.rt.sweep();
const row = env.rt.store.getSchedule(sched.id, "11");
console.log("   schedule.status=" + row.status);
const task = env.rt.store.listTasks("11", null, 10).find((t) => t.title === "مراجعة الأرشيف");
console.log("   task.created=" + (task ? task.title + " / " + task.status : "مفقود!"));

env.hr("5) الإلغاء — جدولة أخرى ثم إلغاؤها قبل الاستحقاق");
const r5 = env.run("11", "جدول إشعار: تذكير بالمراجعة بعد 10 دقائق");
const rec5 = decideAndExecute(env.rt, "11", r5.pending_approvals[0].approval_id);
const sched5 = rec5.tool_result.data.schedules[0].id;
const c5 = env.rt.registry.get("schedule.manage").execute({ op: "cancel", schedule_id: sched5 }, "11");
console.log("   cancel.success=" + c5.success);

env.cleanup();
