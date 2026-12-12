/* ============================================================
   وكلاء يجيب الخادميون — لوحة التحدث مع إطار الوكلاء عبر Socket.IO
   (نفس دورة الحاكم للمساعد المحلي: سياسة ← موافقة ← تنفيذ ← تحقق ← سجل،
    لكن التنفيذ على الخادم والسجل في agents.db)
   ------------------------------------------------------------
   قواعد أمنية صارمة:
   - agent:run يحمل أمر المستخدم الصريح فقط (حد 2000 حرف) — لا شيء آخر.
   - مسودة agent:draft لا تعود إلى الخادم إطلاقًا: تُشفَّر محليًا بمفتاح
     المحادثة وتُرسل عبر مسار E2EE الحالي بعد موافقة صريحة.
   - قرارات الموافقة مرتبطة بصاحب الطلب على الخادم — هذا الملف يرسل
     approval_id فقط ولا يزوّر أي هوية.
   ============================================================ */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const h = () => window.state;
  const T = (k, ...a) => window.t(k, ...a);
  const api = (...a) => window.api(...a);
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt !== undefined) e.textContent = txt;
    return e;
  };

  let mode = "local";           // local | server
  let waitTimer = null;

  const sock = () => h() && h().socket;

  /* ================== ربط أحداث المقبس (بكسل عود الاتصال) ==================
     المقبس يُنشأ بعد الدخول ويُعاد إنشاؤه عند كل اتصال — نربط عند أول
     استخدام ونفحص دوريًا بثبات زهيد حتى لا نفوّت المقبس الجديد. */
  function bind() {
    const s = sock();
    if (!s || s.__agentsBound) return;
    s.__agentsBound = true;
    s.on("agent:reply", onReply);
    s.on("agent:approvals", renderApprovals);
    s.on("agent:decision", onDecision);
    s.on("agent:execution", onExecution);
    s.on("agent:draft", onDraft);
    s.on("agent:reminder:fired", onReminder);
    s.on("agent:schedule:fired", onScheduleFired);
  }
  setInterval(bind, 3000); // فحص زهيد — يلتقط المقبس الجديد بعد كل إعادة اتصال

  /* ================== فقاعات الرسائل (نفس لوحة المساعد) ================== */
  function bubble(who, text, tag) {
    const box = $("asst-msgs");
    if (!box) return;
    const div = el("div", "asst-msg " + (who === "user" ? "mine" : "other"));
    if (who !== "user") div.appendChild(el("div", "asst-who", "✦ " + (tag || T("agtName"))));
    const span = el("span", "asst-text");
    span.textContent = text;
    div.appendChild(span);
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
  function showWaiting() { $("asst-typing").classList.remove("hidden"); }
  function hideWaiting() { $("asst-typing").classList.add("hidden"); clearTimeout(waitTimer); }

  /* ================== الإدخال → agent:run ================== */
  function submit(text) {
    const v = String(text || "").trim();
    if (!v) return;
    bubble("user", v);
    const s = sock();
    if (!s || !s.connected) { bubble("server", T("agtOffline")); return; }
    bind();
    showWaiting();
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => { hideWaiting(); bubble("server", T("agtTimeout")); }, 10000);
    s.emit("agent:run", { text: v.slice(0, 2000) });
  }

  /* ================== ردود الوكلاء ================== */
  function onReply(resp) {
    if (mode !== "server") return;
    hideWaiting();
    const tag = resp && resp.agent ? resp.agent : T("agtName");
    bubble("server", (resp && resp.reply) || "", tag);
    const list = (resp && resp.pending_approvals) || [];
    for (const a of list) $("asst-msgs").appendChild(approvalCard(a));
    const box = $("asst-msgs");
    if (box) box.scrollTop = box.scrollHeight;
  }

  /* ================== الموافقات ================== */
  function argsPreview(a) {
    const args = (a && a.action && a.action.args) || {};
    const lines = Object.entries(args)
      .filter(([, v]) => v !== "" && v != null)
      .slice(0, 6)
      .map(([k, v]) => k + ": " + (typeof v === "object" ? JSON.stringify(v) : String(v).slice(0, 140)));
    return lines.join("\n");
  }
  function approvalCard(a) {
    const card = el("div", "asst-approval");
    card.appendChild(el("div", "asst-who", "🔐 " + T("agtApprovalTitle")));
    const summary = (a && a.action && a.action.summary) || (a && a.action && a.action.tool) || "";
    if (summary) card.appendChild(el("p", null, summary));
    const kv = argsPreview(a);
    if (kv) {
      const p = el("p", "asst-args");
      p.textContent = kv;
      card.appendChild(p);
    }
    card.appendChild(el("p", "agt-expiry", T("agtExpires")));
    const row = el("div", "asst-approval-row");
    const yes = el("button", "primary", T("agtApprove"));
    const no = el("button", "ghost", T("agtReject"));
    yes.onclick = () => {
      card.remove();
      const s = sock();
      if (s) { s.emit("agent:decide", { approval_id: a.approval_id, decision: "approved" }); bubble("server", T("agtApproved")); }
    };
    no.onclick = () => {
      card.remove();
      const s = sock();
      if (s) s.emit("agent:decide", { approval_id: a.approval_id, decision: "rejected" });
      bubble("server", T("agtRejected"));
    };
    row.append(yes, no);
    card.appendChild(row);
    return card;
  }
  function renderApprovals(list) {
    if (mode !== "server") return;
    if (!Array.isArray(list) || !list.length) return;
    for (const a of list) $("asst-msgs").appendChild(approvalCard(a));
  }

  /* ================== نتائج القرارات والتنفيذ ================== */
  function onDecision(d) {
    if (mode !== "server") return;
    if (!d || d.ok) return;
    bubble("server", T("agtDecisionErr") + (d.reason || ""));
  }
  function execLine(tool, data) {
    // عرض مخصص لأدوات معروفة — وإلا قيم result_display العامة
    if (tool === "task.list" && Array.isArray(data && data.tasks)) {
      if (!data.tasks.length) return T("agtNoTasks");
      return data.tasks.slice(0, 12).map((t) =>
        (t.status === "done" ? "✓" : t.status === "open" ? "☐" : "✕") + " " + t.title
        + (t.assignee ? " — " + t.assignee : "") + (t.due_date ? " — " + t.due_date : "")
      ).join("\n");
    }
    if (tool === "task.create" && data) return (data.title || "");
    if (tool === "task.update" && data) return (data.title || "") + " → " + (data.status || "");
    return "";
  }
  function onExecution(e) {
    if (mode !== "server") return;
    const s = sock();
    if (s) s.emit("agent:approvals"); // تحديث قائمة الموافقات المعلقة
    const status = e && e.status;
    const okLine = status === "verified" ? T("agtExecOk") : status === "rejected" ? T("agtExecRejected") : T("agtExecFail");
    const body = execLine(e && e.tool, e && e.data);
    const box = $("asst-msgs");
    const card = el("div", "asst-exec" + (status === "verified" ? "" : " bad"));
    card.appendChild(el("div", "asst-who", (e && e.tool) || ""));
    card.appendChild(el("span", null, okLine + (body ? "\n" + body : "")));
    if (Array.isArray(e && e.checks) && e.checks.length) {
      card.appendChild(el("small", null, T("agtChecks") + "\n• " + e.checks.slice(0, 4).join("\n• ")));
    }
    if (e && e.error) card.appendChild(el("small", null, String(e.error).slice(0, 200)));
    box.appendChild(card);
    box.scrollTop = box.scrollHeight;
  }

  /* ================== مسودة التواصل — تُشفَّر محليًا ولا تعود للخادم ================== */
  async function keyFor(conv) {
    if (h().activeConv && h().activeConv.id === conv.id && h().activeKey) return h().activeKey;
    if (conv.type === "dm" && conv.peerPublicKey && h().myKeys) {
      try { return await window.YijCrypto.deriveShared(h().myKeys.privateKey, conv.peerPublicKey); } catch { return null; }
    }
    try {
      const payload = await api(`/api/conversations/${conv.id}/group-key`);
      if (!payload.wrapped_key) return null;
      return await window.YijCrypto.unwrapGroupKey(payload, h().myKeys.privateKey, payload.owner_public_key);
    } catch { return null; }
  }
  async function currentGroupVersion(conv) {
    try { const st = await api(`/api/conversations/${conv.id}/key-state`); return st.current || 1; } catch { return 1; }
  }
  function onDraft(d) {
    if (!d || d.text == null || d.conversation_id == null) return;
    const conv = h().convs.find((c) => String(c.id) === String(d.conversation_id));
    const title = conv ? window.convTitle(conv) : "#" + d.conversation_id;
    const card = el("div", "asst-approval");
    card.appendChild(el("div", "asst-who", "🔐 " + T("agtDraftTitle")));
    card.appendChild(el("p", null, T("asstApprovalTo") + ": " + title));
    const p = el("p", "asst-draft");
    p.textContent = d.text;
    card.appendChild(p);
    const row = el("div", "asst-approval-row");
    const yes = el("button", "primary", T("send"));
    const no = el("button", "ghost", T("cancel"));
    yes.onclick = async () => {
      card.remove();
      if (!conv) return bubble("server", T("asstNoConv"));
      const key = await keyFor(conv); // المفتاح يُشتق محليًا — لا نص نثرًا للخادم
      if (!key) return bubble("server", T("keyNotReady"));
      try {
        const env = { k: "text", x: d.text, r: null };
        const { ciphertext, iv } = await window.YijCrypto.encrypt(key, JSON.stringify(env));
        const s = sock();
        if (!s) return;
        s.emit("message", {
          conversationId: conv.id, ciphertext, iv, type: "text",
          key_version: conv.type === "dm" ? 1 : await currentGroupVersion(conv),
        });
        bubble("server", "✓ " + T("asstSent"));
      } catch { bubble("server", T("asstErr")); }
    };
    no.onclick = () => { card.remove(); bubble("server", T("asstCancelled")); };
    row.append(yes, no);
    card.appendChild(row);
    $("asst-msgs").appendChild(card);
    $("asst-msgs").scrollTop = $("asst-msgs").scrollHeight;
  }

  /* ================== تذكير مستحق (بث الخادم للمالك فقط) ================== */
  function onReminder(r) {
    if (!r || !r.text) return;
    bubble("server", "⏰ " + T("asstRemFired") + ": " + r.text);
    try {
      if (Notification.permission === "granted") {
        new Notification(T("appName"), { body: T("asstRemFired") + ": " + r.text, tag: "yijeeb-agt-rem-" + (r.reminder_id || "") });
      }
    } catch { /* الإشعارات اختيارية */ }
  }

  /* ================== جدولة مستحقة (بث الخادم للمالك فقط) ================== */
  function onScheduleFired(j) {
    if (!j || !j.tool) return;
    const status = j.status === "verified" ? T("agtExecOk") : j.status === "failed" ? T("agtExecFail") : T("agtExecRejected");
    bubble("server", "🗓 " + T("agtSchedFired") + " (" + j.tool + "): " + status);
    try {
      if (Notification.permission === "granted") {
        new Notification(T("appName"), { body: T("agtSchedFired") + " · " + j.tool, tag: "yijeeb-agt-sched-" + (j.schedule_id || "") });
      }
    } catch { /* الإشعارات اختيارية */ }
  }

  /* ================== التبويب: محلي / وكلاء الخادم ================== */
  function setMode(m) {
    mode = m === "server" ? "server" : "local";
    const isServer = mode === "server";
    $("asst-tab-local").classList.toggle("active", !isServer);
    $("asst-tab-server").classList.toggle("active", isServer);
    $("asst-chips-local").classList.toggle("hidden", isServer);
    $("asst-chips-server").classList.toggle("hidden", !isServer);
    $("asst-input").placeholder = T(isServer ? "agtPh" : "asstPh");
    if (isServer) {
      bind();
      const s = sock();
      if (s && s.connected) s.emit("agent:approvals");
      if (!$("asst-msgs").querySelector(".asst-msg.agt-welcome")) {
        bubble("server", T("agtHello") + "\n\n" + T("agtHelp"));
        const last = $("asst-msgs").lastElementChild;
        if (last) last.classList.add("agt-welcome");
      }
    }
    $("asst-input").focus();
  }

  /* ================== التركيب ================== */
  function mount() {
    $("asst-tab-local").addEventListener("click", () => setMode("local"));
    $("asst-tab-server").addEventListener("click", () => setMode("server"));
    document.querySelectorAll(".agt-chip").forEach((chip) => {
      chip.addEventListener("click", () => submit(chip.dataset.q || chip.textContent));
    });
    // عند فتح اللوحة بوضع الخادم: تحديث الموافقات المعلقة
    $("assistant-btn").addEventListener("click", () => {
      setTimeout(() => {
        if (mode === "server" && !$("asst-panel").classList.contains("hidden")) {
          const s = sock();
          if (s && s.connected) s.emit("agent:approvals");
        }
      }, 50);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();

  window.YijAgents = { submit, setMode, mode: () => mode, bind };
})();
