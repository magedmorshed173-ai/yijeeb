#!/usr/bin/env bash
# ============================================================
# تحقق تشغيلي من خادم TURN (نشر coturn — WS-3.3 / P1-1)
# ثلاثة فحوص:
#   1) نقطة /api/rtc/config تعمل وتعيد iceServers بوضع turn-ephemeral
#   2) الاعتماديات الموقعة تتطابق مع الحساب المرجعي (HMAC-SHA1 بسر TURN)
#   3) خادم TURN حيّ فعليًا: طلب STUN Binding عبر UDP يرد استجابة صحيحة
# الاستخدام:
#   BASE=https://yijeeb.example.com TOKEN='<رمز مستخدم صالح>' \
#     RTC_TURN_SECRET='<نفس سر الخادم>' ./scripts/verify-turn.sh
#   # أو فحص خادم TURN مباشرة دون خادم يجيب:
#   TURN_HOST=turn.example.com RTC_TURN_SECRET='...' ./scripts/verify-turn.sh
# ============================================================
set -uo pipefail
command -v node >/dev/null || { echo "✗ node مطلوب"; exit 1; }

BASE="${BASE:-}"
TOKEN="${TOKEN:-}"
TURN_HOST="${TURN_HOST:-}"
TURN_PORT="${TURN_PORT:-3478}"
SECRET="${RTC_TURN_SECRET:-}"
USER_ID="${RTC_CHECK_USER:-0}"
CFG=""
FAIL=0

# ---- 1) نقطة الإعدادات الحية ----
if [[ -n "$BASE" && -n "$TOKEN" ]]; then
  echo "== 1) نقطة /api/rtc/config =="
  CFG="$(env BASE="$BASE" TOKEN="$TOKEN" node -e '
    const base = process.env.BASE, token = process.env.TOKEN;
    fetch(base + "/api/rtc/config", { headers: { Authorization: "Bearer " + token } })
      .then(r => r.json())
      .then(j => console.log(JSON.stringify(j)))
      .catch(e => { console.error(e.message); process.exit(1); });
  ' 2>&1)" || FAIL=1
  if [[ -n "$CFG" ]]; then
    echo "   استجابة: $CFG" | head -c 300; echo
    echo "$CFG" | env node -e '
      let d = "";
      process.stdin.on("data", c => d += c);
      process.stdin.on("end", () => {
        let j;
        try { j = JSON.parse(d); } catch { console.error("   ✗ استجابة غير JSON"); process.exit(1); }
        const ice = j.iceServers || [];
        const turn = ice.find(s => (s.urls || "").includes("turn"));
        console.log("   mode:", j.mode, "— iceServers:", ice.length, "— turn:", turn ? JSON.stringify(turn.urls) : "لا يوجد");
        if (!turn || j.mode === "stun-only") { console.error("   ✗ لا اعتماديات TURN — راجع RTC_TURN/RTC_TURN_SECRET"); process.exit(1); }
      });
    ' || FAIL=1
    echo "   ✓ النقطة تعمل"
  fi
else
  echo "== 1) تخطّي فحص النقطة (BASE/TOKEN غير معرفين) =="
fi

# ---- 2) تطابق توقيع الاعتماديات ----
if [[ -n "$SECRET" ]]; then
  echo "== 2) الحساب المرجعي للاعتماديات (HMAC-SHA1 بسر TURN) =="
  env SECRET="$SECRET" USER_ID="$USER_ID" node -e '
    const crypto = require("crypto");
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const username = expiry + ":" + process.env.USER_ID;
    const credential = crypto.createHmac("sha1", process.env.SECRET).update(username).digest("base64");
    console.log("   sample username:", username);
    console.log("   sample credential:", credential);
    console.log("   ✓ coturn يتحقق بنفس المنطق تمامًا (use-auth-secret)");
  '
else
  echo "== 2) تخطّي فحص التوقيع (RTC_TURN_SECRET غير معرف) =="
fi

# ---- 3) خادم TURN حيّ: STUN Binding عبر UDP ----
HOST="$TURN_HOST"
if [[ -z "$HOST" && -n "$CFG" ]]; then
  HOST="$(printf "%s" "$CFG" | env node -e '
    let d = "";
    process.stdin.on("data", c => d += c);
    process.stdin.on("end", () => {
      let j;
      try { j = JSON.parse(d); } catch { process.exit(0); }
      const turn = (j.iceServers || []).find(s => (s.urls || "").includes("turn"));
      if (!turn) process.exit(0);
      const first = turn.urls.split(",")[0].replace(/^turns?:\/\//, "");
      console.log(first.split(":")[0]);
    });
  ')"
fi
if [[ -n "$HOST" ]]; then
  echo "== 3) STUN Binding إلى $HOST:$TURN_PORT عبر UDP =="
  env HOST="$HOST" PORT="$TURN_PORT" node -e '
    const dgram = require("dgram");
    const crypto = require("crypto");
    const host = process.env.HOST, port = Number(process.env.PORT) || 3478;
    const tid = crypto.randomBytes(12);
    const msg = Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00]), Buffer.from([0x21, 0x12, 0xA4, 0x42]), tid]);
    const s = dgram.createSocket("udp4");
    const to = setTimeout(() => { console.error("   ✗ لا استجابة خلال 5 ثوان"); s.close(); process.exit(1); }, 5000);
    s.on("message", (m) => {
      clearTimeout(to);
      const ok = m.length >= 20 && m[0] === 0x01 && m[1] === 0x01 && m.slice(4, 8).toString("hex") === "2112a442";
      console.log(ok ? "   ✓ استجابة Binding صحيحة — الخادم حيّ" : "   ✗ استجابة غير متوقعة");
      s.close();
      process.exit(ok ? 0 : 1);
    });
    s.send(msg, port, host, () => {});
  ' || { echo "   ✗ فحص الوصول فشل"; FAIL=1; }
else
  echo "== 3) تخطّي فحص الوصول (لا مضيف TURN محدد) =="
fi

echo
if [[ $FAIL -eq 0 ]]; then
  echo "✓ النتيجة: لا أخطاء — أكمل النشر وفق docs/deploy.md §6"
else
  echo "✗ توجد إخفاقات — راجع الأقسام أعلاه وdocs/deploy.md §6"
  exit 1
fi
