// 아이언 피스트 온라인 서버
// 게임 페이지를 보여주고, 방 목록을 알려 주고, 같은 방 사람들(방장·도전자·관전자)의 메시지를 전달한다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'));
const NCHARS = 5;       // 파이터 수 (index.html의 CHARS 길이와 같게)
const MAX_ROOMS = 200;
const MAX_SPECS = 8;
const NTITLES = 8;     // 칭호 개수 (index.html의 TITLES 길이와 같게)
const NEMO = 6;        // 응원 이모지 개수
const LOOKKEYS = ['top', 'pants', 'glove', 'accent', 'hair'];

const accounts = require('./accounts');
const PZ = require('./plaza-core');

// ---- 광장: 채널 4개, 채널마다 최대 12명 ----
const PCH = Array.from({ length: 4 }, (_, i) => {
  const socks = new Map();
  const core = PZ.createPlaza((id, msg) => { const w = socks.get(id); if (w && w.readyState === 1) w.send(JSON.stringify(msg)); });
  return { name: `광장 ${i + 1}`, socks, core, next: 1 };
});
setInterval(() => { const now = Date.now(); for (const c of PCH) if (c.core.size()) c.core.tick(now); }, PZ.TICK);
const plazaList = () => PCH.map((c) => ({ n: c.name, c: c.core.size(), m: PZ.CAP }));

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url.startsWith('/api/')) return accounts.api(req, res, url);
  if (url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (url !== '/' && url !== '/index.html') { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(PAGE);
});

const rooms = new Map(); // code -> room
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0 O 1 I 제외
const newCode = () => {
  let code;
  do code = Array.from({ length: 5 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
  while (rooms.has(code));
  return code;
};
const clean = (v, max, fallback) =>
  [...String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '').trim()].slice(0, max).join('') || fallback;
const int = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d; };
// 꾸미기: 색은 0~0xffffff 정수만, 칭호는 번호만 받는다
const cleanLook = (l) => {
  if (!l || typeof l !== 'object') return null;
  const o = {};
  for (const k of LOOKKEYS) { const v = Number(l[k]); if (Number.isInteger(v) && v >= 0 && v <= 0xffffff) o[k] = v; }
  const sk = Number(l.sk); if (Number.isInteger(sk) && sk >= 1 && sk <= 3) o.sk = sk;
  return Object.keys(o).length ? o : null;
};
const cleanTitle = (v) => int(v, -1, NTITLES - 1, -1);
const out = (msg, ...targets) => {
  const text = JSON.stringify(msg);
  for (const t of targets) if (t && t.readyState === 1) t.send(text);
};
const everyone = (room) => [room.host, room.guest, ...room.specs.keys()];
const specNames = (room) => [...room.specs.values()];
const status = (room) => (!room.guest ? 'wait' : room.fight ? 'fight' : 'ready');

// 방 안 사람 모두에게 닉네임·관전자 변화 알림
const notify = (room) =>
  out({ t: 'info', nicks: room.nicks, st: status(room), specs: specNames(room), looks: room.looks, tts: room.tts }, ...everyone(room));

const roomList = () =>
  [...rooms.values()]
    .sort((a, b) => ['wait', 'ready', 'fight'].indexOf(status(a)) - ['wait', 'ready', 'fight'].indexOf(status(b)) || b.made - a.made)
    .slice(0, 50)
    .map((r) => ({
      c: r.code, n: r.title, h: r.nicks[0], g: r.nicks[1], st: status(r),
      sp: r.specs.size, rd: r.rd, w: r.w, ch: r.sel
    }));

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });

wss.on('connection', (ws) => {
  let room = null, pz = null, role = '', count = 0, windowStart = Date.now(), badTries = 0;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});

  const fail = (msg) => {
    if (++badTries >= 12) return ws.close(1008, 'too many tries');
    out({ t: 'err', msg }, ws);
  };

  ws.on('message', (data) => {
    const now = Date.now();
    if (now - windowStart > 1000) { windowStart = now; count = 0; }
    if (++count > 200) return ws.close(1008, 'too many messages');
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    // ---- 광장 메시지 (방 메시지보다 먼저 처리) ----
    if (m.t.charCodeAt(0) === 112 /* 'p' */ && m.t.length <= 5) {
      if (m.t === 'plist') return out({ t: 'pls', ch: plazaList() }, ws);
      if (m.t === 'pjoin') {
        if (room || pz) return;
        const c = PCH[int(m.ch, 0, PCH.length - 1, 0)];
        const id = c.next++;
        const lk = cleanLook(m.lk);
        c.socks.set(id, ws);
        if (!c.core.join(id, { nick: clean(m.nick, 10, '손님'), ci: int(m.c, 0, NCHARS - 1, 0), lk, tt: cleanTitle(m.tt) })) {
          c.socks.delete(id);
          return out({ t: 'err', msg: '그 광장은 꽉 찼어. 다른 채널로 가 봐!' }, ws);
        }
        pz = { c, id };
        return;
      }
      if (!pz) return;
      if (m.t === 'plv') { pz.c.core.leave(pz.id); pz.c.socks.delete(pz.id); pz = null; return; }
      return pz.c.core.msg(pz.id, m, Date.now());
    }

    // ---- 아직 방에 없는 연결: 목록 보기, 방 만들기, 참가, 관전 ----
    if (!room) {
      if (m.t === 'list') return out({ t: 'rooms', list: roomList() }, ws);
      if (m.t === 'create') {
        if (rooms.size >= MAX_ROOMS) return fail('지금은 방이 꽉 찼어. 잠시 후 다시 해 줘.');
        const code = newCode();
        const nick = clean(m.nick, 10, '방장');
        room = {
          code, title: clean(m.title, 20, `${nick}의 방`), host: ws, guest: null,
          specs: new Map(), nicks: [nick, ''], sel: [0, 1], ready: [false, false], looks: [null, null], tts: [-1, -1],
          fight: false, start: null, rd: 1, w: [0, 0], made: Date.now()
        };
        role = 'host';
        rooms.set(code, room);
        return out({ t: 'room', role, code, title: room.title, nicks: room.nicks, looks: room.looks, tts: room.tts }, ws);
      }
      const found = (m.t === 'join' || m.t === 'watch') ? rooms.get(String(m.code).toUpperCase()) : null;
      if (m.t === 'join') {
        if (!found) return fail('그런 코드의 방이 없어. 코드를 확인해 줘.');
        if (found.guest) return fail('이미 두 명이 있는 방이야. 관전은 할 수 있어.');
        room = found;
        role = 'guest';
        room.guest = ws;
        room.nicks[1] = clean(m.nick, 10, '도전자');
        out({ t: 'room', role, code: room.code, title: room.title, nicks: room.nicks, looks: room.looks, tts: room.tts }, ws);
        out({ t: 'peer', nick: room.nicks[1] }, room.host);
        return notify(room);
      }
      if (m.t === 'watch') {
        if (!found) return fail('그런 코드의 방이 없어. 코드를 확인해 줘.');
        if (found.specs.size >= MAX_SPECS) return fail('관전 자리가 꽉 찼어.');
        room = found;
        role = 'spec';
        room.specs.set(ws, clean(m.nick, 10, '관전자'));
        out({
          t: 'room', role, code: room.code, title: room.title, nicks: room.nicks, looks: room.looks, tts: room.tts,
          sel: room.sel, ready: room.ready, st: status(room), specs: specNames(room)
        }, ws);
        if (room.fight && room.start) out(room.start, ws); // 진행 중인 경기 화면 맞추기
        return notify(room);
      }
      return;
    }

    // ---- 방 안: 역할별로 허용된 메시지만 전달 ----
    if (role === 'host') {
      const to = [room.guest, ...room.specs.keys()];
      if (m.t === 's') {
        if (Array.isArray(m.f) && m.f.length === 2) {
          room.w = [int(m.f[0] && m.f[0].wn, 0, 9, 0), int(m.f[1] && m.f[1].wn, 0, 9, 0)];
          room.rd = int(m.rd, 1, 99, 1);
        }
        return out(m, ...to);
      }
      if (m.t === 'sel') {
        room.sel[0] = int(m.c, 0, NCHARS - 1, 0);
        room.ready[0] = !!m.r;
        room.looks[0] = cleanLook(m.lk); room.tts[0] = cleanTitle(m.tt);
        return out({ t: 'sel', c: room.sel[0], r: room.ready[0], o: 0, lk: room.looks[0], tt: room.tts[0] }, ...to);
      }
      if (m.t === 'start') {
        const sel = Array.isArray(m.sel) ? [int(m.sel[0], 0, NCHARS - 1, 0), int(m.sel[1], 0, NCHARS - 1, 1)] : [0, 1];
        room.fight = true; room.start = { t: 'start', sel, lk: room.looks, tt: room.tts }; room.rd = 1; room.w = [0, 0];
        out(room.start, ...to);
        return notify(room);
      }
      if (m.t === 'lobby') {
        room.fight = false; room.start = null; room.ready = [false, false];
        out({ t: 'lobby' }, ...to);
        return notify(room);
      }
      if (m.t === 'away') return out({ t: 'away', v: !!m.v }, ...to);
    } else if (role === 'guest') {
      if (m.t === 'sel') {
        room.sel[1] = int(m.c, 0, NCHARS - 1, 1);
        room.ready[1] = !!m.r;
        room.looks[1] = cleanLook(m.lk); room.tts[1] = cleanTitle(m.tt);
        return out({ t: 'sel', c: room.sel[1], r: room.ready[1], o: 1, lk: room.looks[1], tt: room.tts[1] }, room.host, ...room.specs.keys());
      }
      if (m.t === 'k') return out({ t: 'k', a: String(m.a), d: m.d ? 1 : 0 }, room.host);
      if (m.t === 'up') return out({ t: 'up' }, room.host);
      if (m.t === 'qa') return out({ t: 'qa', n: int(m.n, 0, 3, 0) }, room.host);
    } else if (role === 'spec') {
      // 관전자는 응원 이모지만 보낼 수 있다 (0.7초에 한 번)
      if (m.t === 'emo' && now - (ws.lastEmo || 0) >= 700) {
        ws.lastEmo = now;
        out({ t: 'emo', e: int(m.e, 0, NEMO - 1, 0), n: room.specs.get(ws) }, room.host, room.guest, ...room.specs.keys());
      }
    }
    // 그 밖에 관전자가 보낸 메시지는 무시
  });

  ws.on('close', () => {
    if (pz) { pz.c.core.leave(pz.id); pz.c.socks.delete(pz.id); pz = null; }
    if (!room) return;
    if (role === 'host') {
      rooms.delete(room.code);
      const rest = [room.guest, ...room.specs.keys()];
      out({ t: 'err', msg: '방장이 나가서 방이 닫혔어.', fatal: true }, ...rest);
      rest.forEach((w) => w && w.close());
    } else if (role === 'guest' && room.guest === ws) {
      room.guest = null;
      room.nicks[1] = '';
      room.looks[1] = null; room.tts[1] = -1;
      room.ready = [false, false];
      room.fight = false;
      room.start = null;
      out({ t: 'left' }, room.host);
      out({ t: 'lobby' }, ...room.specs.keys());
      notify(room);
    } else if (role === 'spec') {
      room.specs.delete(ws);
      notify(room);
    }
    room = null;
  });
});

// 끊어진 연결 정리
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.alive) return ws.terminate();
    ws.alive = false;
    ws.ping();
  });
}, 25000);

server.listen(PORT, '0.0.0.0', () => console.log(`IRON FIST server on ${PORT} (계정 저장소: ${accounts.storeKind})`));
