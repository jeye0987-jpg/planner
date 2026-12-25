// 비공개 GitHub 저장소와 일정 데이터를 맞춘다.
// 이 기기의 데이터, 저장소의 data.json, 마지막으로 맞췄던 상태(base) 셋을 비교해 양쪽의 변경을 합친다.
// 토큰은 이 기기의 localStorage 에만 둔다.
import { ruleDatesInMonth } from "./rules.js";

const CFG_KEY = "planner.sync.v1";   // { token, repo }
const BASE_KEY = "planner.sync.base"; // 마지막으로 맞춘 { events, rules, goals }
const FILE = "data.json";
const KINDS = ["events", "rules", "goals"];
const pad = (n) => String(n).padStart(2, "0");

/* ---------- 순수 함수: 합치기와 다가오는 일정 ---------- */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ruleSig = (r) => JSON.stringify([r.title, r.type, r.weekday, r.nth, r.day, r.month, r.base, r.interval, r.countBase, r.anniversary, r.weekend, r.time, r.start, r.end]);

function mergeList(base, local, remote) {
  const b = new Map(base.map((x) => [x.id, x])), r = new Map(remote.map((x) => [x.id, x])), seen = new Set(), out = [];
  for (const l of local) {
    seen.add(l.id);
    const bi = b.get(l.id), ri = r.get(l.id);
    if (!ri) { if (!bi || !same(l, bi)) out.push(l); continue; } // 저쪽에서 지웠으면 지운다. 이쪽에서 고쳤으면 남긴다
    if (same(l, ri) || (bi && same(ri, bi))) out.push(l);        // 이쪽만 바뀜
    else if (bi && same(l, bi)) out.push(ri);                    // 저쪽만 바뀜
    else out.push((ri.updatedAt || "") > (l.updatedAt || "") ? ri : l); // 둘 다 바뀌면 나중에 고친 쪽
  }
  for (const ri of remote) {
    if (seen.has(ri.id)) continue;
    const bi = b.get(ri.id);
    if (!bi || !same(ri, bi)) out.push(ri); // 이쪽에서 지운 것은 되살리지 않는다. 저쪽에서 고쳤으면 남긴다
  }
  return out;
}

export function mergeData(base, local, remote) {
  const out = {};
  for (const k of KINDS) out[k] = mergeList(base?.[k] || [], local[k] || [], remote?.[k] || []);
  // 같은 내용의 규칙이 양쪽에서 따로 만들어졌으면 하나만 남긴다.
  const sigs = new Set();
  out.rules = out.rules.filter((r) => { const s = ruleSig(r); if (sigs.has(s)) return false; sigs.add(s); return true; });
  return out;
}

const core = (d) => JSON.stringify(KINDS.map((k) => [...(d?.[k] || [])].sort((a, b) => (a.id < b.id ? -1 : 1))));

// 알람을 보낼 시각(그 지역 시각, "YYYY-MM-DDTHH:MM"). 알람이 없으면 null.
// 알람 시각을 직접 정했으면 그 시각, 아니면 알림을 켠 일정의 시작 시각에서 notifyMinutesBefore 분 전.
function alarmAt(date, time, alarm, notify, before) {
  if (alarm) return `${date}T${alarm}`;
  if (!notify || !time) return null;
  const [y, m, d] = date.split("-").map(Number), [hh, mm] = time.split(":").map(Number);
  const t = new Date(y, m - 1, d, hh, mm - (before || 0));
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

// 오늘부터 days 일 동안의 일정을 날짜순으로 펼친다. 알림을 보내는 쪽은 반복 규칙을 직접 계산하지 않고 이 목록만 읽으면 된다.
export function buildUpcoming(data, from = new Date(), days = 366) {
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const start = ymd(from), end = ymd(new Date(from.getFullYear(), from.getMonth(), from.getDate() + days));
  const out = data.events.filter((e) => e.date >= start && e.date <= end)
    .map((e) => ({ date: e.date, time: e.time, title: e.title, alarmAt: alarmAt(e.date, e.time, e.alarm, e.notify, e.notifyMinutesBefore), notify: e.notify, notifyMinutesBefore: e.notifyMinutesBefore, done: e.done, memo: e.memo, id: e.id }));
  for (let y = from.getFullYear(), m = from.getMonth(), i = 0; i <= days / 28 + 1; i++, m++) {
    if (m > 11) { m = 0; y++; }
    for (const r of data.rules) for (const o of ruleDatesInMonth(r, y, m)) {
      if (o.date < start || o.date > end) continue;
      out.push({ date: o.date, time: r.time, title: o.title, alarmAt: alarmAt(o.date, r.time, r.alarm, r.notify, r.notifyMinutesBefore), notify: r.notify, notifyMinutesBefore: r.notifyMinutesBefore, done: !!r.done[o.date], memo: r.memo, ruleId: r.id });
    }
  }
  return out.sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
}

/* ---------- 설정 ---------- */
function cfg() { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || {}; } catch { return {}; } }
function defaultRepo() {
  const m = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
  return m ? `${m[1]}/planner-data` : "";
}
export const syncEnabled = () => !!cfg().token;

/* ---------- GitHub ---------- */
const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
function b64encode(text) {
  const bytes = new TextEncoder().encode(text); let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
class SyncError extends Error {}
async function gh(method, body) {
  const { token, repo } = cfg();
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${repo}/contents/${FILE}${method === "GET" ? "?t=" + Date.now() : ""}`, {
      method, cache: "no-store",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new SyncError("인터넷 연결을 확인하세요."); }
  if (res.status === 401) throw new SyncError("토큰이 맞지 않거나 만료됐습니다. 새 토큰을 넣어 주세요.");
  if (res.status === 403) throw new SyncError("토큰에 이 저장소의 Contents 읽기·쓰기 권한이 없습니다.");
  return res;
}

/* ---------- 동기화 ---------- */
let store, onChange, onStatus, running = false, again = false, applying = false, timer = null;
let status = { state: "off", text: "" };
function setStatus(state, text) { status = { state, text }; onStatus?.(status); }

export async function syncNow() {
  if (!syncEnabled()) return setStatus("off", "");
  if (!cfg().repo) return setStatus("error", "저장소 이름이 비어 있습니다.");
  if (!navigator.onLine) return setStatus("wait", "오프라인입니다. 연결되면 자동으로 맞춥니다.");
  if (running) { again = true; return; }
  running = true; setStatus("busy", "동기화 중…");
  try {
    for (let attempt = 0; ; attempt++) {
      const res = await gh("GET");
      let remote = null, sha;
      if (res.ok) {
        const j = await res.json(); sha = j.sha;
        try { remote = JSON.parse(b64decode(j.content)); } catch { throw new SyncError("저장소의 data.json 을 읽을 수 없습니다. 형식이 깨졌는지 확인하세요."); }
      } else if (res.status !== 404) throw new SyncError(`저장소 응답 오류 (${res.status})`);

      // 여기부터 화면 반영까지는 기다림 없이 한 번에 한다. 그래야 그사이의 입력을 잃지 않는다.
      let base = null;
      try { base = JSON.parse(localStorage.getItem(BASE_KEY)); } catch { /* 처음 맞추는 것으로 본다 */ }
      const merged = mergeData(base, store.data, remote);
      if (core(merged) !== core(store.data)) {
        applying = true;
        try { store.replace({ ...merged, updatedAt: store.data.updatedAt }); } finally { applying = false; }
        onChange?.();
      }
      const local = { events: store.data.events, rules: store.data.rules, goals: store.data.goals };
      // 저장소의 펼친 목록이 지금 데이터와 다르면 다시 올린다. 저장소에서 직접 고친 일정이나 날짜가 넘어간 경우가 여기에 해당한다.
      const now = new Date(), upcoming = buildUpcoming(store.data, now);
      const stale = JSON.stringify(upcoming) !== JSON.stringify(remote?.upcoming);
      if (!remote || core(local) !== core(remote) || stale) {
        const file = { schema: 1, updatedAt: now.toISOString(), ...local, upcomingFrom: now.toISOString(), upcoming };
        const put = await gh("PUT", { message: "플래너 동기화", content: b64encode(JSON.stringify(file, null, 1) + "\n"), sha });
        if ((put.status === 409 || put.status === 422) && attempt < 2) continue; // 그사이 저장소가 바뀌었다. 다시 읽고 합친다
        if (put.status === 404) throw new SyncError("저장소를 찾을 수 없습니다. 저장소 이름과 토큰의 저장소 선택을 확인하세요.");
        if (!put.ok) throw new SyncError(`저장하지 못했습니다 (${put.status})`);
      }
      localStorage.setItem(BASE_KEY, JSON.stringify(local));
      break;
    }
    const t = new Date();
    setStatus("ok", `동기화됨 · ${pad(t.getHours())}:${pad(t.getMinutes())}`);
  } catch (err) {
    setStatus("error", err instanceof SyncError ? err.message : "동기화하지 못했습니다. (" + err.message + ")");
  } finally {
    running = false;
    if (again) { again = false; schedule(); }
  }
}
function schedule() { clearTimeout(timer); timer = setTimeout(syncNow, 2500); }

export function initSync(opts) {
  store = opts.store; onChange = opts.onChange; onStatus = opts.onStatus;
  store.onSave = () => { if (!applying && syncEnabled()) schedule(); };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) syncNow(); });
  window.addEventListener("online", syncNow);
  setInterval(() => { if (!document.hidden) syncNow(); }, 5 * 60 * 1000);
  syncNow();
}
export function connectSync(token, repo) {
  localStorage.setItem(CFG_KEY, JSON.stringify({ token: token.trim(), repo: (repo || defaultRepo()).trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") }));
  return syncNow();
}
export function disconnectSync() {
  localStorage.removeItem(CFG_KEY); localStorage.removeItem(BASE_KEY);
  setStatus("off", "");
}
export const syncInfo = () => ({ enabled: syncEnabled(), repo: cfg().repo || defaultRepo(), status });
