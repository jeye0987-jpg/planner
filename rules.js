// 반복 규칙. 날짜를 미리 만들어 넣지 않고, 규칙 한 줄을 저장해 두고 보여 줄 달의 날짜만 계산한다.
const pad = (n) => String(n).padStart(2, "0");
const ymdOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const dayNum = (s) => { const [y, m, d] = s.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86400000); };
const WEEK = ["일", "월", "화", "수", "목", "금", "토"];
const NTH = { 1: "첫째", 2: "둘째", 3: "셋째", 4: "넷째", 5: "다섯째", [-1]: "마지막" };
const int = (v, lo, hi) => { const n = Math.round(+v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

export const RULE_TYPES = ["weekly", "monthly_day", "monthly_last", "monthly_nth", "yearly", "lunar_yearly", "every_days"];

/* ---------- 음력 ---------- */
// 브라우저에 내장된 한국 음력(dangi) 달력으로 양력 날짜를 찾는다. 없으면 중국 음력으로 대신한다.
let fmt, fmtTried = false;
function lunarFmt() {
  if (fmtTried) return fmt;
  fmtTried = true;
  for (const cal of ["dangi", "chinese"]) {
    try {
      const f = new Intl.DateTimeFormat(`en-u-ca-${cal}`, { month: "numeric", day: "numeric", timeZone: "UTC" });
      if (f.resolvedOptions().calendar === cal) { fmt = f; break; }
    } catch { /* 다음 달력을 시도한다 */ }
  }
  return fmt;
}
export const lunarSupported = () => !!lunarFmt();
const lunarCache = new Map();
// 한 해의 "음력월-일" → 양력 날짜 목록. 윤달은 뺀다.
function lunarTable(year) {
  if (lunarCache.has(year)) return lunarCache.get(year);
  const table = new Map(), f = lunarFmt();
  if (f) {
    for (let t = Date.UTC(year, 0, 1, 12), end = Date.UTC(year, 11, 31, 12); t <= end; t += 86400000) {
      const parts = f.formatToParts(new Date(t));
      const mo = parts.find((p) => p.type === "month")?.value || "", da = parts.find((p) => p.type === "day")?.value || "";
      if (!/^\d+$/.test(mo)) continue; // 윤달
      const d = new Date(t), key = `${+mo}-${+da}`;
      if (!table.has(key)) table.set(key, []);
      table.get(key).push(ymdOf(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
  }
  lunarCache.set(year, table);
  return table;
}
export function lunarToSolar(year, month, day) {
  const t = lunarTable(year);
  // 30일이 없는 달(29일까지)은 그 달의 마지막 날로 당긴다
  return t.get(`${month}-${day}`) || (day === 30 ? t.get(`${month}-29`) : null) || [];
}

/* ---------- 규칙 검증 ---------- */
export function normRule(r, uid) {
  if (!r || typeof r.title !== "string" || !r.title.trim() || !RULE_TYPES.includes(r.type)) return null;
  const o = { type: r.type };
  if (r.type === "weekly") { if ((o.weekday = int(r.weekday, 0, 6)) === null) return null; }
  if (r.type === "monthly_day") { if ((o.day = int(r.day, 1, 31)) === null) return null; }
  if (r.type === "monthly_nth") {
    o.nth = +r.nth === -1 ? -1 : int(r.nth, 1, 5); o.weekday = int(r.weekday, 0, 6);
    if (o.nth === null || o.weekday === null) return null;
  }
  if (r.type === "yearly" || r.type === "lunar_yearly") {
    o.month = int(r.month, 1, 12); o.day = int(r.day, 1, r.type === "yearly" ? 31 : 30);
    if (o.month === null || o.day === null) return null;
  }
  if (r.type === "every_days") {
    o.interval = int(r.interval, 1, 100000);
    if (!isDate(r.base) || o.interval === null) return null;
    o.base = r.base; o.countBase = r.countBase !== false; o.anniversary = !!r.anniversary;
  }
  const now = new Date().toISOString();
  const done = {};
  if (r.done && typeof r.done === "object") for (const k of Object.keys(r.done)) if (isDate(k) && r.done[k]) done[k] = true;
  return {
    id: r.id || uid(),
    title: r.title.trim().slice(0, 200),
    ...o,
    start: isDate(r.start) ? r.start : null,
    end: isDate(r.end) ? r.end : null,
    time: /^\d{2}:\d{2}$/.test(r.time || "") ? r.time : null,
    weekend: r.weekend === "before" ? "before" : null,
    alarm: /^\d{2}:\d{2}$/.test(r.alarm || "") ? r.alarm : null,
    notify: !!r.notify,
    notifyMinutesBefore: Number.isFinite(+r.notifyMinutesBefore) ? Math.max(0, Math.round(+r.notifyMinutesBefore)) : 0,
    memo: typeof r.memo === "string" ? r.memo.slice(0, 1000) : "",
    order: Number.isFinite(r.order) ? r.order : null,
    skip: Array.isArray(r.skip) ? r.skip.filter(isDate) : [],
    done,
    source: r.source === "claude" ? "claude" : "user",
    createdAt: r.createdAt || now,
    updatedAt: r.updatedAt || r.createdAt || now,
  };
}

/* ---------- 규칙 → 한 달의 날짜 ---------- */
// year, month(0~11) 안에서 규칙이 해당하는 날을 [{ date, title }] 로 돌려준다.
export function ruleDatesInMonth(r, year, month) {
  let out = rawDates(r, year, month);
  if (r.weekend === "before") {
    // 토·일에 걸리면 바로 앞 금요일로 당긴다. 다음 달 1~2일이 이 달로 넘어올 수 있어 다음 달도 같이 본다.
    const pre = `${year}-${pad(month + 1)}-`;
    out = out.concat(rawDates(r, month === 11 ? year + 1 : year, (month + 1) % 12)).map((x) => {
      const [y, m, d] = x.date.split("-").map(Number), dow = new Date(y, m - 1, d).getDay();
      const back = dow === 6 ? 1 : dow === 0 ? 2 : 0;
      if (!back) return x;
      const t = new Date(y, m - 1, d - back);
      return { ...x, date: ymdOf(t.getFullYear(), t.getMonth(), t.getDate()) };
    }).filter((x) => x.date.startsWith(pre));
  }
  return out.filter((x) => (!r.start || x.date >= r.start) && (!r.end || x.date <= r.end) && !r.skip.includes(x.date));
}
function rawDates(r, year, month) {
  const last = new Date(year, month + 1, 0).getDate();
  const out = [];
  const push = (d, title) => out.push({ date: ymdOf(year, month, d), title: title || r.title });
  switch (r.type) {
    case "weekly":
      for (let d = 1; d <= last; d++) if (new Date(year, month, d).getDay() === r.weekday) push(d);
      break;
    case "monthly_day": push(Math.min(r.day, last)); break;
    case "monthly_last": push(last); break;
    case "monthly_nth": {
      if (r.nth === -1) { let d = last; while (new Date(year, month, d).getDay() !== r.weekday) d--; push(d); }
      else { let d = 1; while (new Date(year, month, d).getDay() !== r.weekday) d++; d += 7 * (r.nth - 1); if (d <= last) push(d); }
      break;
    }
    case "yearly": if (month + 1 === r.month) push(Math.min(r.day, last)); break;
    case "lunar_yearly": {
      const pre = `${year}-${pad(month + 1)}-`;
      for (const s of lunarToSolar(year, r.month, r.day)) if (s.startsWith(pre)) out.push({ date: s, title: r.title });
      break;
    }
    case "every_days": {
      const base = dayNum(r.base), off = r.countBase ? 1 : 0;
      const [by, bm, bd] = r.base.split("-").map(Number);
      for (let d = 1; d <= last; d++) {
        const n = dayNum(ymdOf(year, month, d)) - base + off;
        if (n > off && n % r.interval === 0) push(d, `${r.title} ${n}일`);
        if (r.anniversary && year > by && month + 1 === bm && d === Math.min(bd, last)) push(d, `${r.title} ${year - by}주년`);
      }
      break;
    }
  }
  return out;
}

/* ---------- 사람이 읽는 설명 ---------- */
export function describeRule(r) {
  let s;
  switch (r.type) {
    case "weekly": s = `매주 ${WEEK[r.weekday]}요일`; break;
    case "monthly_day": s = `매달 ${r.day}일`; break;
    case "monthly_last": s = "매달 말일"; break;
    case "monthly_nth": s = `매달 ${NTH[r.nth]} ${WEEK[r.weekday]}요일`; break;
    case "yearly": s = `매년 ${r.month}월 ${r.day}일`; break;
    case "lunar_yearly": s = `매년 음력 ${r.month}월 ${r.day}일`; break;
    case "every_days": s = `${r.base}부터 ${r.interval}일마다${r.anniversary ? " + 주년" : ""}`; break;
    default: s = "";
  }
  if (r.weekend === "before") s += " (주말이면 앞 평일)";
  if (r.time) s += ` ${r.time}`;
  if (r.start || r.end) s += ` (${r.start || ""}~${r.end || ""})`;
  return s;
}
