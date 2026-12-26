// 앱 잠금. Face ID(패스키)나 비상용 비밀번호로 연다.
// 화면을 가리는 잠금이며 저장된 일정을 암호화하지는 않는다.
// 비밀번호는 코드에 넣지 않는다. 기기에서 직접 정하고, 그 기기에 해시로만 저장한다.
const LOCK_KEY = "planner.lock.v1";
const RELOCK_MS = 5 * 60 * 1000;
const $ = (id) => document.getElementById(id);
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));

function read() { try { return JSON.parse(localStorage.getItem(LOCK_KEY)) || null; } catch { return null; } }
function write(v) { try { v ? localStorage.setItem(LOCK_KEY, JSON.stringify(v)) : localStorage.removeItem(LOCK_KEY); return true; } catch { return false; } }

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 200000 }, key, 256));
}
// 인증 요청은 한 번에 하나만 둔다. 앞선 요청이 남아 있으면 새 요청의 창이 뜨지 않으므로 먼저 취소한다.
let pending = null;
const canBio = () => !!(window.PublicKeyCredential && navigator.credentials);

async function registerBio() {
  pending?.abort(); // 잠금 화면에서 보낸 확인 요청이 남아 있으면 등록 창이 뜨지 않는다
  const ctl = pending = new AbortController();
  const giveUp = setTimeout(() => ctl.abort(), 30000); // 등록 창이 끝내 뜨지 않으면 비밀번호만으로 잠근다
  const cred = await navigator.credentials.create({
    signal: ctl.signal,
    publicKey: {
      challenge: rand(32),
      rp: { name: "개인 플래너" },
      user: { id: rand(16), name: "planner", displayName: "개인 플래너" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
      timeout: 60000,
    },
  });
  clearTimeout(giveUp); if (pending === ctl) pending = null;
  return b64(cred.rawId);
}
async function verifyBio(credId, auto) {
  pending?.abort();
  const ctl = pending = new AbortController();
  // 앱을 열자마자 자동으로 보낸 요청은 창이 뜨지 않은 채 멈출 수 있다. 그대로 두면 이후 요청이 모두 막히므로 몇 초 뒤 거둔다.
  const giveUp = auto ? setTimeout(() => ctl.abort(), 8000) : null;
  try { await getAssertion(credId, ctl.signal); } finally { clearTimeout(giveUp); if (pending === ctl) pending = null; }
}
async function getAssertion(credId, signal) {
  await navigator.credentials.get({
    signal,
    publicKey: {
      challenge: rand(32),
      allowCredentials: [{ type: "public-key", id: unb64(credId), transports: ["internal"] }],
      userVerification: "required",
      timeout: 60000,
    },
  });
}

/* ---------- 잠금 화면 ---------- */
let fails = 0, blockedUntil = 0, hiddenAt = 0;
function showLock() {
  const cfg = read();
  if (!cfg) return;
  $("lock").hidden = false;
  $("lock-bio").hidden = !cfg.credId || !canBio();
  $("lock-msg").textContent = "";
  $("lock-pin").value = "";
  if (cfg.credId && canBio()) tryBio(true);
}
// 잠금을 푼 시각을 이 실행 동안만 기억한다. 앱이 새 버전을 받아 스스로 새로 고칠 때 다시 잠기지 않게 하기 위해서다.
const UNLOCK_KEY = "planner.unlockedAt";
function unlock() {
  pending?.abort(); pending = null; // 비밀번호로 열었을 때 남아 있는 Face ID 요청을 거둔다
  $("lock").hidden = true; fails = 0; $("lock-pin").value = "";
  try { sessionStorage.setItem(UNLOCK_KEY, String(Date.now())); } catch { /* 없어도 된다 */ }
  document.dispatchEvent(new Event("planner:unlocked")); // 잠긴 동안 미뤄 둔 업데이트 확인을 지금 한다
}
function recentlyUnlocked() {
  try { return Date.now() - Number(sessionStorage.getItem(UNLOCK_KEY) || 0) < RELOCK_MS; } catch { return false; }
}
export const isLocked = () => !$("lock").hidden;
async function tryBio(silent) {
  const cfg = read();
  if (!cfg?.credId) return;
  if (!silent) $("lock-msg").textContent = "Face ID를 요청하는 중…";
  // 창이 뜨지 않고 멈춰 있으면 알 수 있게, 몇 초 뒤에도 답이 없으면 안내를 띄운다.
  const slow = setTimeout(() => { if (!$("lock").hidden) $("lock-msg").textContent = "Face ID 창이 뜨지 않습니다. 비밀번호로 연 뒤 설정에서 잠금을 껐다 켜서 Face ID를 다시 등록해 주세요."; }, 6000);
  try { await verifyBio(cfg.credId, silent); unlock(); }
  catch (err) {
    if (err?.name === "AbortError") { if (silent && !$("lock").hidden && !pending) $("lock-msg").textContent = "‘Face ID로 열기’를 눌러 주세요."; return; }
    $("lock-msg").textContent = (silent ? "‘Face ID로 열기’를 눌러 주세요." : "Face ID로 확인하지 못했습니다. 다시 누르거나 비밀번호를 입력하세요.") + ` (${err?.name || "오류"})`;
  } finally { clearTimeout(slow); }
}
async function tryPin() {
  const cfg = read(), pin = $("lock-pin").value;
  if (!cfg || !pin) return;
  const wait = Math.ceil((blockedUntil - Date.now()) / 1000);
  if (wait > 0) { $("lock-msg").textContent = `${wait}초 뒤에 다시 입력하세요.`; return; }
  if (await hashPin(pin, unb64(cfg.salt)) === cfg.pinHash) { unlock(); return; }
  fails++;
  $("lock-pin").value = "";
  if (fails >= 5) { blockedUntil = Date.now() + 30000; fails = 0; $("lock-msg").textContent = "5번 틀렸습니다. 30초 뒤에 다시 입력하세요."; }
  else $("lock-msg").textContent = "비밀번호가 맞지 않습니다.";
}

/* ---------- 설정 ---------- */
function renderSettings(msg = "") {
  const cfg = read();
  $("lock-status").textContent = !cfg ? "잠금이 꺼져 있습니다."
    : cfg.credId ? "잠금이 켜져 있습니다. Face ID 또는 비밀번호로 엽니다." : "잠금이 켜져 있습니다. 비밀번호로 엽니다.";
  $("lock-setup").hidden = !!cfg;
  $("lock-off").hidden = !cfg;
  $("lock-set-msg").textContent = msg;
}
async function enable() {
  const pin = $("lock-new-pin").value.trim();
  if (!/^\d{4,8}$/.test(pin)) { renderSettings("비상용 비밀번호는 숫자 4~8자리로 입력하세요."); return; }
  if (!crypto.subtle) { renderSettings("이 브라우저에서는 잠금을 쓸 수 없습니다."); return; }
  renderSettings("잠금을 켜는 중… Face ID 등록 창이 뜨면 승인해 주세요.");
  // 등록 요청은 버튼을 누른 바로 그 순간에 보내야 아이폰이 창을 띄운다. 다른 계산보다 먼저 시작한다.
  const bio = canBio() ? registerBio().then((id) => ({ id }), (err) => ({ err })) : null;
  const salt = rand(16);
  const cfg = { salt: b64(salt), pinHash: await hashPin(pin, salt), credId: null };
  let note = "잠금을 켰습니다.";
  if (bio) {
    const r = await bio;
    if (r.id) cfg.credId = r.id;
    else note = `Face ID 등록 창이 뜨지 않아 비밀번호로만 잠급니다 (${r.err?.name || "오류"}). 아이폰을 껐다 켠 뒤 잠금을 껐다 켜면 다시 등록할 수 있습니다.`;
  } else note = "이 기기는 Face ID 같은 생체 인증을 지원하지 않아 비밀번호로만 잠급니다.";
  if (!write(cfg)) { renderSettings("이 브라우저에서는 잠금 설정을 저장할 수 없습니다."); return; }
  $("lock-new-pin").value = "";
  renderSettings(note);
}
async function disable() {
  const cfg = read(), pin = $("lock-off-pin").value;
  if (!cfg) return;
  if (await hashPin(pin, unb64(cfg.salt)) !== cfg.pinHash) { renderSettings("비밀번호가 맞지 않아 잠금을 끄지 못했습니다."); return; }
  write(null);
  $("lock-off-pin").value = "";
  renderSettings("잠금을 껐습니다.");
}

export function initLock() {
  $("lock-bio").addEventListener("click", () => tryBio(false));
  $("lock-form").addEventListener("submit", (e) => { e.preventDefault(); tryPin(); });
  $("lock-enable-form").addEventListener("submit", (e) => { e.preventDefault(); enable(); });
  $("lock-off-form").addEventListener("submit", (e) => { e.preventDefault(); disable(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (read() && hiddenAt && Date.now() - hiddenAt > RELOCK_MS && $("lock").hidden) showLock();
  });
  renderSettings();
  if (!recentlyUnlocked()) showLock();
}
export { renderSettings as refreshLockSettings };
