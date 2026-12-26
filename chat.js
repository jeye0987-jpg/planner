// Claude 대화창. 인터넷이 연결되어 있고 API 키가 있을 때만 열린다.
// 키는 이 기기의 localStorage 에만 두고, 요청은 브라우저에서 Anthropic API 로 직접 보낸다.
const KEY_STORE = "planner.apiKey";
const MODEL = "claude-opus-5-6";
const $ = (id) => document.getElementById(id);

let store, onDataChange, describeRule, sdk = null, busy = false;
const history = []; // { role, content } 텍스트만 보관한다

const getKey = () => { try { return localStorage.getItem(KEY_STORE) || ""; } catch { return ""; } };

export function initChat(opts) {
  store = opts.store; onDataChange = opts.onDataChange; describeRule = opts.describeRule;
  window.addEventListener("online", refreshChat);
  window.addEventListener("offline", refreshChat);
  $("key-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("key-input").value.trim();
    if (!v) return;
    try { localStorage.setItem(KEY_STORE, v); } catch { addMsg("err", "이 브라우저에서는 키를 저장할 수 없습니다."); return; }
    $("key-input").value = "";
    refreshChat();
  });
  $("key-remove").addEventListener("click", () => {
    try { localStorage.removeItem(KEY_STORE); } catch { /* 이미 없음 */ }
    refreshChat(); renderKeyStatus();
  });
  $("chat-settings-btn").addEventListener("click", () => {
    renderKeyStatus();
    $("backdrop").hidden = false; $("settings").hidden = false;
  });
  $("chat-form").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  initVoice();
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
}
function renderKeyStatus() {
  const k = getKey();
  $("key-status").textContent = k ? `API 키가 이 기기에 저장되어 있습니다 (…${k.slice(-4)}).` : "저장된 API 키가 없습니다.";
  $("key-remove").hidden = !k;
  const u = usageSummary();
  $("usage-status").textContent = u.requests
    ? `채팅 사용량: 요청 ${u.requests.toLocaleString()}회, 토큰 ${u.total_tokens.toLocaleString()}개, 추정 요금 약 $${u.estimated_usd.toFixed(2)} (${u.recorded_since.slice(0, 10)}부터, 이 기기 기준)`
    : "채팅 사용량: 아직 기록이 없습니다.";
}
export function refreshChat() {
  const online = navigator.onLine, hasKey = !!getKey();
  $("chat-offline").hidden = online;
  $("chat-setup").hidden = !online || hasKey;
  $("chat-form").hidden = !online || !hasKey;
  if (online && hasKey && !$("chat-log").children.length) {
    addMsg("note", "일정을 말로 넣어 보세요. 예: “매주 월요일 9시에 주간 회의 넣어줘”, “3월 2일부터 100일마다 기념일 넣어줘”");
  }
}
/* ---------- 음성 입력 ---------- */
// 마이크를 누르면 말한 내용이 입력칸에 글자로 들어간다. 보내기는 직접 누른다.
// 브라우저가 음성 인식을 지원하지 않으면 버튼을 숨긴다(이때는 키보드의 마이크를 쓴다).
function initVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $("chat-mic"), input = $("chat-input");
  if (!SR) return;
  btn.hidden = false;
  let rec = null, baseText = "", watchdog = null, told = false;
  const stop = () => { clearTimeout(watchdog); btn.classList.remove("rec"); btn.setAttribute("aria-label", "음성으로 입력"); rec = null; };
  // 이 기기에서 음성 인식이 안 되면 입력칸을 열어 키보드의 마이크로 말할 수 있게 한다.
  const fallback = () => {
    try { rec?.abort(); } catch { /* 이미 끝났다 */ }
    stop();
    input.focus();
    if (!told) { told = true; addMsg("note", "이 화면에서는 마이크 버튼의 음성 인식이 동작하지 않습니다. 키보드 오른쪽 아래의 마이크를 눌러 말해 주세요."); }
  };
  // 아이폰 홈 화면 앱은 음성 인식을 막아 두어 눌러도 반응이 없다. 기다리지 않고 바로 키보드를 연다.
  const blocked = navigator.standalone === true;
  btn.addEventListener("click", () => {
    if (blocked) { input.focus(); if (!told) { told = true; addMsg("note", "키보드 오른쪽 아래의 마이크를 눌러 말해 주세요."); } return; }
    if (rec) { try { rec.stop(); } catch { /* 무시 */ } stop(); return; }
    rec = new SR();
    rec.lang = "ko-KR"; rec.interimResults = true; rec.continuous = false;
    baseText = input.value ? input.value.replace(/\s*$/, " ") : "";
    let started = false;
    rec.onstart = rec.onaudiostart = () => { started = true; clearTimeout(watchdog); };
    rec.onresult = (e) => {
      started = true; clearTimeout(watchdog);
      let text = "";
      for (const r of e.results) text += r[0].transcript;
      input.value = baseText + text;
      input.dispatchEvent(new Event("input"));
    };
    rec.onerror = (e) => { if (e.error !== "no-speech" && e.error !== "aborted") fallback(); };
    rec.onend = stop;
    try {
      rec.start(); btn.classList.add("rec"); btn.setAttribute("aria-label", "음성 입력 중지");
      watchdog = setTimeout(() => { if (!started) fallback(); }, 2500); // 시작 신호가 없으면 막힌 것으로 본다
    } catch { fallback(); }
  });
}

function addMsg(kind, text) {
  const d = document.createElement("div");
  d.className = "msg " + kind;
  d.textContent = text;
  $("chat-log").append(d);
  d.scrollIntoView({ block: "end" });
  return d;
}

/* ---------- 도구: Claude 가 플래너 데이터를 읽고 고친다 ---------- */
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const shiftDate = (s, n) => { const [y, m, d] = s.split("-").map(Number); const t = new Date(y, m - 1, d + n); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
const brief = (e) => ({ id: e.id, title: e.title, date: e.date, time: e.time, done: e.done, notify: e.notify, notifyMinutesBefore: e.notifyMinutesBefore });

export function buildTools(betaTool) {
  return [
    betaTool({
      name: "add_events",
      description: "플래너에 날짜가 정해진 일정을 추가한다. 반복되는 일정(매주, 매달, 매년, 음력, ○일마다)은 이 도구로 날짜를 여러 개 넣지 말고 add_rule 로 규칙 하나를 만든다. 사용자가 일정 추가를 요청했을 때만 호출한다.",
      inputSchema: {
        type: "object",
        properties: {
          events: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string", description: "일정 제목" },
                date: { type: "string", description: "첫 날짜, YYYY-MM-DD" },
                time: { type: "string", description: "시각 HH:MM (24시간제). 시각이 없으면 생략" },
                notify: { type: "boolean", description: "알림을 받을지 여부" },
                notify_minutes_before: { type: "integer", description: "몇 분 전에 알릴지. 정시는 0" },
                memo: { type: "string" },
              },
              required: ["title", "date"],
            },
          },
        },
        required: ["events"],
      },
      run: async (input) => {
        const list = Array.isArray(input?.events) ? input.events : [];
        const made = [];
        for (const ev of list) {
          if (!ev || typeof ev.title !== "string" || !isDate(ev.date)) throw new Error("각 일정에는 title 과 date(YYYY-MM-DD)가 필요합니다");
          made.push(store.addEvent({
            title: ev.title, date: ev.date, time: ev.time || null,
            notify: !!ev.notify, notifyMinutesBefore: ev.notify_minutes_before || 0, memo: ev.memo || "", source: "claude",
          }));
          if (made.length > 100) throw new Error("한 번에 100개까지만 추가할 수 있습니다. 반복 일정이면 add_rule 을 쓰세요");
        }
        onDataChange();
        return JSON.stringify({ added: made.length, first: made[0] && brief(made[0]), last: made.length > 1 ? brief(made[made.length - 1]) : undefined });
      },
    }),
    betaTool({
      name: "list_events",
      description: "기간 안의 일정을 날짜순으로 읽는다. 반복 규칙에서 나온 일정도 포함되며 그런 일정의 id 는 'r:' 로 시작한다(고치려면 update_rule). 수정이나 삭제 전에 대상의 id 를 확인할 때도 쓴다. 기간은 한 번에 1년 이내로 한다.",
      inputSchema: {
        type: "object",
        properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" } },
        required: ["from", "to"],
      },
      run: async (input) => {
        if (!isDate(input?.from) || !isDate(input?.to)) throw new Error("from 과 to 는 YYYY-MM-DD 형식이어야 합니다");
        const rows = [];
        for (let d = input.from; d <= input.to && rows.length < 400; d = shiftDate(d, 1)) rows.push(...store.eventsOn(d));
        rows
          .sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
        return JSON.stringify({ count: rows.length, events: rows.slice(0, 300).map(brief), truncated: rows.length > 300 });
      },
    }),
    betaTool({
      name: "update_event",
      description: "일정 하나를 고친다. 바꿀 항목만 보낸다.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" }, title: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" },
          time: { type: "string", description: "HH:MM. 시각을 없애려면 빈 문자열" },
          done: { type: "boolean" }, notify: { type: "boolean" }, notify_minutes_before: { type: "integer" }, memo: { type: "string" },
        },
        required: ["id"],
      },
      run: async (input) => {
        const f = {};
        if (typeof input.title === "string") f.title = input.title;
        if (input.date !== undefined) { if (!isDate(input.date)) throw new Error("date 는 YYYY-MM-DD 형식이어야 합니다"); f.date = input.date; }
        if (input.time !== undefined) f.time = input.time || null;
        if (typeof input.done === "boolean") f.done = input.done;
        if (typeof input.notify === "boolean") f.notify = input.notify;
        if (input.notify_minutes_before !== undefined) f.notifyMinutesBefore = input.notify_minutes_before;
        if (typeof input.memo === "string") f.memo = input.memo;
        const e = store.updateEvent(String(input.id), f);
        if (!e) throw new Error("그 id 의 일정이 없습니다. list_events 로 id 를 확인하세요");
        onDataChange();
        return JSON.stringify(brief(e));
      },
    }),
    betaTool({
      name: "delete_events",
      description: "일정을 id 로 삭제한다. 사용자가 삭제를 분명히 요청했을 때만 호출한다.",
      inputSchema: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] },
      run: async (input) => {
        let n = 0;
        for (const id of Array.isArray(input?.ids) ? input.ids : []) if (store.removeEvent(String(id))) n++;
        onDataChange();
        return JSON.stringify({ deleted: n });
      },
    }),
    betaTool({
      name: "get_usage",
      description: "이 플래너 채팅에서 지금까지 쓴 토큰 수와 추정 요금을 읽는다. 사용자가 토큰 사용량이나 요금을 물을 때 쓴다.",
      inputSchema: { type: "object", properties: {} },
      run: async () => JSON.stringify(usageSummary()),
    }),
    betaTool({
      name: "add_rule",
      description: "반복 규칙 하나를 만든다. 규칙은 날짜를 미리 만들지 않고 끝없이 적용되므로, 반복되는 일정은 항상 이 도구를 쓴다. 예: '매달 말일은 월세날' → type monthly_last. '10월 20일 기준 100일마다 기념일' → type every_days, base, interval 100.",
      inputSchema: { type: "object", properties: {
          title: { type: "string", description: "일정 제목. every_days 는 표시할 때 뒤에 '100일' 같은 일수가 자동으로 붙는다" },
          type: { type: "string", enum: ["weekly", "monthly_day", "monthly_last", "monthly_nth", "yearly", "lunar_yearly", "every_days"], description: "weekly 매주 요일 / monthly_day 매달 ○일 / monthly_last 매달 말일 / monthly_nth 매달 ○번째 요일 / yearly 매년 양력 월일 / lunar_yearly 매년 음력 월일(생일, 제사) / every_days 기준일부터 ○일마다" },
          weekday: { type: "integer", description: "0=일 1=월 … 6=토. weekly, monthly_nth 에 필요" },
          nth: { type: "integer", description: "1~5 번째, -1 은 마지막. monthly_nth 에 필요" },
          day: { type: "integer", description: "일. monthly_day, yearly, lunar_yearly 에 필요" },
          month: { type: "integer", description: "월 1~12. yearly, lunar_yearly 에 필요" },
          base: { type: "string", description: "기준일 YYYY-MM-DD. every_days 에 필요" },
          interval: { type: "integer", description: "간격(일). every_days 에 필요" },
          count_base: { type: "boolean", description: "기준일을 1일째로 셀지. 연인 기념일은 true(기본값)" },
          anniversary: { type: "boolean", description: "every_days 에서 매년 주년(1주년, 2주년)도 같이 표시할지" },
          start: { type: "string", description: "이 날부터 적용, YYYY-MM-DD. 없으면 생략" },
          end: { type: "string", description: "이 날까지 적용, YYYY-MM-DD. 끝이 없으면 생략" },
          time: { type: "string", description: "시각 HH:MM. 없으면 생략" },
          weekend_before: { type: "boolean", description: "true 면 토·일에 걸린 날을 바로 앞 평일(금요일)로 당긴다" },
          notify: { type: "boolean" },
          notify_minutes_before: { type: "integer" },
          memo: { type: "string" },
      }, required: ["title", "type"] },
      run: async (input) => {
        const r = store.addRule({ ...ruleFields(input), source: "claude" });
        onDataChange();
        return JSON.stringify(ruleBrief(r));
      },
    }),
    betaTool({
      name: "list_rules",
      description: "저장된 반복 규칙을 모두 읽는다. 규칙을 보여 달라는 요청이나, 수정·삭제 전에 id 를 확인할 때 쓴다.",
      inputSchema: { type: "object", properties: {} },
      run: async () => JSON.stringify({ count: store.data.rules.length, rules: store.data.rules.map(ruleBrief) }),
    }),
    betaTool({
      name: "update_rule",
      description: "반복 규칙 하나를 고친다. 바꿀 항목만 보낸다. 건너뛴 날을 되살리려면 clear_skips 를 true 로 보낸다.",
      inputSchema: { type: "object", properties: {
          id: { type: "string" },
          title: { type: "string", description: "일정 제목. every_days 는 표시할 때 뒤에 '100일' 같은 일수가 자동으로 붙는다" },
          type: { type: "string", enum: ["weekly", "monthly_day", "monthly_last", "monthly_nth", "yearly", "lunar_yearly", "every_days"], description: "weekly 매주 요일 / monthly_day 매달 ○일 / monthly_last 매달 말일 / monthly_nth 매달 ○번째 요일 / yearly 매년 양력 월일 / lunar_yearly 매년 음력 월일(생일, 제사) / every_days 기준일부터 ○일마다" },
          weekday: { type: "integer", description: "0=일 1=월 … 6=토. weekly, monthly_nth 에 필요" },
          nth: { type: "integer", description: "1~5 번째, -1 은 마지막. monthly_nth 에 필요" },
          day: { type: "integer", description: "일. monthly_day, yearly, lunar_yearly 에 필요" },
          month: { type: "integer", description: "월 1~12. yearly, lunar_yearly 에 필요" },
          base: { type: "string", description: "기준일 YYYY-MM-DD. every_days 에 필요" },
          interval: { type: "integer", description: "간격(일). every_days 에 필요" },
          count_base: { type: "boolean", description: "기준일을 1일째로 셀지. 연인 기념일은 true(기본값)" },
          anniversary: { type: "boolean", description: "every_days 에서 매년 주년(1주년, 2주년)도 같이 표시할지" },
          start: { type: "string", description: "이 날부터 적용, YYYY-MM-DD. 없으면 생략" },
          end: { type: "string", description: "이 날까지 적용, YYYY-MM-DD. 끝이 없으면 생략" },
          time: { type: "string", description: "시각 HH:MM. 없으면 생략" },
          weekend_before: { type: "boolean", description: "true 면 토·일에 걸린 날을 바로 앞 평일(금요일)로 당긴다" },
          notify: { type: "boolean" },
          notify_minutes_before: { type: "integer" },
          memo: { type: "string" },
          clear_skips: { type: "boolean" },
      }, required: ["id"] },
      run: async (input) => {
        const f = ruleFields(input);
        if (input.clear_skips) f.skip = [];
        const r = store.updateRule(String(input.id), f);
        if (!r) throw new Error("그 id 의 규칙이 없습니다. list_rules 로 id 를 확인하세요");
        onDataChange();
        return JSON.stringify(ruleBrief(r));
      },
    }),
    betaTool({
      name: "delete_rule",
      description: "반복 규칙을 id 로 삭제한다. 그 규칙의 모든 날짜가 달력에서 사라진다. 사용자가 삭제를 분명히 요청했을 때만 호출한다.",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      run: async (input) => {
        const ok = store.removeRule(String(input.id));
        onDataChange();
        return JSON.stringify({ deleted: ok });
      },
    }),
  ];
}

// 도구 입력(snake_case)을 저장 형식으로 옮긴다. 보내지 않은 항목은 건드리지 않는다.
function ruleFields(input) {
  const f = {};
  for (const k of ["title", "type", "weekday", "nth", "day", "month", "base", "interval", "anniversary", "notify", "memo"]) if (input[k] !== undefined) f[k] = input[k];
  if (input.count_base !== undefined) f.countBase = input.count_base;
  if (input.weekend_before !== undefined) f.weekend = input.weekend_before ? "before" : null;
  if (input.notify_minutes_before !== undefined) f.notifyMinutesBefore = input.notify_minutes_before;
  for (const k of ["start", "end", "time"]) if (input[k] !== undefined) f[k] = input[k] || null;
  return f;
}
function ruleBrief(r) {
  return { id: r.id, title: r.title, summary: describeRule(r), type: r.type, start: r.start, end: r.end, time: r.time, notify: r.notify, notifyMinutesBefore: r.notifyMinutesBefore, skipped: r.skip };
}

function systemPrompt() {
  const now = new Date();
  const wd = ["일", "월", "화", "수", "목", "금", "토"][now.getDay()];
  const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return [
    "당신은 한국어 개인 플래너 앱 안에서 일하는 비서입니다. 사용자의 캘린더 일정을 도구로 읽고, 추가하고, 고치고, 지웁니다.",
    `오늘은 ${d} (${wd}요일)이고, 사용자의 시간대는 ${Intl.DateTimeFormat().resolvedOptions().timeZone} 입니다.`,
    "일정을 바꾸는 요청에는 도구를 써서 실제로 반영한 다음, 무엇을 몇 건 반영했는지 한두 문장으로 알려 주세요. 도구를 쓰지 않고 반영했다고 말하지 마세요.",
    "반복되는 일정(매주, 매달, 매달 말일, 매년, 음력 생일, ○일마다 기념일)은 날짜를 여러 개 넣지 말고 add_rule 로 규칙 하나만 만드세요. 규칙은 끝없이 적용됩니다.",
    "앱에는 규칙을 보는 화면이 없습니다. 규칙은 이 대화로만 관리하므로, 사용자가 규칙을 보여 달라고 하면 list_rules 로 읽어 번호를 붙여 제목과 반복 방식을 한 줄씩 빠짐없이 알려 주세요. 고치거나 지워 달라고 하면 update_rule, delete_rule 을 쓰세요.",
    "사용자가 토큰 사용량이나 요금을 물으면 get_usage 로 읽어, 기록 시작일, 요청 수, 입력·출력 토큰, 추정 요금(달러와 대략의 원화)을 짧게 알려 주세요. 추정치라는 점도 한 줄로 덧붙이세요.",
    rulesNote(),
    "날짜가 모호해서 틀린 일정이 들어갈 수 있으면 넣기 전에 한 가지만 물어보세요.",
    "답은 짧은 평문으로 씁니다. 마크다운 기호는 쓰지 않습니다.",
  ].join("\n");
}

// 저장된 규칙을 매 대화에 알려 줘서, 대화를 새로 열어도 Claude 가 규칙을 알고 있게 한다.
function rulesNote() {
  const rules = store.data.rules;
  if (!rules.length) return "지금 저장된 반복 규칙은 없습니다.";
  return "지금 저장된 반복 규칙 (정확한 값은 list_rules 로 확인):\n" + rules.slice(0, 100).map((r) => `- ${r.title}: ${describeRule(r)} [id ${r.id}]`).join("\n");
}

/* ---------- 사용량 기록 ---------- */
// Anthropic 이 응답마다 알려 주는 토큰 수를 이 기기에 더해 둔다. 요금은 공개 단가로 계산한 추정치다.
const USAGE_KEY = "planner.usage.v1";
const PRICE = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }; // 100만 토큰당 달러 (Claude Opus 5.6)
function readUsage() { try { return JSON.parse(localStorage.getItem(USAGE_KEY)) || {}; } catch { return {}; } }
function addUsage(u) {
  const all = readUsage(), now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  all.since ||= now.toISOString();
  all.months ||= {};
  const m = (all.months[month] ||= { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  m.requests += 1; m.input += u.input_tokens || 0; m.output += u.output_tokens || 0;
  m.cacheRead += u.cache_read_input_tokens || 0; m.cacheWrite += u.cache_creation_input_tokens || 0;
  try { localStorage.setItem(USAGE_KEY, JSON.stringify(all)); } catch { /* 기록 실패는 대화를 막지 않는다 */ }
}
const costOf = (m) => (m.input * PRICE.input + m.output * PRICE.output + m.cacheRead * PRICE.cacheRead + m.cacheWrite * PRICE.cacheWrite) / 1e6;
export function usageSummary() {
  const all = readUsage(), months = all.months || {};
  const total = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const by_month = Object.keys(months).sort().map((k) => {
    for (const f in total) total[f] += months[k][f] || 0;
    return { month: k, requests: months[k].requests, input_tokens: months[k].input + months[k].cacheRead + months[k].cacheWrite, output_tokens: months[k].output, estimated_usd: +costOf(months[k]).toFixed(3) };
  });
  return {
    recorded_since: all.since || null, requests: total.requests,
    input_tokens: total.input + total.cacheRead + total.cacheWrite, output_tokens: total.output,
    total_tokens: total.input + total.cacheRead + total.cacheWrite + total.output,
    estimated_usd: +costOf(total).toFixed(3), by_month,
    note: "이 기기의 플래너 채팅에서 쓴 양만 기록한 것이며 요금은 추정치. 정확한 청구액은 Anthropic Console 에서 확인.",
  };
}
async function countingFetch(url, init) {
  const res = await fetch(url, init);
  try {
    if (res.ok && String(url).includes("/v1/messages")) {
      const body = await res.clone().json();
      if (body?.usage) addUsage(body.usage);
    }
  } catch { /* 응답을 못 읽어도 대화는 계속한다 */ }
  return res;
}

async function send() {
  const input = $("chat-input");
  const text = input.value.trim();
  if (!text || busy) return;
  if (!navigator.onLine) { refreshChat(); return; }
  busy = true; $("chat-send").disabled = true;
  input.value = "";
  addMsg("user", text);
  history.push({ role: "user", content: text });
  const wait = addMsg("note", "Claude가 답하는 중…");
  try {
    sdk ||= await import("./vendor/anthropic.js");
    const client = new sdk.Anthropic({ apiKey: getKey(), dangerouslyAllowBrowser: true, fetch: countingFetch });
    const runner = client.beta.messages.toolRunner({
      model: MODEL,
      max_tokens: 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      max_iterations: 12,
      system: systemPrompt(),
      tools: buildTools(sdk.betaTool),
      messages: history.slice(-20),
    });
    const final = await runner.runUntilDone();
    wait.remove();
    const reply = final.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    if (final.stop_reason === "refusal") {
      addMsg("err", "Claude가 이 요청에는 답하지 않았습니다. 다르게 말해 보세요.");
      history.pop();
    } else {
      const shown = reply || "(반영했습니다.)";
      addMsg("bot", shown);
      history.push({ role: "assistant", content: shown });
      if (final.stop_reason === "max_tokens") addMsg("note", "답이 길어서 중간에 끊겼습니다.");
    }
  } catch (err) {
    wait.remove();
    history.pop();
    const A = sdk?.Anthropic;
    let msg;
    if (A && err instanceof A.AuthenticationError) msg = "API 키가 올바르지 않습니다. 설정에서 키를 지우고 다시 입력하세요.";
    else if (A && err instanceof A.PermissionDeniedError) msg = "이 API 키로는 이 모델을 쓸 수 없습니다. Anthropic Console에서 키 권한을 확인하세요.";
    else if (A && err instanceof A.RateLimitError) msg = "요청이 너무 많습니다. 잠시 뒤에 다시 보내세요.";
    else if (A && err instanceof A.APIConnectionError) msg = "Anthropic에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 보내세요.";
    else if (A && err instanceof A.APIError) msg = `Anthropic에서 오류를 돌려보냈습니다 (${err.status ?? "?"}). ${err.message}`;
    else msg = "보내지 못했습니다. " + (err?.message || "");
    addMsg("err", msg);
    input.value = text;
  } finally {
    busy = false; $("chat-send").disabled = false;
    onDataChange();
  }
}
