'use strict';
/* 광장 규칙 코어: 서버(server.js)와 혼자 연습(index.html)이 똑같이 쓴다.
   createPlaza(send) -> { join, leave, msg, tick, size, list }
   send(id, 메시지) 로 각 참가자에게 이벤트를 보낸다. 시간은 tick(now)의 now(ms)만 쓴다. */
(function (g) {
  const R = 24, TICK = 50, CAP = 12, NCHARS = 5;
  const ST = { hp: [100, 94, 112, 98, 88], pow: [1, 1, 1.06, .96, .88], cd: [1, .92, 1.1, .95, .72] };
  const ULT = { hit: [340, 300, 500, 270, 240], rng: [5, 5.6, 6.4, 5.2, 5], dmg: 36 };
  const ATK = {
    lp: { dmg: 6, hit: 150, cd: 280, rng: 2.1, arc: .95, kb: .5, stun: 240 },
    rp: { dmg: 9, hit: 200, cd: 400, rng: 2.3, arc: .95, kb: .9, stun: 320 },
    lk: { dmg: 10, hit: 230, cd: 460, rng: 2.5, arc: 1.05, kb: 1.1, stun: 360 },
    rk: { dmg: 14, hit: 290, cd: 680, rng: 2.65, arc: 1.15, kb: 2, stun: 500 }
  };
  const SPEED = 7.2, DASH = 13;
  const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  const r2 = (v) => Math.round(v * 100) / 100;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const cleanNick = (v) => [...String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '').trim()].slice(0, 10).join('') || '손님';

  function createPlaza(send) {
    const P = new Map();
    let T = 0;
    const emit = (msg, except) => { for (const p of P.values()) if (p.id !== except) send(p.id, msg); };
    const spawnPos = () => { const a = Math.random() * Math.PI * 2, r = 6 + Math.random() * 10; return [Math.sin(a) * r, Math.cos(a) * r]; };
    const pub = (p) => ({ id: p.id, nick: p.nick, ci: p.ci, lk: p.lk, tt: p.tt, kos: p.kos, deaths: p.deaths, x: r2(p.x), z: r2(p.z), a: r2(p.a), hp: Math.round(p.hp), max: p.max, ult: Math.round(p.ult), dead: p.deadUntil > T });

    function join(id, info) {
      info = info || {};
      if (P.size >= CAP || P.has(id)) return null;
      const [x, z] = spawnPos();
      const ci = Math.round(num(info.ci, 0, NCHARS - 1, 0));
      const p = {
        id, nick: cleanNick(info.nick), ci, lk: info.lk || null, tt: Math.round(num(info.tt, -1, 99, -1)),
        x, z, a: 0, hp: ST.hp[ci], max: ST.hp[ci], ult: 30, kos: 0, deaths: 0, streak: 0,
        atk: null, hitAt: 0, atkUntil: 0, dodgeUntil: 0, dodgeCd: 0, stunUntil: 0, inv: T + 2000, armor: 0, deadUntil: 0,
        lastDmg: T, chainBy: 0, chainN: 0, chainT: 0, stallUntil: 0, emoT: 0, lastPm: T, corrT: 0, bud: .4, chatT: 0, chatLog: []
      };
      P.set(id, p);
      send(id, { t: 'pw', me: id, players: [...P.values()].map(pub), R });
      emit({ t: 'pj', p: pub(p) }, id);
      return p;
    }
    function leave(id) { if (P.delete(id)) emit({ t: 'pl', id }); }

    const idle = (p) => p.deadUntil <= T && p.stunUntil <= T && p.stallUntil <= T;

    function pm(p, m, N) {
      if (!idle(p)) return;
      const x = num(m.x, -R - 3, R + 3, p.x), z = num(m.z, -R - 3, R + 3, p.z);
      p.a = num(m.a, -10, 10, p.a);
      /* 이동 속도 검사: 진짜 시계 기준 "이동 예산"을 쓴다. 네트워크가 잠깐 늦어서 메시지가 몰려도 안 튕기고, 오래 보면 최고 속도를 못 넘는다. */
      const rate = (p.dodgeUntil > T ? DASH : SPEED) * 1.3;
      const el = Math.max(0, Math.min(.5, (N - p.lastPm) / 1000)); p.lastPm = N;
      p.bud = Math.min(rate * .6, (p.bud || 0) + rate * el);
      let dx = x - p.x, dz = z - p.z; const d = Math.hypot(dx, dz);
      if (d > p.bud + .02) {
        const k = p.bud / d; dx *= k; dz *= k;
        if (d - p.bud > .7 && N - p.corrT > 400) { p.corrT = N; send(p.id, { t: 'pu', x: r2(p.x + dx), z: r2(p.z + dz) }); }
        p.bud = 0;
      } else p.bud -= d;
      p.x += dx; p.z += dz;
      const r = Math.hypot(p.x, p.z); if (r > R) { p.x *= R / r; p.z *= R / r; }
    }
    function pa(p, m) {
      if (!idle(p) || p.atkUntil > T) return;
      if (m.a != null) p.a = num(m.a, -10, 10, p.a);
      const k = m.k;
      if (k === 'ult') {
        if (p.ult < 100) return;
        p.ult = 0; const hit = ULT.hit[p.ci];
        p.atk = 'ult'; p.hitAt = T + hit; p.atkUntil = T + hit + 500; p.armor = T + hit + 150;
        emit({ t: 'pa', id: p.id, k: 'ult', a: r2(p.a) });
        return;
      }
      const A = ATK[k]; if (!A) return;
      if (p.ci === 4 && Math.random() < .12) { p.stallUntil = T + 650; emit({ t: 'pst', id: p.id }); return; } /* 허승유: 가끔 멈칫 */
      const cd = ST.cd[p.ci];
      p.atk = k; p.hitAt = T + A.hit * cd; p.atkUntil = T + A.cd * cd;
      emit({ t: 'pa', id: p.id, k, a: r2(p.a) });
    }
    function pd(p, m) {
      if (!idle(p) || p.dodgeCd > T || (p.atk === 'ult' && p.atkUntil > T)) return;
      p.dodgeUntil = T + 420; p.dodgeCd = T + 900; p.atk = null; p.hitAt = 0; p.atkUntil = 0;
      emit({ t: 'pdg', id: p.id, dx: r2(num(m.dx, -1, 1, 0)), dz: r2(num(m.dz, -1, 1, 0)) });
    }
    function pe(p, m) {
      const e = Math.round(num(m.e, 0, 5, -1));
      if (e < 0 || T - p.emoT < 900) return;
      p.emoT = T; emit({ t: 'pe', id: p.id, e });
    }
    const BAD = /시발|씨발|ㅅㅂ|ㅆㅂ|병신|ㅂㅅ|지랄|좆|개새끼|fuck|shit/gi;
    function pc(p, m, N) {
      let s = typeof m.s === 'string' ? m.s : '';
      s = s.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!s) return;
      /* 도배 막기: 0.8초에 한 번, 10초에 6개까지 */
      p.chatLog = (p.chatLog || []).filter((t) => N - t < 10000);
      if (N - (p.chatT || 0) < 800 || p.chatLog.length >= 6) return;
      p.chatT = N; p.chatLog.push(N);
      emit({ t: 'pch', id: p.id, s: s.replace(BAD, '♡') });
    }
    function msg(id, m, now) {
      const p = P.get(id); if (!p || !m || typeof m !== 'object') return;
      const N = Number.isFinite(now) ? now : T;
      if (m.t === 'pc') pc(p, m, N); else if (m.t === 'pm') pm(p, m, N); else if (m.t === 'pa') pa(p, m); else if (m.t === 'pd') pd(p, m); else if (m.t === 'pe') pe(p, m);
    }

    function hurt(a, v, dmg, kb, stun, nx, nz, isUlt) {
      if (T - v.chainT > 1300 || v.chainBy !== a.id) { v.chainBy = a.id; v.chainN = 0; }
      v.chainN++; v.chainT = T;
      dmg *= Math.pow(.85, Math.min(v.chainN - 1, 4));
      if (v.chainN >= 4) { v.inv = T + 900; v.chainN = 0; } /* 4연타 후 잠깐 무적: 무한 연타 방지 */
      dmg = Math.max(1, Math.round(dmg));
      v.hp -= dmg; v.lastDmg = T;
      a.ult = Math.min(100, a.ult + dmg * .9); v.ult = Math.min(100, v.ult + dmg * .7);
      const armored = v.armor > T;
      if (!armored) {
        v.stunUntil = T + stun;
        if (v.atk && v.atk !== 'ult') { v.atk = null; v.hitAt = 0; v.atkUntil = T; }
        v.x += nx * kb; v.z += nz * kb;
        const r = Math.hypot(v.x, v.z); if (r > R) { v.x *= R / r; v.z *= R / r; }
      }
      emit({ t: 'ph', id: v.id, by: a.id, d: dmg, x: r2(v.x), z: r2(v.z), hp: Math.max(0, Math.round(v.hp)), stun: armored ? 0 : stun, u: isUlt ? 1 : 0 });
      if (v.hp <= 0) ko(a, v);
    }
    function ko(a, v) {
      v.hp = 0; v.deadUntil = T + 3200; v.deaths++; v.streak = 0; v.atk = null; v.hitAt = 0;
      a.kos++; a.streak++; a.ult = Math.min(100, a.ult + 15); a.hp = Math.min(a.max, a.hp + 12);
      emit({ t: 'pko', id: v.id, by: a.id, k: a.kos, s: a.streak, dd: v.deaths });
    }
    function respawn(p) {
      p.deadUntil = 0; p.hp = p.max; [p.x, p.z] = spawnPos(); p.inv = T + 2200; p.ult = Math.min(p.ult, 40);
      p.stunUntil = 0; p.lastDmg = T; p.lastPm = T;
      emit({ t: 'prs', id: p.id, x: r2(p.x), z: r2(p.z) });
    }
    function resolve(p) {
      const k = p.atk; p.atk = null; p.hitAt = 0;
      if (k === 'ult') {
        const rng = ULT.rng[p.ci];
        emit({ t: 'px', id: p.id, x: r2(p.x), z: r2(p.z), r: rng, ci: p.ci });
        for (const v of P.values()) {
          if (v === p || v.deadUntil > T || v.inv > T || v.dodgeUntil > T) continue;
          const dx = v.x - p.x, dz = v.z - p.z, d = Math.hypot(dx, dz);
          if (d > rng) continue;
          hurt(p, v, ULT.dmg * ST.pow[p.ci] * (1 - d / rng * .35), 4, 900, dx / (d || 1), dz / (d || 1), true);
        }
        return;
      }
      const A = ATK[k]; if (!A) return;
      let best = null, bd = 1e9;
      for (const v of P.values()) {
        if (v === p || v.deadUntil > T || v.inv > T || v.dodgeUntil > T) continue;
        const dx = v.x - p.x, dz = v.z - p.z, d = Math.hypot(dx, dz);
        if (d > A.rng) continue;
        if (d > .5 && Math.abs(wrap(Math.atan2(dx, dz) - p.a)) > A.arc) continue;
        if (d < bd) { bd = d; best = v; }
      }
      if (best) {
        const dx = best.x - p.x, dz = best.z - p.z, d = Math.hypot(dx, dz) || 1;
        hurt(p, best, A.dmg * ST.pow[p.ci], A.kb, A.stun, dx / d, dz / d, false);
      }
    }

    function tick(now) {
      const dt = T ? Math.min(.2, (now - T) / 1000) : TICK / 1000; T = now;
      for (const p of P.values()) {
        if (p.deadUntil && p.deadUntil <= T) respawn(p);
        if (p.deadUntil > T) continue;
        if (p.atk && p.hitAt && p.hitAt <= T) resolve(p);
        p.ult = Math.min(100, p.ult + 1.2 * dt);
        if (T - p.lastDmg > 6000 && p.hp < p.max) p.hp = Math.min(p.max, p.hp + 4 * dt);
      }
      if (!P.size) return;
      const s = [];
      for (const p of P.values())
        s.push([p.id, r2(p.x), r2(p.z), r2(p.a), Math.round(p.hp), Math.round(p.ult),
          (p.deadUntil > T ? 1 : 0) | (p.dodgeUntil > T ? 2 : 0) | (p.stunUntil > T ? 4 : 0) | (p.inv > T ? 8 : 0) | (p.stallUntil > T ? 16 : 0)]);
      emit({ t: 'ps', s });
    }
    return { join, leave, msg, tick, size: () => P.size, get: (id) => P.get(id) };
  }
  const API = { createPlaza, R, TICK, CAP, NCHARS, ST, ULT, ATK };
  if (typeof module === 'object' && module.exports) module.exports = API; else g.PZCORE = API;
})(typeof window !== 'undefined' ? window : globalThis);

