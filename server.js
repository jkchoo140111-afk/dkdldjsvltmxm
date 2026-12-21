// 아이언 피스트 온라인 서버: 게임 페이지를 보여주고, 같은 방 두 사람의 메시지를 전달한다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'));

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (url !== '/' && url !== '/index.html') { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(PAGE);
});

const rooms = new Map(); // code -> { title, host, guest }
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0 O 1 I 제외
const newCode = () => {
  let code;
  do code = Array.from({ length: 5 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
  while (rooms.has(code));
  return code;
};
const clean = (v, max, fallback) =>
  [...String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '').trim()].slice(0, max).join('') || fallback;
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

// 방 안에서 전달해 줄 메시지 종류
const FROM_HOST = new Set(['sel', 'start', 'lobby', 's', 'away']);
const FROM_GUEST = new Set(['sel', 'k', 'up', 'qa']);

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });

wss.on('connection', (ws) => {
  let room = null, role = '', count = 0, windowStart = Date.now(), badJoins = 0;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});

  ws.on('message', (data) => {
    const now = Date.now();
    if (now - windowStart > 1000) { windowStart = now; count = 0; }
    if (++count > 200) return ws.close(1008, 'too many messages');
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    if (!room) {
      if (m.t === 'create') {
        if (rooms.size >= 200) return send(ws, { t: 'err', msg: '지금은 방이 꽉 찼어. 잠시 후 다시 해 줘.' });
        const code = newCode();
        const nick = clean(m.nick, 10, '방장');
        room = { code, title: clean(m.title, 20, `${nick}의 방`), host: ws, guest: null, nicks: [nick, ''] };
        role = 'host';
        rooms.set(code, room);
        send(ws, { t: 'room', role, code, title: room.title, nicks: room.nicks });
      } else if (m.t === 'join') {
        const found = rooms.get(String(m.code).toUpperCase());
        if (!found || found.guest) {
          if (++badJoins >= 10) return ws.close(1008, 'too many tries');
          return send(ws, { t: 'err', msg: found ? '이미 두 명이 있는 방이야.' : '그런 코드의 방이 없어. 코드를 확인해 줘.' });
        }
        room = found;
        role = 'guest';
        room.guest = ws;
        room.nicks[1] = clean(m.nick, 10, '도전자');
        send(ws, { t: 'room', role, code: room.code, title: room.title, nicks: room.nicks });
        send(room.host, { t: 'peer', nick: room.nicks[1] });
      }
      return;
    }

    const allowed = role === 'host' ? FROM_HOST : FROM_GUEST;
    if (allowed.has(m.t)) send(role === 'host' ? room.guest : room.host, m);
  });

  ws.on('close', () => {
    if (!room) return;
    if (role === 'host') {
      rooms.delete(room.code);
      send(room.guest, { t: 'err', msg: '방장이 나가서 방이 닫혔어.' });
      if (room.guest) room.guest.close();
    } else if (room.guest === ws) {
      room.guest = null;
      room.nicks[1] = '';
      send(room.host, { t: 'left' });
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

server.listen(PORT, '0.0.0.0', () => console.log(`IRON FIST server on ${PORT}`));
