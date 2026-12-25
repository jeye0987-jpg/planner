// 개인 플래너: 캘린더, 목표, 저장소. 채팅은 chat.js 가 맡는다.
import { initChat, refreshChat } from "./chat.js";
import { initLock } from "./lock.js";
import { normRule, ruleDatesInMonth, describeRule, lunarToSolar } from "./rules.js";

const STORE_KEY = "planner.data.v1";
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];

/* ---------- 저장소 ---------- */
export const store = {
  data: { schema: 1, updatedAt: null, events: [], rules: [], goals: [] },
  _occ: new Map(), // 달별 반복 일정 계산 결과. 저장할 때마다 비운다
  load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) this.replace(JSON.parse(raw), false);
    } catch { /* 저장소를 못 읽으면 빈 상태로 시작한다 */ }
  },
  replace(obj, save = true) {
    if (!obj || !Array.isArray(obj.events)) throw new Error("events 배열이 없습니다");
    this.data = { schema: 1, updatedAt: obj.updatedAt || null, events: obj.events.map(normEvent).filter(Boolean), rules: (obj.rules || []).map((r) => normRule(r, uid)).filter(Boolean), goals: (obj.goals || []).filter((g) => g && g.text) };
    this._occ.clear();
    if (save) this.save();
  },
  save() {
    this._occ.clear();
    this.data.updatedAt = new Date().toISOString();
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.data)); } catch { /* 저장 실패는 화면 동작을 막지 않는다 */ }
  },
  addEvent(fields) {
    const e = normEvent({ id: uid(), createdAt: new Date().toISOString(), ...fields });
    if (!e) throw new Error("제목과 날짜(YYYY-MM-DD)가 필요합니다");
    this.data.events.push(e); this.save(); return e;
  },
  updateEvent(id, fields) {
    const i = this.data.events.findIndex((e) => e.id === id);
    if (i < 0) return null;
    const e = normEvent({ ...this.data.events[i], ...fields, id, updatedAt: new Date().toISOString() });
    if (!e) throw new Error("제목과 날짜(YYYY-MM-DD)가 필요합니다");
    this.data.events[i] = e; this.save(); return e;
  },
  removeEvent(id) {
    const n = this.data.events.length;
    this.data.events = this.data.events.filter((e) => e.id !== id);
    if (this.data.events.length !== n) { this.save(); return true; }
    return false;
  },
  addRule(fields) {
    const r = normRule({ ...fields, id: uid(), createdAt: new Date().toISOString() }, uid);
    if (!r) throw new Error("규칙의 제목, 종류, 종류에 맞는 값이 필요합니다");
    this.data.rules.push(r); this.save(); return r;
  },
  updateRule(id, fields) {
    const i = this.data.rules.findIndex((r) => r.id === id);
    if (i < 0) return null;
    const r = normRule({ ...this.data.rules[i], ...fields, id, updatedAt: new Date().toISOString() }, uid);
    if (!r) throw new Error("규칙의 제목, 종류, 종류에 맞는 값이 필요합니다");
    this.data.rules[i] = r; this.save(); return r;
  },
  removeRule(id) {
    const n = this.data.rules.length;
    this.data.rules = this.data.rules.filter((r) => r.id !== id);
    if (this.data.rules.length !== n) { this.save(); return true; }
    return false;
  },
  // 그 달에 해당하는 반복 일정을 날짜별로 묶어 돌려준다.
  ruleItems(year, month) {
    const key = `${year}-${month}`;
    if (this._occ.has(key)) return this._occ.get(key);
    const byDate = new Map();
    for (const r of this.data.rules) for (const o of ruleDatesInMonth(r, year, month)) {
      if (!byDate.has(o.date)) byDate.set(o.date, []);
      byDate.get(o.date).push({
        id: `r:${r.id}:${o.date}`, ruleId: r.id, isRule: true, ruleText: describeRule(r), title: o.title, date: o.date, time: r.time,
        done: !!r.done[o.date], order: r.order, notify: r.notify, notifyMinutesBefore: r.notifyMinutesBefore, source: r.source, createdAt: r.createdAt,
      });
    }
    this._occ.set(key, byDate);
    return byDate;
  },
  // 하루의 일정: 직접 넣은 일정과 반복 규칙에서 계산된 일정을 합친다.
  eventsOn(date) {
    const [y, m] = date.split("-").map(Number);
    return this.data.events.filter((e) => e.date === date).concat(this.ruleItems(y, m - 1).get(date) || [])
      .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || (a.time || "99:99").localeCompare(b.time || "99:99") || a.createdAt.localeCompare(b.createdAt));
  },
  // 하루 안의 순서를 화면에 보이는 id 순서대로 저장한다.
  reorderEvents(ids) {
    ids.forEach((id, i) => {
      const e = id.startsWith("r:") ? this.data.rules.find((x) => x.id === id.split(":")[1]) : this.data.events.find((x) => x.id === id);
      if (e) e.order = i;
    });
    this.save();
  },
};

function normEvent(e) {
  if (!e || typeof e.title !== "string" || !e.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || "")) return null;
  const time = /^\d{2}:\d{2}$/.test(e.time || "") ? e.time : null;
  const now = new Date().toISOString();
  return {
    id: e.id || uid(),
    title: e.title.trim().slice(0, 200),
    date: e.date,
    time,
    done: !!e.done,
    order: Number.isFinite(e.order) ? e.order : null,
    notify: !!e.notify,
    notifyMinutesBefore: Number.isFinite(+e.notifyMinutesBefore) ? Math.max(0, Math.round(+e.notifyMinutesBefore)) : 0,
    memo: typeof e.memo === "string" ? e.memo.slice(0, 1000) : "",
    source: e.source === "claude" ? "claude" : "user",
    createdAt: e.createdAt || now,
    updatedAt: e.updatedAt || e.createdAt || now,
  };
}

/* ---------- 공휴일 ---------- */
let HOL = null;
const holCache = new Map();
async function loadHolidays() {
  try { HOL = await (await fetch("holidays.json")).json(); } catch { HOL = null; }
  holCache.clear();
}
// 한 해의 { "YYYY-MM-DD": { names: [], holiday: bool } } 를 만든다.
export function yearMarks(year) {
  if (holCache.has(year)) return holCache.get(year);
  const marks = {};
  const put = (date, name, holiday) => {
    const m = (marks[date] ||= { names: [], holiday: false });
    if (!m.names.includes(name)) m.names.push(name);
    if (holiday) m.holiday = true;
  };
  if (HOL) {
    const groups = [];
    for (const f of HOL.fixed) {
      if ((f.from && year < f.from) || (f.until && year > f.until)) continue;
      groups.push({ days: [`${year}-${f.md}`], name: f.name, rule: f.sub });
    }
    // 표에 없는 해의 설날·부처님오신날·추석은 음력 달력으로 계산한다.
    let lunar = HOL.lunar[year];
    if (!lunar) {
      const s = lunarToSolar(year, 1, 1)[0], b = lunarToSolar(year, 4, 8)[0], c = lunarToSolar(year, 8, 15)[0];
      if (s && b && c) lunar = { seollal: s, buddha: b, chuseok: c };
    }
    if (lunar) {
      const three = (mid, names) => [-1, 0, 1].map((o) => ymd(addDays(parse(mid), o))).map((d, i) => ({ d, n: names[i] }));
      const s = three(lunar.seollal, ["설날 연휴", "설날", "설날 연휴"]);
      const c = three(lunar.chuseok, ["추석 연휴", "추석", "추석 연휴"]);
      groups.push({ days: s.map((x) => x.d), names: s.map((x) => x.n), rule: "sunday" });
      groups.push({ days: c.map((x) => x.d), names: c.map((x) => x.n), rule: "sunday" });
      groups.push({ days: [lunar.buddha], name: "부처님오신날", rule: "weekend" });
    }
    groups.sort((a, b) => a.days[0].localeCompare(b.days[0]));
    const owner = {};
    groups.forEach((g, gi) => g.days.forEach((d, i) => {
      put(d, g.names ? g.names[i] : g.name, true);
      (owner[d] ||= []).push(gi);
    }));
    for (const x of HOL.extra) if (x.date.startsWith(year + "-")) put(x.date, x.name, true);
    // 대체공휴일: 주말(설·추석은 일요일)과 겹치거나 다른 공휴일과 겹치면 다음 평일을 쉰다.
    groups.forEach((g, gi) => {
      if (g.rule === "none") return;
      const hit = g.days.some((d) => {
        const dow = parse(d).getDay();
        const weekend = g.rule === "weekend" ? dow === 0 || dow === 6 : dow === 0;
        return weekend || owner[d].some((o) => o < gi);
      });
      if (!hit) return;
      let d = addDays(parse(g.days[g.days.length - 1]), 1);
      while (d.getDay() === 0 || d.getDay() === 6 || marks[ymd(d)]?.holiday) d = addDays(d, 1);
      put(ymd(d), "대체공휴일", true);
    });
    for (const r of HOL.remove || []) delete marks[r];
    for (const s of HOL.special) {
      if ((s.from && year < s.from) || (s.until && year > s.until)) continue;
      put(`${year}-${s.md}`, s.name, false);
    }
  }
  holCache.set(year, marks);
  return marks;
}
const markOf = (date) => yearMarks(+date.slice(0, 4))[date];

/* ---------- 캘린더 ---------- */
const today = () => ymd(new Date());
let cur = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
const monthsEl = $("months");

function renderMonth(el, first) {
  el.textContent = "";
  const y = first.getFullYear(), m = first.getMonth();
  const lead = (first.getDay() + 6) % 7; // 월요일 시작
  const days = new Date(y, m + 1, 0).getDate();
  const cells = Math.ceil((lead + days) / 7) * 7;
  const t = today();
  const maxChips = cells > 35 ? 2 : 3;
  for (let i = 0; i < cells; i++) {
    const d = new Date(y, m, 1 - lead + i);
    const key = ymd(d);
    const mark = markOf(key);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "day";
    btn.dataset.date = key;
    if (d.getMonth() !== m) btn.classList.add("out");
    if (d.getDay() === 6) btn.classList.add("sat");
    if (d.getDay() === 0) btn.classList.add("sun");
    if (mark?.holiday) btn.classList.add("hol");
    if (key === t) btn.classList.add("today");
    const num = document.createElement("span");
    num.className = "num"; num.textContent = d.getDate();
    btn.append(num);
    if (mark) {
      const tag = document.createElement("span");
      tag.className = "tag" + (mark.holiday ? " hol" : "");
      tag.textContent = mark.names[0];
      btn.append(tag);
    }
    const evs = store.eventsOn(key);
    const room = mark ? maxChips - 1 : maxChips;
    evs.slice(0, evs.length > room ? room - 1 : room).forEach((e) => {
      const c = document.createElement("span");
      c.className = "chip" + (e.done ? " done" : "");
      c.textContent = e.title;
      btn.append(c);
    });
    if (evs.length > room) {
      const more = document.createElement("span");
      more.className = "more"; more.textContent = `+${evs.length - (room - 1)}`;
      btn.append(more);
    }
    btn.setAttribute("aria-label", `${d.getMonth() + 1}월 ${d.getDate()}일${mark ? ", " + mark.names.join(", ") : ""}${evs.length ? `, 일정 ${evs.length}개` : ""}`);
    el.append(btn);
  }
}

function setTitle(offset = 0) {
  const d = new Date(cur.getFullYear(), cur.getMonth() + offset, 1);
  $("cal-title").textContent = d.getFullYear() === new Date().getFullYear() ? `${d.getMonth() + 1}월` : `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
}
export function renderCalendar() {
  const y = cur.getFullYear(), m = cur.getMonth();
  setTitle();
  [...monthsEl.children].forEach((el, i) => renderMonth(el, new Date(y, m + i - 1, 1)));
  centerMonths();
}
function centerMonths() {
  const prev = monthsEl.style.scrollBehavior;
  monthsEl.style.scrollBehavior = "auto";
  monthsEl.scrollLeft = monthsEl.clientWidth;
  monthsEl.style.scrollBehavior = prev;
}
// 한 달 넘길 때는 세 칸을 다시 그리지 않고, 밀려난 칸 하나만 반대편으로 옮겨 새 달을 그린다.
function shiftMonth(n) {
  cur = new Date(cur.getFullYear(), cur.getMonth() + n, 1);
  const y = cur.getFullYear(), m = cur.getMonth(), ps = [...monthsEl.children];
  if (n === 1) { monthsEl.append(ps[0]); renderMonth(ps[0], new Date(y, m + 1, 1)); }
  else if (n === -1) { monthsEl.prepend(ps[2]); renderMonth(ps[2], new Date(y, m - 1, 1)); }
  else { renderCalendar(); return; }
  setTitle();
  centerMonths();
}

let scrollTimer = null;
monthsEl.addEventListener("scroll", () => {
  const w = monthsEl.clientWidth;
  if (!w) return;
  const x = monthsEl.scrollLeft, idx = Math.round(x / w);
  clearTimeout(scrollTimer);
  setTitle(idx - 1); // 넘기는 도중에도 제목이 먼저 바뀐다
  if (idx === 1) return;
  if (Math.abs(x - idx * w) < 1) { shiftMonth(idx - 1); return; } // 다 넘어갔으면 기다리지 않는다
  scrollTimer = setTimeout(() => {
    const i = Math.round(monthsEl.scrollLeft / monthsEl.clientWidth);
    if (i !== 1) shiftMonth(i - 1);
  }, 40);
});
monthsEl.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") slide(-1);
  if (e.key === "ArrowRight") slide(1);
});
function slide(n) { monthsEl.scrollTo({ left: monthsEl.clientWidth * (1 + n), behavior: "smooth" }); }
monthsEl.addEventListener("click", (e) => {
  const day = e.target.closest(".day");
  if (day) openSheet(day.dataset.date);
});
let pickYear = cur.getFullYear();
function renderPicker() {
  $("picker-year").textContent = `${pickYear}년`;
  const grid = $("picker-grid"), now = new Date();
  grid.textContent = "";
  for (let m = 0; m < 12; m++) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = `${m + 1}월`; b.dataset.month = m;
    if (pickYear === cur.getFullYear() && m === cur.getMonth()) b.setAttribute("aria-current", "true");
    if (pickYear === now.getFullYear() && m === now.getMonth()) b.classList.add("now");
    grid.append(b);
  }
}
$("cal-title-btn").addEventListener("click", () => {
  pickYear = cur.getFullYear(); renderPicker();
  $("backdrop").hidden = false; $("picker").hidden = false;
});
$("picker-prev").addEventListener("click", () => { pickYear--; renderPicker(); });
$("picker-next").addEventListener("click", () => { pickYear++; renderPicker(); });
$("picker-grid").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-month]");
  if (!b) return;
  cur = new Date(pickYear, +b.dataset.month, 1);
  closeSheets(); renderCalendar();
});
$("picker-close").addEventListener("click", () => closeSheets());
$("cal-today").addEventListener("click", () => { const n = new Date(); cur = new Date(n.getFullYear(), n.getMonth(), 1); renderCalendar(); });
window.addEventListener("resize", centerMonths);

/* ---------- 날짜 상세 시트 ---------- */
let sheetDate = null, editId = null;
function dday(date) {
  const diff = Math.round((parse(date) - parse(today())) / 86400000);
  return diff === 0 ? "오늘" : diff > 0 ? `D - ${diff}` : `D + ${-diff}`;
}
function openSheet(date) {
  sheetDate = date;
  showPane(false);
  renderSheet();
  $("backdrop").hidden = false; $("sheet").hidden = false;
}
function closeSheets() {
  $("backdrop").hidden = true; $("sheet").hidden = true; $("settings").hidden = true; $("picker").hidden = true; $("rules").hidden = true;
  sheetDate = null; editId = null;
}
function showPane(edit) { $("sheet-list-pane").hidden = edit; $("edit-pane").hidden = !edit; }
function metaOf(e) {
  const parts = [e.time || "할 일"];
  if (e.notify) parts.push(e.notifyMinutesBefore ? `알림 ${beforeText(e.notifyMinutesBefore)}` : "알림 정시");
  if (e.isRule) parts.push(`반복: ${e.ruleText}`);
  if (e.source === "claude") parts.push("Claude가 추가");
  return parts.join(" · ");
}
function beforeText(min) { return min >= 1440 ? `${Math.round(min / 1440)}일 전` : min >= 60 ? `${Math.round(min / 60)}시간 전` : `${min}분 전`; }
function renderSheet() {
  const d = parse(sheetDate), mark = markOf(sheetDate);
  $("sheet-date").textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})`;
  $("sheet-sub").textContent = [dday(sheetDate), ...(mark ? mark.names : [])].join(" · ");
  const ul = $("sheet-list");
  ul.textContent = "";
  const evs = store.eventsOn(sheetDate);
  if (!evs.length) {
    const p = document.createElement("li");
    p.className = "empty"; p.style.cssText = "background:none;border:0;min-height:0";
    p.textContent = "아직 일정이 없습니다.";
    ul.append(p);
  }
  for (const e of evs) ul.append(itemRow(e.isRule ? {
    id: e.id, title: e.title, meta: metaOf(e), done: e.done,
    onToggle: () => { // 반복 일정의 완료는 날짜마다 따로 기록한다
      const r = store.data.rules.find((x) => x.id === e.ruleId);
      if (r) { if (r.done[e.date]) delete r.done[e.date]; else r.done[e.date] = true; store.save(); }
      renderSheet(); renderCalendar();
    },
    onOpen: () => { closeSheets(); openRules(e.ruleId); },
    onDelete: () => { // 이 날 하루만 건너뛴다. 규칙은 남는다
      const r = store.data.rules.find((x) => x.id === e.ruleId);
      if (r) { r.skip.push(e.date); store.save(); }
      renderSheet(); renderCalendar();
    },
  } : {
    id: e.id, title: e.title, meta: metaOf(e), done: e.done,
    onToggle: () => { store.updateEvent(e.id, { done: !e.done }); renderSheet(); renderCalendar(); },
    onOpen: () => openEdit(e.id),
    onDelete: () => { store.removeEvent(e.id); renderSheet(); renderCalendar(); },
  }));
}
function itemRow({ id, title, meta, done, onToggle, onOpen, onDelete }) {
  const li = document.createElement("li");
  if (done) li.classList.add("done");
  li.dataset.id = id;
  const row = document.createElement("div");
  row.className = "row";
  const grip = document.createElement("button");
  grip.type = "button"; grip.className = "grip"; grip.setAttribute("aria-label", `${title} 순서 바꾸기. 위아래로 끌거나 화살표 키를 누르세요`);
  for (let i = 0; i < 6; i++) grip.append(document.createElement("i"));
  const body = document.createElement(onOpen ? "button" : "div");
  if (onOpen) { body.type = "button"; body.addEventListener("click", onOpen); }
  body.className = "body";
  const t = document.createElement("span"); t.className = "title"; t.textContent = title;
  body.append(t);
  if (meta) { const s = document.createElement("span"); s.className = "meta"; s.textContent = meta; body.append(s); }
  const c = document.createElement("button");
  c.type = "button"; c.className = "check"; c.setAttribute("aria-label", `${title}, ${done ? "완료됨" : "완료 표시"}`);
  c.append(document.createElement("i"));
  c.addEventListener("click", onToggle);
  row.append(grip, body, c);
  li.append(row);
  if (onDelete) { // 줄을 왼쪽으로 밀면 나타나는 삭제 버튼
    const x = document.createElement("button");
    x.type = "button"; x.className = "swipe-del"; x.textContent = "삭제"; x.setAttribute("aria-label", `${title} 삭제`);
    x.addEventListener("click", onDelete);
    li.append(x);
  }
  return li;
}
$("sheet-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const v = $("sheet-input").value.trim();
  if (!v || !sheetDate) return;
  store.addEvent({ title: v, date: sheetDate });
  $("sheet-input").value = "";
  renderSheet(); renderCalendar();
});
function openEdit(id) {
  const e = store.data.events.find((x) => x.id === id);
  if (!e) return;
  editId = id;
  $("edit-title").value = e.title; $("edit-date").value = e.date; $("edit-time").value = e.time || "";
  $("edit-notify").checked = e.notify; $("edit-before").value = String(e.notifyMinutesBefore);
  if ($("edit-before").value !== String(e.notifyMinutesBefore)) $("edit-before").value = "0";
  $("edit-memo").value = e.memo;
  $("edit-before-wrap").hidden = !e.notify;
  showPane(true);
}
$("edit-notify").addEventListener("change", () => { $("edit-before-wrap").hidden = !$("edit-notify").checked; });
$("edit-back").addEventListener("click", () => showPane(false));
$("edit-pane").addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (!editId) return;
  const date = $("edit-date").value;
  store.updateEvent(editId, {
    title: $("edit-title").value, date, time: $("edit-time").value || null,
    notify: $("edit-notify").checked, notifyMinutesBefore: +$("edit-before").value, memo: $("edit-memo").value,
  });
  sheetDate = date; showPane(false); renderSheet(); renderCalendar();
});
$("edit-delete").addEventListener("click", () => {
  if (editId) store.removeEvent(editId);
  showPane(false); renderSheet(); renderCalendar();
});
$("sheet-close").addEventListener("click", closeSheets);
$("backdrop").addEventListener("click", closeSheets);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheets(); });

/* ---------- 반복 규칙 ---------- */
let ruleEditId = null; // null 이면 새 규칙
function openRules(editId) {
  $("backdrop").hidden = false; $("rules").hidden = false;
  if (editId) openRuleEdit(editId); else { showRulePane(false); renderRules(); }
}
function showRulePane(edit) { $("rule-list-pane").hidden = edit; $("rule-form").hidden = !edit; }
function renderRules() {
  const ul = $("rule-list");
  ul.textContent = "";
  if (!store.data.rules.length) {
    const li = document.createElement("li");
    li.className = "empty"; li.style.cssText = "background:none;border:0;min-height:0";
    li.textContent = "아직 반복 규칙이 없습니다. 예: 매달 말일 월세날";
    ul.append(li);
  }
  for (const r of store.data.rules) {
    const li = document.createElement("li");
    const row = document.createElement("div"); row.className = "row"; row.style.paddingLeft = "12px";
    const body = document.createElement("button"); body.type = "button"; body.className = "body";
    const t = document.createElement("span"); t.className = "title"; t.textContent = r.title;
    const m = document.createElement("span"); m.className = "meta";
    m.textContent = describeRule(r) + (r.notify ? " · 알림" : "") + (r.skip.length ? ` · 건너뛴 날 ${r.skip.length}개` : "");
    body.append(t, m); body.addEventListener("click", () => openRuleEdit(r.id));
    row.append(body);
    const x = document.createElement("button"); x.type = "button"; x.className = "swipe-del"; x.textContent = "삭제"; x.setAttribute("aria-label", `${r.title} 규칙 삭제`);
    x.addEventListener("click", () => { store.removeRule(r.id); renderRules(); renderCalendar(); });
    li.append(row, x); ul.append(li);
  }
}
function syncRuleFields() {
  const type = $("rule-type").value;
  document.querySelectorAll("#rule-form [data-for]").forEach((el) => { el.hidden = !el.dataset.for.split(" ").includes(type); });
  $("rule-before-wrap").hidden = !$("rule-notify").checked;
}
function openRuleEdit(id) {
  const r = id ? store.data.rules.find((x) => x.id === id) : null;
  ruleEditId = r ? r.id : null;
  const now = new Date();
  $("rule-form-title").textContent = r ? "규칙 수정" : "새 규칙";
  $("rule-title").value = r?.title || "";
  $("rule-type").value = r?.type || "monthly_last";
  $("rule-weekday").value = String(r?.weekday ?? 1);
  $("rule-nth").value = String(r?.nth ?? 1);
  $("rule-day").value = r?.day ?? now.getDate();
  $("rule-month").value = r?.month ?? now.getMonth() + 1;
  $("rule-base").value = r?.base || today();
  $("rule-interval").value = r?.interval ?? 100;
  $("rule-countbase").checked = r ? r.countBase !== false : true;
  $("rule-anniv").checked = !!r?.anniversary;
  $("rule-start").value = r?.start || ""; $("rule-end").value = r?.end || "";
  $("rule-time").value = r?.time || "";
  $("rule-notify").checked = !!r?.notify;
  $("rule-before").value = String(r?.notifyMinutesBefore ?? 0);
  if ($("rule-before").value !== String(r?.notifyMinutesBefore ?? 0)) $("rule-before").value = "0";
  $("rule-memo").value = r?.memo || "";
  $("rule-skip-wrap").hidden = !r?.skip.length;
  $("rule-skip-text").textContent = r?.skip.length ? `건너뛴 날 ${r.skip.length}개: ${r.skip.slice().sort().join(", ")}` : "";
  $("rule-delete").hidden = !r;
  $("rule-msg").textContent = "";
  syncRuleFields(); showRulePane(true);
}
$("rule-type").addEventListener("change", syncRuleFields);
$("rule-notify").addEventListener("change", syncRuleFields);
$("rule-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const f = {
    title: $("rule-title").value, type: $("rule-type").value,
    weekday: +$("rule-weekday").value, nth: +$("rule-nth").value, day: +$("rule-day").value, month: +$("rule-month").value,
    base: $("rule-base").value, interval: +$("rule-interval").value, countBase: $("rule-countbase").checked, anniversary: $("rule-anniv").checked,
    start: $("rule-start").value || null, end: $("rule-end").value || null, time: $("rule-time").value || null,
    notify: $("rule-notify").checked, notifyMinutesBefore: +$("rule-before").value, memo: $("rule-memo").value,
  };
  try {
    if (ruleEditId) store.updateRule(ruleEditId, f); else store.addRule(f);
    showRulePane(false); renderRules(); renderCalendar();
  } catch (err) { $("rule-msg").textContent = "저장하지 못했습니다. " + err.message; }
});
$("rule-delete").addEventListener("click", () => { if (ruleEditId) store.removeRule(ruleEditId); showRulePane(false); renderRules(); renderCalendar(); });
$("rule-skip-clear").addEventListener("click", () => { if (ruleEditId) { store.updateRule(ruleEditId, { skip: [] }); openRuleEdit(ruleEditId); renderCalendar(); } });
$("rule-back").addEventListener("click", () => { showRulePane(false); renderRules(); });
$("rule-new").addEventListener("click", () => openRuleEdit(null));
$("rules-close").addEventListener("click", closeSheets);
$("cal-rules").addEventListener("click", () => openRules());

/* ---------- 끌어서 순서 바꾸기 ---------- */
// 왼쪽 손잡이를 위아래로 끌면 줄이 따라 움직이고, 놓는 순간 onDone(id 배열)을 부른다.
function enableReorder(ul, onDone) {
  let li = null;
  const ids = () => [...ul.querySelectorAll("li[data-id]")].map((x) => x.dataset.id);
  ul.addEventListener("pointerdown", (e) => {
    const grip = e.target.closest(".grip");
    if (!grip) return;
    li = grip.closest("li");
    li.classList.add("dragging");
    grip.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  ul.addEventListener("pointermove", (e) => {
    if (!li) return;
    for (const other of ul.querySelectorAll("li[data-id]")) {
      if (other === li) continue;
      const r = other.getBoundingClientRect();
      if (e.clientY < r.top || e.clientY > r.bottom) continue;
      const before = e.clientY < r.top + r.height / 2;
      if (before && other.previousElementSibling !== li) ul.insertBefore(li, other);
      else if (!before && other.nextElementSibling !== li) ul.insertBefore(li, other.nextElementSibling);
      break;
    }
  });
  const end = () => { if (!li) return; li.classList.remove("dragging"); li = null; onDone(ids()); };
  ul.addEventListener("pointerup", end);
  ul.addEventListener("pointercancel", end);
  ul.addEventListener("keydown", (e) => {
    const grip = e.target.closest?.(".grip");
    if (!grip || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const row = grip.closest("li"), id = row.dataset.id;
    const sib = e.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
    if (!sib?.dataset.id) return;
    ul.insertBefore(row, e.key === "ArrowUp" ? sib : sib.nextElementSibling);
    onDone(ids());
    ul.querySelector(`li[data-id="${CSS.escape(id)}"] .grip`)?.focus();
  });
}
enableReorder($("sheet-list"), (ids) => { store.reorderEvents(ids); renderSheet(); renderCalendar(); });
const reorderGoals = (ids) => {
  ids.forEach((id, i) => { const g = store.data.goals.find((x) => x.id === id); if (g) g.order = i; });
  store.save(); renderGoals();
};
enableReorder($("goal-month-list"), reorderGoals);
enableReorder($("goal-year-list"), reorderGoals);

/* ---------- 목표 ---------- */
let goalMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let goalYear = new Date().getFullYear();
function renderGoals() {
  const mKey = `${goalMonth.getFullYear()}-${pad(goalMonth.getMonth() + 1)}`;
  $("goal-month-label").textContent = `${goalMonth.getFullYear()}년 ${goalMonth.getMonth() + 1}월`;
  $("goal-year-label").textContent = `${goalYear}년`;
  fillGoals($("goal-month-list"), "month", mKey, "이 달의 목표를 적어 보세요.");
  fillGoals($("goal-year-list"), "year", String(goalYear), "올해 이루고 싶은 일을 적어 보세요.");
}
function fillGoals(ul, scope, period, emptyText) {
  ul.textContent = "";
  const items = store.data.goals.filter((g) => g.scope === scope && g.period === period)
    .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.createdAt.localeCompare(b.createdAt));
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "empty"; li.style.cssText = "background:none;border:0;min-height:0";
    li.textContent = emptyText; ul.append(li);
  }
  for (const g of items) ul.append(itemRow({
    id: g.id, title: g.text, done: g.done,
    onToggle: () => { g.done = !g.done; store.save(); renderGoals(); },
    onDelete: () => { store.data.goals = store.data.goals.filter((x) => x.id !== g.id); store.save(); renderGoals(); },
  }));
}
function addGoal(scope, period, input) {
  const v = input.value.trim();
  if (!v) return;
  store.data.goals.push({ id: uid(), scope, period, text: v.slice(0, 200), done: false, createdAt: new Date().toISOString() });
  store.save(); input.value = ""; renderGoals();
}
$("goal-month-form").addEventListener("submit", (e) => { e.preventDefault(); addGoal("month", `${goalMonth.getFullYear()}-${pad(goalMonth.getMonth() + 1)}`, $("goal-month-input")); });
$("goal-year-form").addEventListener("submit", (e) => { e.preventDefault(); addGoal("year", String(goalYear), $("goal-year-input")); });
$("goal-month-prev").addEventListener("click", () => { goalMonth = new Date(goalMonth.getFullYear(), goalMonth.getMonth() - 1, 1); renderGoals(); });
$("goal-month-next").addEventListener("click", () => { goalMonth = new Date(goalMonth.getFullYear(), goalMonth.getMonth() + 1, 1); renderGoals(); });
$("goal-year-prev").addEventListener("click", () => { goalYear--; renderGoals(); });
$("goal-year-next").addEventListener("click", () => { goalYear++; renderGoals(); });

/* ---------- 메뉴 ---------- */
function showTab(name) {
  for (const v of ["goals", "calendar", "chat"]) $("view-" + v).hidden = v !== name;
  document.querySelectorAll(".tabs button").forEach((b) => b.dataset.tab === name ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  if (name === "calendar") renderCalendar();
  if (name === "goals") renderGoals();
  if (name === "chat") refreshChat();
}
document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (b) showTab(b.dataset.tab);
});

/* ---------- 설정: 백업 ---------- */
$("backup-export").addEventListener("click", async () => {
  const text = JSON.stringify(store.data, null, 2);
  $("backup-text").value = text;
  try { await navigator.clipboard.writeText(text); $("backup-msg").textContent = "클립보드에 복사했습니다."; }
  catch { $("backup-msg").textContent = "위 내용을 직접 복사해 보관하세요."; }
});
$("backup-import").addEventListener("click", () => {
  try {
    store.replace(JSON.parse($("backup-text").value));
    $("backup-msg").textContent = `불러왔습니다. 일정 ${store.data.events.length}개, 목표 ${store.data.goals.length}개.`;
    renderCalendar(); renderGoals();
  } catch (err) {
    $("backup-msg").textContent = "불러오지 못했습니다. 내보낸 JSON 전체를 붙여 넣었는지 확인하세요. (" + err.message + ")";
  }
});
$("settings-close").addEventListener("click", closeSheets);

/* ---------- 화면 고정과 키보드 ---------- */
// 시트를 보이는 영역의 가운데에 두기 위해, 키보드가 올라오면 줄어든 높이를 CSS 변수로 넘긴다.
const vv = window.visualViewport;
function syncViewport() {
  if (!vv) return;
  document.documentElement.style.setProperty("--vv-h", vv.height + "px");
  document.documentElement.style.setProperty("--vv-top", vv.offsetTop + "px");
}
if (vv) { vv.addEventListener("resize", syncViewport); vv.addEventListener("scroll", syncViewport); syncViewport(); }

/* ---------- 시작 ---------- */
initLock(); // 잠금이 켜져 있으면 다른 화면보다 먼저 가린다
store.load();
initChat({ store, describeRule, onDataChange: () => { renderCalendar(); renderGoals(); if (!$("rules").hidden) renderRules(); } });
showTab("calendar");
loadHolidays().then(renderCalendar);
document.addEventListener("visibilitychange", () => { if (!document.hidden) renderCalendar(); });

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").catch(() => { /* 지원하지 않는 환경에서는 온라인 전용으로 동작한다 */ });
}
