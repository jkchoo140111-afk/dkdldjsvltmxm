// 아이언 피스트 계정: 닉네임 + 비밀번호로 코인·꾸미기·칭호를 서버에 저장한다.
// 저장소: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN 이 있으면 Upstash(무료 Redis), 없으면 파일(data/accounts.json).
// Render 무료 서버는 재시작하면 파일이 사라지므로, 오래 쓰려면 Upstash를 연결해야 한다.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const NCHARS = 5;
const NTITLES = 8;
const LOOKKEYS = ['top', 'pants', 'glove', 'accent', 'hair'];
const PRICE = new Map([
  [0xff7a1a, 40], [0xff5fa2, 40], [0x7a3fd1, 40], [0x1fc7b6, 40],
  [0xffd23f, 80], [0xc8d0dc, 80], [0x7a0f1f, 80], [0x14214d, 80],
  [0xb6ff3d, 150], [0x39f0ff, 150], [0xff2bd6, 150]
]);
// 스킨: id = 0x1000000 + 파이터*4 + (1~3), 가격 180 / 320 / 520 (index.html의 SKINS와 같게)
for (let c = 0; c < NCHARS; c++) [180, 320, 520].forEach((p, i) => PRICE.set(0x1000000 + c * 4 + i + 1, p));
const TOKEN_DAYS = 60;

// ---------------- 저장소 ----------------
function makeStore() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    const cmd = async (args) => {
      const r = await fetch(url.replace(/\/$/, ''), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(args)
      });
      if (!r.ok) throw new Error('store ' + r.status);
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      return j.result;
    };
    return {
      kind: 'upstash',
      async get(k) { const v = await cmd(['GET', k]); return v ? JSON.parse(v) : null; },
      async set(k, o) { await cmd(['SET', k, JSON.stringify(o)]); },
      async setNew(k, o) { return (await cmd(['SET', k, JSON.stringify(o), 'NX'])) === 'OK'; },
      async del(k) { await cmd(['DEL', k]); }
    };
  }
  const file = process.env.DATA_FILE || path.join(__dirname, 'data', 'accounts.json');
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 처음 실행 */ }
  let timer = null;
  const flush = () => {
    timer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(data));
      fs.renameSync(file + '.tmp', file);
    } catch (e) { console.error('계정 파일 저장 실패:', e.message); }
  };
  return {
    kind: 'file',
    async get(k) { return data[k] ? JSON.parse(JSON.stringify(data[k])) : null; },
    async set(k, o) { data[k] = JSON.parse(JSON.stringify(o)); if (!timer) timer = setTimeout(flush, 400); },
    async setNew(k, o) { if (data[k]) return false; await this.set(k, o); return true; },
    async del(k) { delete data[k]; if (!timer) timer = setTimeout(flush, 400); }
  };
}
const store = makeStore();

// 같은 계정을 동시에 고치지 않도록 순서대로 처리
const chains = new Map();
const locked = (key, fn) => {
  const prev = chains.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  chains.set(key, tail);
  tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return run;
};

// ---------------- 입력 정리 ----------------
const normNick = (n) => String(n ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const okNick = (n) => /^[\p{L}\p{N}_ ]{2,10}$/u.test(n) && /[\p{L}\p{N}]/u.test(n);
const nickKey = (n) => n.toLowerCase();
const BADWORD = /시발|씨발|ㅅㅂ|ㅆㅂ|병신|ㅂㅅ|지랄|좆|개새끼|fuck|shit/i;
const RESERVED = /admin|운영자|관리자|\bgm\b|system|시스템|아이언\s?피스트|iron\s?fist|owner|moderator|^cpu$|^2p$|^1p$/i;
function nickProblem(n) {
  if (!okNick(n)) return '닉네임은 2~10자 (글자, 숫자, 밑줄, 띄어쓰기)로 해 줘.';
  if (BADWORD.test(n.replace(/[\s_]/g, ''))) return '쓸 수 없는 닉네임이야.';
  if (RESERVED.test(n)) return '이 닉네임은 쓸 수 없어. 다른 걸로 해 줘.';
  return '';
}
const COMMON_PW = new Set(['123456', '1234567', '12345678', '123456789', '111111', '000000', '123123', '121212', '654321', 'password', 'passw0rd', 'qwerty', 'qwerty123', 'abcdef', 'abc123', 'iloveyou', '비밀번호', 'asdfgh', '1q2w3e4r', 'qwer1234', 'a123456', 'zxcvbn']);
// 새 비밀번호 규칙 (이미 있는 계정의 로그인에는 적용하지 않는다)
function pwProblem(pw, nick) {
  if (typeof pw !== 'string' || !pw) return '비밀번호를 적어 줘.';
  if (pw.length < 6 || pw.length > 32) return '비밀번호는 6~32자로 해 줘.';
  if (pw !== pw.trim()) return '비밀번호 앞뒤에는 띄어쓰기를 넣을 수 없어.';
  if (COMMON_PW.has(pw.toLowerCase()) || /^(.)\1+$/.test(pw)) return '너무 쉬운 비밀번호야. 다른 걸로 해 줘.';
  if (nick && pw.toLowerCase() === nick.toLowerCase()) return '비밀번호가 닉네임이랑 같아. 다른 걸로 해 줘.';
  return '';
}
const int = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d; };

function cleanLook(l) {
  if (!l || typeof l !== 'object') return null;
  const o = {};
  for (const k of LOOKKEYS) { const v = Number(l[k]); if (Number.isInteger(v) && v >= 0 && v <= 0xffffff) o[k] = v; }
  const sk = Number(l.sk); if (Number.isInteger(sk) && sk >= 1 && sk <= 3) o.sk = sk;
  return Object.keys(o).length ? o : null;
}
const blank = () => ({ coins: 0, wins: 0, games: 0, streak: 0, best: 0, quiz: 0, owned: [], look: {}, title: -1 });
function sanitizeProf(p) {
  p = p && typeof p === 'object' ? p : {};
  const n = (v, max) => Math.min(max, Math.max(0, Math.floor(Number(v)) || 0));
  const o = { coins: n(p.coins, 1e6), wins: n(p.wins, 1e5), games: n(p.games, 1e5), streak: n(p.streak, 1e5), best: n(p.best, 1e5), quiz: n(p.quiz, 1e6) };
  o.owned = [...new Set((Array.isArray(p.owned) ? p.owned : []).map(Number).filter((v) => PRICE.has(v)))];
  o.look = {};
  if (p.look && typeof p.look === 'object') for (let c = 0; c < NCHARS; c++) { const l = cleanLook(p.look[c]); if (l) o.look[c] = l; }
  o.title = int(p.title, -1, NTITLES - 1, -1);
  return o;
}
const wealth = (p) => p.coins + p.owned.reduce((s, c) => s + (PRICE.get(c) || 0), 0);

// 저장할 때마다 "사람이 실제로 모을 수 있는 만큼"만 늘어나게 막는다 (브라우저 저장값을 고쳐서 코인을 만드는 것 방지)
function clampGrowth(next, prev, mins) {
  mins = Math.min(Math.max(mins, 0), 7 * 24 * 60);
  const out = { ...next };
  const extra = Math.ceil(wealth(next) - wealth(prev) - (400 + 60 * mins));
  if (extra > 0) out.coins = Math.max(0, next.coins - extra);
  const step = 3 + Math.floor(mins / 2);
  for (const k of ['wins', 'games', 'best', 'streak']) out[k] = Math.min(next[k], prev[k] + step);
  out.quiz = Math.min(next.quiz, prev.quiz + 10 + Math.floor(mins * 4));
  return out;
}
// 게스트로 모은 기록을 처음 계정에 가져올 때의 상한
function clampImport(p) {
  const o = { ...p };
  o.wins = Math.min(o.wins, 100); o.games = Math.min(o.games, 150); o.best = Math.min(o.best, 50);
  o.streak = Math.min(o.streak, 50); o.quiz = Math.min(o.quiz, 500);
  const extra = wealth(o) - 3000;
  if (extra > 0) o.coins = Math.max(0, o.coins - extra);
  return o;
}
function mergeImport(acc, imp) {
  const p = acc.prof;
  imp = clampImport(sanitizeProf(imp));
  p.coins = Math.min(1e6, p.coins + imp.coins);
  for (const k of ['wins', 'games', 'quiz']) p[k] = Math.min(1e6, p[k] + imp[k]);
  p.best = Math.max(p.best, imp.best);
  p.owned = [...new Set([...p.owned, ...imp.owned])];
  for (const c of Object.keys(imp.look)) if (!p.look[c]) p.look[c] = imp.look[c];
  if (p.title < 0) p.title = imp.title;
}

// ---------------- 비밀번호 / 토큰 ----------------
let secret = null;
const ready = (async () => {
  let s = await store.get('secret');
  if (!s || !s.v) { s = { v: crypto.randomBytes(32).toString('hex') }; if (!(await store.setNew('secret', s))) s = await store.get('secret'); }
  secret = Buffer.from(s.v, 'hex');
})();
const hashPw = async (pw, salt) => (await scrypt(pw, Buffer.from(salt, 'hex'), 32)).toString('hex');
const sameHex = (a, b) => { const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const mac = (text) => crypto.createHmac('sha256', secret).update(text).digest('base64url');
// 토큰: 닉네임키.만료.버전.서명  (비밀번호를 바꾸거나 "모든 기기 로그아웃"을 하면 버전이 올라가서 옛 토큰이 전부 무효가 된다)
const makeToken = (key, tv) => {
  const body = Buffer.from(key, 'utf8').toString('base64url') + '.' + (Date.now() + TOKEN_DAYS * 864e5) + '.' + (tv | 0);
  return body + '.' + mac(body);
};
function readToken(t) {
  const parts = String(t || '').split('.');
  if (parts.length !== 3 && parts.length !== 4) return null; // 3조각은 예전에 만든 토큰
  const body = parts.slice(0, -1).join('.'), sig = parts[parts.length - 1];
  const good = mac(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  if (!(Number(parts[1]) > Date.now())) return null;
  return { key: Buffer.from(parts[0], 'base64url').toString('utf8'), tv: parts.length === 4 ? (Number(parts[2]) | 0) : 0 };
}
// 복구 코드: 비밀번호를 잊었을 때 쓰는 12글자 (헷갈리는 글자 O/0/I/1 은 뺐다)
const RALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const normRec = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
async function setRecovery(acc) {
  const b = crypto.randomBytes(12); let code = '';
  for (let i = 0; i < 12; i++) code += RALPHA[b[i] % 32];
  const salt = crypto.randomBytes(16).toString('hex');
  acc.rec = { salt, hash: await hashPw(code, salt) };
  return code.match(/.{4}/g).join('-');
}

// ---------------- 시도 제한 ----------------
const buckets = new Map();
const limited = (id, max, ms) => {
  const now = Date.now();
  let b = buckets.get(id);
  if (!b || now > b.t) { b = { n: 0, t: now + ms }; buckets.set(id, b); }
  return ++b.n > max;
};
// 틀린 횟수가 쌓이면 잠깐 잠근다 (id = "범위:닉네임|IP"). 남이 내 계정을 일부러 잠그지 못하게 IP별로 따로 센다.
const fails = new Map();
const waitSec = (id) => { const f = fails.get(id); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0; };
function noteFail(id, max, lockMs) {
  const now = Date.now(), f = fails.get(id) || { n: 0, until: 0, exp: 0 };
  f.n++; f.exp = now + Math.max(lockMs, 600e3) * 2;
  if (f.n >= max) { f.until = now + lockMs; f.n = 0; }
  fails.set(id, f);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.t) buckets.delete(k);
  for (const [k, f] of fails) if (now > f.exp && now > f.until) fails.delete(k);
}, 60000).unref();
const fmtWait = (s) => (s >= 90 ? Math.ceil(s / 60) + '분' : s + '초');

// ---------------- HTTP ----------------
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};
const readBody = (req, max = 12 * 1024) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('big')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('bad')); } });
  req.on('error', reject);
});
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
const pub = (acc) => ({ nick: acc.nick, prof: acc.prof, v: acc.v, hasRec: !!acc.rec });
const DUMMY = '00'.repeat(16);

async function api(req, res, url) {
  if (url === '/api/status' && req.method === 'GET') return json(res, 200, { ok: true, store: store.kind });
  if (req.method !== 'POST') return json(res, 405, { err: '잘못된 요청이야.' });
  let m;
  try { m = await readBody(req); } catch { return json(res, 400, { err: '잘못된 요청이야.' }); }
  if (!m || typeof m !== 'object') return json(res, 400, { err: '잘못된 요청이야.' });
  await ready;
  const ip = ipOf(req);
  try {
    if (url === '/api/register') {
      const nick = normNick(m.nick);
      const np = nickProblem(nick); if (np) return json(res, 400, { err: np });
      const pp = pwProblem(m.pw, nick); if (pp) return json(res, 400, { err: pp });
      if (limited('reg:' + ip, 12, 3600e3)) return json(res, 429, { err: '계정을 너무 많이 만들었어. 나중에 다시 해 줘.' });
      const key = nickKey(nick);
      return await locked('acct:' + key, async () => {
        const salt = crypto.randomBytes(16).toString('hex');
        const prof = m.prof ? clampImport(sanitizeProf(m.prof)) : blank();
        const acc = { nick, salt, hash: await hashPw(m.pw, salt), prof, v: 1, tv: 0, imported: !!m.prof, made: Date.now(), updated: Date.now() };
        const recovery = await setRecovery(acc);
        if (!(await store.setNew('acct:' + key, acc))) return json(res, 409, { err: '이미 있는 닉네임이야.', code: 'exists' });
        return json(res, 200, { ok: true, token: makeToken(key, 0), recovery, ...pub(acc) });
      });
    }
    if (url === '/api/login') {
      if (limited('login:' + ip, 30, 60e3)) return json(res, 429, { err: '시도가 너무 많아. 잠시 후 다시 해 줘.' });
      const nick = normNick(m.nick), key = nickKey(nick);
      const idIp = 'l:' + key + '|' + ip, idAll = 'lg:' + key;
      const w = Math.max(waitSec(idIp), waitSec(idAll));
      if (w) return json(res, 429, { err: `비밀번호를 여러 번 틀렸어. ${fmtWait(w)} 뒤에 다시 해 줘.` });
      return await locked('acct:' + key, async () => {
        const pw = typeof m.pw === 'string' ? m.pw.slice(0, 64) : '';
        const acc = okNick(nick) ? await store.get('acct:' + key) : null;
        const h = await hashPw(pw, acc ? acc.salt : DUMMY); // 없는 계정도 같은 시간이 걸리게
        const good = !!acc && sameHex(h, acc.hash);
        if (!good) {
          noteFail(idIp, 5, 120e3); noteFail(idAll, 30, 600e3);
          return json(res, 401, { err: '닉네임이나 비밀번호가 맞지 않아.', code: 'bad' });
        }
        fails.delete(idIp);
        if (m.import && !acc.imported) { mergeImport(acc, m.import); acc.imported = true; acc.v++; acc.updated = Date.now(); await store.set('acct:' + key, acc); }
        return json(res, 200, { ok: true, token: makeToken(key, acc.tv), ...pub(acc) });
      });
    }
    if (url === '/api/reset') { // 비밀번호를 잊었을 때: 닉네임 + 복구 코드로 새 비밀번호 정하기
      if (limited('reset:' + ip, 20, 3600e3)) return json(res, 429, { err: '시도가 너무 많아. 나중에 다시 해 줘.' });
      const nick = normNick(m.nick), key = nickKey(nick);
      const idIp = 'r:' + key + '|' + ip, idAll = 'rg:' + key;
      const w = Math.max(waitSec(idIp), waitSec(idAll));
      if (w) return json(res, 429, { err: `복구 코드를 여러 번 틀렸어. ${fmtWait(w)} 뒤에 다시 해 줘.` });
      const pp = pwProblem(m.npw, nick); if (pp) return json(res, 400, { err: pp });
      return await locked('acct:' + key, async () => {
        const acc = okNick(nick) ? await store.get('acct:' + key) : null;
        const code = normRec(m.code);
        const h = await hashPw(code, acc && acc.rec ? acc.rec.salt : DUMMY);
        if (!acc || !acc.rec || code.length !== 12 || !sameHex(h, acc.rec.hash)) {
          noteFail(idIp, 5, 600e3); noteFail(idAll, 20, 3600e3);
          return json(res, 401, { err: '닉네임이나 복구 코드가 맞지 않아. (복구 코드를 만들어 두지 않았다면 되찾을 수 없어)', code: 'bad' });
        }
        fails.delete(idIp);
        acc.salt = crypto.randomBytes(16).toString('hex'); acc.hash = await hashPw(m.npw, acc.salt);
        acc.tv = (acc.tv | 0) + 1; acc.updated = Date.now();
        const recovery = await setRecovery(acc); // 쓴 코드는 버리고 새로 준다
        await store.set('acct:' + key, acc);
        return json(res, 200, { ok: true, token: makeToken(key, acc.tv), recovery, ...pub(acc) });
      });
    }
    if (['/api/me', '/api/save', '/api/chpw', '/api/logoutall', '/api/newrec', '/api/delete'].includes(url)) {
      if (limited('api:' + ip, 120, 60e3)) return json(res, 429, { err: '요청이 너무 많아.' });
      const tk = readToken(m.token);
      if (!tk) return json(res, 401, { err: '로그인이 풀렸어. 서버가 초기화됐거나 다른 기기에서 로그아웃했을 수 있어. 다시 로그인해 줘. (계정이 사라졌으면 같은 닉네임으로 다시 가입하면 이 기기에 남은 기록을 가져올게)', code: 'token' });
      const key = tk.key;
      return await locked('acct:' + key, async () => {
        const acc = await store.get('acct:' + key);
        if (!acc) return json(res, 401, { err: '서버에 이 계정이 없어. 서버가 초기화됐을 수 있어. 같은 닉네임으로 다시 가입하면 이 기기에 남은 기록을 가져올게.', code: 'token', gone: true });
        if ((acc.tv | 0) !== tk.tv) return json(res, 401, { err: '다른 기기에서 비밀번호를 바꾸거나 로그아웃해서 로그인이 풀렸어. 다시 로그인해 줘.', code: 'token' });
        if (url === '/api/me') return json(res, 200, { ok: true, ...pub(acc) });
        if (url === '/api/save') {
          if (int(m.v, 0, 1e9, -1) !== acc.v) return json(res, 409, { err: '다른 기기에서 먼저 저장했어.', code: 'conflict', ...pub(acc) });
          const mins = (Date.now() - (acc.updated || 0)) / 60000;
          acc.prof = clampGrowth(sanitizeProf(m.prof), acc.prof, mins);
          acc.v++; acc.updated = Date.now();
          await store.set('acct:' + key, acc);
          return json(res, 200, { ok: true, ...pub(acc) });
        }
        if (url === '/api/logoutall') {
          acc.tv = (acc.tv | 0) + 1; await store.set('acct:' + key, acc);
          return json(res, 200, { ok: true });
        }
        // 여기부터는 현재 비밀번호를 한 번 더 확인하는 위험한 작업
        const idIp = 'p:' + key + '|' + ip;
        const w = waitSec(idIp);
        if (w) return json(res, 429, { err: `비밀번호를 여러 번 틀렸어. ${fmtWait(w)} 뒤에 다시 해 줘.` });
        const pw = typeof m.pw === 'string' ? m.pw.slice(0, 64) : '';
        if (!sameHex(await hashPw(pw, acc.salt), acc.hash)) {
          noteFail(idIp, 5, 300e3);
          return json(res, 401, { err: '현재 비밀번호가 맞지 않아.', code: 'badpw' });
        }
        fails.delete(idIp);
        if (url === '/api/chpw') {
          const pp = pwProblem(m.npw, acc.nick); if (pp) return json(res, 400, { err: pp });
          acc.salt = crypto.randomBytes(16).toString('hex'); acc.hash = await hashPw(m.npw, acc.salt);
          acc.tv = (acc.tv | 0) + 1; acc.updated = Date.now();
          await store.set('acct:' + key, acc);
          return json(res, 200, { ok: true, token: makeToken(key, acc.tv), ...pub(acc) });
        }
        if (url === '/api/newrec') {
          const recovery = await setRecovery(acc); await store.set('acct:' + key, acc);
          return json(res, 200, { ok: true, recovery, ...pub(acc) });
        }
        if (url === '/api/delete') {
          await store.del('acct:' + key);
          return json(res, 200, { ok: true });
        }
      });
    }
    return json(res, 404, { err: 'not found' });
  } catch (e) {
    console.error('api 오류', url, e.message);
    return json(res, 503, { err: '서버 저장소에 문제가 있어. 잠시 후 다시 해 줘.' });
  }
}

module.exports = { api, storeKind: store.kind };
