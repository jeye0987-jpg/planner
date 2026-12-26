// 개인 플래너: 캘린더, 목표, 저장소. 채팅은 chat.js 가 맡는다.
import { initChat, refreshChat } from "./chat.js";
import { initLock, isLocked } from "./lock.js";
import { initSync, connectSync, disconnectSync, syncNow, syncInfo } from "./sync.js";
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
    this.onSave?.(); // 동기화가 켜져 있으면 잠시 뒤 저장소에 올린다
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
        done: !!r.done[o.date], order: r.order, alarm: r.alarm, notify: r.notify, notifyMinutesBefore: r.notifyMinutesBefore, source: r.source, createdAt: r.createdAt,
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
    alarm: /^\d{2}:\d{2}$/.test(e.alarm || "") ? e.alarm : null, // 이 날 이 시각에 알람을 보낸다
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
  const maxChips = 4; // 한 칸에 보이는 일정 수. 더 있으면 아래에 +n 으로 알린다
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
    evs.slice(0, maxChips).forEach((e) => {
      const c = document.createElement("span");
      c.className = "chip" + (hasAlarm(e) ? " has-alarm" : "") + (e.done ? " done" : isPast(e.date) ? " past" : "");
      c.textContent = e.title;
      btn.append(c);
    });
    if (evs.length > maxChips) {
      const more = document.createElement("span");
      more.className = "more"; more.textContent = `+${evs.length - maxChips}`;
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
function openSheet(date) {
  sheetDate = date;
  showPane(false);
  renderSheet();
  $("backdrop").hidden = false; $("sheet").hidden = false;
}
function closeSheets() {
  $("backdrop").hidden = true; $("sheet").hidden = true; $("settings").hidden = true; $("picker").hidden = true; $("alarm").hidden = true;
  sheetDate = null; editId = null;
}
function showPane(edit) { $("sheet-list-pane").hidden = edit; $("edit-pane").hidden = !edit; }
function metaOf(e) {
  const parts = [e.time || "할 일"];
  if (e.alarm) parts.push(`알람 ${e.alarm}`);
  if (e.notify) parts.push(e.notifyMinutesBefore ? `알림 ${beforeText(e.notifyMinutesBefore)}` : "알림 정시");
  if (e.source === "claude" && !e.isRule) parts.push("Claude가 추가");
  return parts.join(" · ");
}
function beforeText(min) { return min >= 1440 ? `${Math.round(min / 1440)}일 전` : min >= 60 ? `${Math.round(min / 60)}시간 전` : `${min}분 전`; }
/* ---------- 알람 ---------- */
// 일정에는 그 일정의 알람 시각을, 반복 일정에는 규칙의 알람 시각을 저장한다(반복되는 모든 날에 적용).
let alarmFor = null;
function openAlarm(e) {
  alarmFor = e;
  $("alarm-title").textContent = e.title;
  $("alarm-time").value = e.alarm || e.time || "09:00";
  $("alarm-note").textContent = e.isRule ? "반복 일정이라 반복되는 모든 날에 이 시각으로 알람이 설정됩니다." : "";
  $("alarm-off").hidden = !e.alarm;
  $("alarm").hidden = false;
}
function setAlarm(value) {
  const e = alarmFor;
  if (!e) return;
  if (e.isRule) store.updateRule(e.ruleId, { alarm: value });
  else store.updateEvent(e.id, { alarm: value });
  $("alarm").hidden = true; alarmFor = null;
  renderSheet(); renderCalendar();
}
$("alarm").addEventListener("submit", (ev) => { ev.preventDefault(); if ($("alarm-time").value) setAlarm($("alarm-time").value); });
$("alarm-off").addEventListener("click", () => setAlarm(null));
$("alarm-cancel").addEventListener("click", () => { $("alarm").hidden = true; alarmFor = null; });

// 모두 삭제는 한 번 누르면 확인을 묻고, 3초 안에 다시 눌러야 지운다.
let clearTimer = null;
function armClear(on) {
  clearTimeout(clearTimer);
  const b = $("sheet-clear");
  b.dataset.armed = on ? "1" : "";
  b.textContent = on ? "정말 삭제?" : "모두 삭제";
  b.classList.toggle("armed", on);
  if (on) clearTimer = setTimeout(() => armClear(false), 3000);
}
$("sheet-clear").addEventListener("click", () => {
  if (!$("sheet-clear").dataset.armed) return armClear(true);
  for (const e of store.eventsOn(sheetDate)) {
    if (e.isRule) { // 반복 일정은 이 날 하루만 건너뛴다. 규칙은 남는다
      const r = store.data.rules.find((x) => x.id === e.ruleId);
      if (r && !r.skip.includes(e.date)) { r.skip.push(e.date); r.updatedAt = new Date().toISOString(); }
    } else store.data.events = store.data.events.filter((x) => x.id !== e.id);
  }
  store.save(); renderSheet(); renderCalendar();
});
function renderSheet() {
  const d = parse(sheetDate), mark = markOf(sheetDate);
  $("sheet-date").textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})`;
  $("sheet-sub").textContent = mark ? mark.names.join(" · ") : "";
  $("sheet-sub").hidden = !mark;
  const ul = $("sheet-list");
  ul.textContent = "";
  const evs = store.eventsOn(sheetDate);
  $("sheet-clear").hidden = !evs.length;
  armClear(false);
  if (!evs.length) {
    const p = document.createElement("li");
    p.className = "empty"; p.style.cssText = "background:none;border:0;min-height:0";
    p.textContent = "아직 일정이 없습니다.";
    ul.append(p);
  }
  for (const e of evs) ul.append(itemRow(e.isRule ? {
    id: e.id, title: e.title, meta: metaOf(e), done: e.done, past: isPast(e.date), alarm: hasAlarm(e), onAlarm: () => openAlarm(e),
    onToggle: () => { // 반복 일정의 완료는 날짜마다 따로 기록한다
      const r = store.data.rules.find((x) => x.id === e.ruleId);
      if (r) { if (r.done[e.date]) delete r.done[e.date]; else r.done[e.date] = true; store.save(); }
      renderSheet(); renderCalendar();
    },
    onDelete: () => { // 이 날 하루만 건너뛴다. 규칙은 남는다
      const r = store.data.rules.find((x) => x.id === e.ruleId);
      if (r) { r.skip.push(e.date); store.save(); }
      renderSheet(); renderCalendar();
    },
  } : {
    id: e.id, title: e.title, meta: metaOf(e), done: e.done, past: isPast(e.date), alarm: hasAlarm(e), onAlarm: () => openAlarm(e),
    onToggle: () => { store.updateEvent(e.id, { done: !e.done }); renderSheet(); renderCalendar(); },
    onOpen: () => openEdit(e.id),
    onDelete: () => { store.removeEvent(e.id); renderSheet(); renderCalendar(); },
  }));
}
// 이틀 이상 지난 일정은 완료한 것처럼 줄을 그어 보여 준다. 완료 기록 자체는 바꾸지 않는다.
const hasAlarm = (e) => !!(e.alarm || (e.notify && e.time)); // 알람이 울리는 일정은 분홍색으로 구분한다
const isPast = (date) => date <= ymd(addDays(new Date(), -2));
function itemRow({ id, title, meta, done, past, alarm, onToggle, onOpen, onDelete, onAlarm }) {
  const li = document.createElement("li");
  if (done) li.classList.add("done"); else if (past) li.classList.add("past");
  if (alarm) li.classList.add("has-alarm");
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
  if (onAlarm) { // 줄을 왼쪽으로 밀면 삭제 옆에 나타나는 알람 버튼
    const a = document.createElement("button");
    a.type = "button"; a.className = "swipe-alarm"; a.textContent = "알람"; a.setAttribute("aria-label", `${title} 알람 설정`);
    a.addEventListener("click", onAlarm);
    li.append(a);
  }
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
  $("sheet-list").scrollTop = $("sheet-list").scrollHeight; // 방금 넣은 줄이 보이게 한다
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
    const obj = JSON.parse($("backup-text").value);
    if (obj && !Array.isArray(obj.events) && Array.isArray(obj.rules)) {
      // 규칙만 들어 있는 JSON 은 기존 데이터에 더한다. 제목과 종류가 같은 규칙은 다시 넣지 않는다.
      let added = 0;
      for (const r of obj.rules) {
        if (store.data.rules.some((x) => x.title === r.title && x.type === r.type)) continue;
        store.addRule(r); added++;
      }
      $("backup-msg").textContent = `반복 규칙 ${added}개를 추가했습니다. (이미 있던 ${obj.rules.length - added}개는 건너뜀)`;
    } else {
      store.replace(obj);
      $("backup-msg").textContent = `불러왔습니다. 일정 ${store.data.events.length}개, 반복 규칙 ${store.data.rules.length}개, 목표 ${store.data.goals.length}개.`;
    }
    renderCalendar(); renderGoals();
  } catch (err) {
    $("backup-msg").textContent = "불러오지 못했습니다. 내보낸 JSON 전체를 붙여 넣었는지 확인하세요. (" + err.message + ")";
  }
});
$("settings-close").addEventListener("click", closeSheets);

/* ---------- 설정: 동기화 ---------- */
function renderSync() {
  const info = syncInfo();
  $("sync-form").hidden = info.enabled;
  $("sync-on").hidden = !info.enabled;
  if (!info.enabled && !$("sync-repo").value) $("sync-repo").value = info.repo;
  $("sync-status").textContent = info.enabled
    ? `${info.repo} 저장소와 연결됨. ${info.status.text}`
    : "꺼져 있습니다. 일정은 이 기기에만 저장됩니다." + (info.status.state === "error" ? " " + info.status.text : "");
  $("sync-dot").hidden = !(info.enabled && info.status.state === "error");
}
$("sync-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const token = $("sync-token").value.trim();
  if (!token) return;
  $("sync-status").textContent = "연결하는 중…";
  await connectSync(token, $("sync-repo").value);
  if (syncInfo().status.state === "error") { const msg = syncInfo().status.text; disconnectSync(); $("sync-status").textContent = "연결하지 못했습니다. " + msg; $("sync-form").hidden = false; $("sync-on").hidden = true; return; }
  $("sync-token").value = "";
  renderSync();
});
$("sync-now").addEventListener("click", syncNow);
$("sync-off").addEventListener("click", () => { disconnectSync(); renderSync(); });

/* ---------- 화면 고정과 키보드 ---------- */
// 시트를 보이는 영역의 가운데에 두기 위해, 키보드가 올라오면 줄어든 높이를 CSS 변수로 넘긴다.
const vv = window.visualViewport;
function syncViewport() {
  if (!vv) return;
  document.documentElement.style.setProperty("--vv-h", vv.height + "px");
  document.documentElement.style.setProperty("--vv-top", vv.offsetTop + "px");
  document.documentElement.classList.toggle("kb", window.innerHeight - vv.height > 120); // 키보드가 올라온 상태
}
if (vv) { vv.addEventListener("resize", syncViewport); vv.addEventListener("scroll", syncViewport); syncViewport(); }

/* ---------- 시작 ---------- */
initLock(); // 잠금이 켜져 있으면 다른 화면보다 먼저 가린다
store.load();
initChat({ store, describeRule, onDataChange: () => { renderCalendar(); renderGoals(); } });
showTab("calendar");
loadHolidays().then(renderCalendar);
initSync({ store, onChange: () => { renderCalendar(); renderGoals(); if (!$("sheet").hidden && $("edit-pane").hidden) renderSheet(); }, onStatus: renderSync });
renderSync();
document.addEventListener("visibilitychange", () => { if (!document.hidden) renderCalendar(); });

/* ---------- 자동 업데이트 ---------- */
// 아이폰은 홈 화면 앱을 다시 열어도 예전 화면을 그대로 되살리는 일이 많다.
// 그래서 앱이 화면에 나올 때마다 서버의 버전을 확인하고, 달라졌으면 스스로 새로 고친다.
let runningVersion = null;
async function readVersion(bust) {
  const res = await fetch("version.json" + (bust ? "?t=" + Date.now() : ""), { cache: "no-store" });
  return (await res.json()).v;
}
async function checkUpdate() {
  if (!navigator.onLine || !runningVersion) return;
  if (isLocked()) return; // 잠금 화면에서 Face ID 를 기다리는 동안 새로 고치면 확인이 끊긴다
  if (!$("sheet").hidden || !$("settings").hidden || document.activeElement?.matches?.("input, textarea")) return; // 입력 중에는 건드리지 않는다
  try {
    const latest = await readVersion(true);
    let tried = null;
    try { tried = sessionStorage.getItem("planner.reloadedFor"); } catch { /* 없어도 된다 */ }
    if (latest && latest !== runningVersion && tried !== latest) {
      try { sessionStorage.setItem("planner.reloadedFor", latest); } catch { /* 없어도 된다 */ }
      location.reload();
    }
  } catch { /* 오프라인이거나 응답이 이상하면 다음 기회에 확인한다 */ }
}
readVersion(false).then((v) => { runningVersion = v; $("app-version").textContent = "앱 버전: " + v; checkUpdate(); }).catch(() => {});
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkUpdate(); });
window.addEventListener("online", checkUpdate);
document.addEventListener("planner:unlocked", checkUpdate);
setInterval(checkUpdate, 10 * 60 * 1000);

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").catch(() => { /* 지원하지 않는 환경에서는 온라인 전용으로 동작한다 */ });
}

/* ---------- 키보드 위 ✓(완료)로 닫아도 추가 ---------- */
// 아이폰 키보드 위의 ✓는 입력칸을 닫기만 하고 '완료' 신호를 주지 않는다.
// 화면을 누르지 않았는데 입력칸이 닫혔다면 그 ✓를 누른 것으로 보고 내용을 추가한다.
let lastPress = 0;
document.addEventListener("pointerdown", () => { lastPress = Date.now(); }, true);
document.addEventListener("touchstart", () => { lastPress = Date.now(); }, { capture: true, passive: true });
for (const id of ["sheet-input", "goal-month-input", "goal-year-input"]) {
  $(id).addEventListener("blur", (ev) => {
    const el = ev.target;
    if (!el.value.trim() || document.hidden || Date.now() - lastPress < 700) return;
    el.form.requestSubmit();
  });
}
