// Claude 대화창. 인터넷이 연결되어 있고 API 키가 있을 때만 열린다.
// 키는 이 기기의 localStorage 에만 두고, 요청은 브라우저에서 Anthropic API 로 직접 보낸다.
const KEY_STORE = "planner.apiKey";
const MODEL = "claude-opus-5-6";
const $ = (id) => document.getElementById(id);

let store, onDataChange, sdk = null, busy = false;
const history = []; // { role, content } 텍스트만 보관한다

const getKey = () => { try { return localStorage.getItem(KEY_STORE) || ""; } catch { return ""; } };

export function initChat(opts) {
  store = opts.store; onDataChange = opts.onDataChange;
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
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
}
function renderKeyStatus() {
  const k = getKey();
  $("key-status").textContent = k ? `API 키가 이 기기에 저장되어 있습니다 (…${k.slice(-4)}).` : "저장된 API 키가 없습니다.";
  $("key-remove").hidden = !k;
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

function buildTools(betaTool) {
  return [
    betaTool({
      name: "add_events",
      description: "플래너에 일정을 추가한다. 반복 일정은 repeat 로 한 번에 넣는다 (매주: every_days 7, 100일 단위 기념일: every_days 100). 사용자가 일정 추가를 요청했을 때만 호출한다.",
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
                repeat: {
                  type: "object",
                  properties: {
                    every_days: { type: "integer", description: "반복 간격(일)" },
                    count: { type: "integer", description: "첫 날짜를 포함한 총 횟수, 최대 200" },
                  },
                  required: ["every_days", "count"],
                },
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
          const every = Math.max(1, Math.round(+ev.repeat?.every_days || 1));
          const count = ev.repeat ? Math.min(200, Math.max(1, Math.round(+ev.repeat.count || 1))) : 1;
          for (let i = 0; i < count; i++) {
            made.push(store.addEvent({
              title: ev.title, date: shiftDate(ev.date, every * i), time: ev.time || null,
              notify: !!ev.notify, notifyMinutesBefore: ev.notify_minutes_before || 0, memo: ev.memo || "", source: "claude",
            }));
            if (made.length > 400) throw new Error("한 번에 400개까지만 추가할 수 있습니다");
          }
        }
        onDataChange();
        return JSON.stringify({ added: made.length, first: made[0] && brief(made[0]), last: made.length > 1 ? brief(made[made.length - 1]) : undefined });
      },
    }),
    betaTool({
      name: "list_events",
      description: "기간 안의 일정을 날짜순으로 읽는다. 수정이나 삭제 전에 대상의 id 를 확인할 때도 쓴다.",
      inputSchema: {
        type: "object",
        properties: { from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" } },
        required: ["from", "to"],
      },
      run: async (input) => {
        if (!isDate(input?.from) || !isDate(input?.to)) throw new Error("from 과 to 는 YYYY-MM-DD 형식이어야 합니다");
        const rows = store.data.events.filter((e) => e.date >= input.from && e.date <= input.to)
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
  ];
}

function systemPrompt() {
  const now = new Date();
  const wd = ["일", "월", "화", "수", "목", "금", "토"][now.getDay()];
  const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return [
    "당신은 한국어 개인 플래너 앱 안에서 일하는 비서입니다. 사용자의 캘린더 일정을 도구로 읽고, 추가하고, 고치고, 지웁니다.",
    `오늘은 ${d} (${wd}요일)이고, 사용자의 시간대는 ${Intl.DateTimeFormat().resolvedOptions().timeZone} 입니다.`,
    "일정을 바꾸는 요청에는 도구를 써서 실제로 반영한 다음, 무엇을 몇 건 반영했는지 한두 문장으로 알려 주세요. 도구를 쓰지 않고 반영했다고 말하지 마세요.",
    "반복 일정에 끝나는 시점이 없으면 주 단위는 앞으로 12주, 기념일은 5회를 기본으로 넣고 그렇게 했다고 알려 주세요.",
    "날짜가 모호해서 틀린 일정이 들어갈 수 있으면 넣기 전에 한 가지만 물어보세요.",
    "답은 짧은 평문으로 씁니다. 마크다운 기호는 쓰지 않습니다.",
  ].join("\n");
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
    const client = new sdk.Anthropic({ apiKey: getKey(), dangerouslyAllowBrowser: true });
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
