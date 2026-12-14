const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("101 Okey WebSocket Sunucusu Calisiyor");
});

const wss = new WebSocketServer({ server });
const rooms = new Map(); // roomCode -> RoomState

function getOrCreateRoom(code) {
  const key = String(code || "GENEL").trim().toUpperCase().slice(0, 8) || "GENEL";
  if (!rooms.has(key)) {
    rooms.set(key, {
      code: key,
      clients: new Map(), // ws -> { seat, name }
      seats: [null, null, null, null], // { name, isBot }
      N: 3,
      S: null,
      H: null,
      botTimer: null
    });
  }
  return rooms.get(key);
}

const isJ = (S, t) => !t.f && t.c === S.o.c && t.n === S.o.n;
const eff = (S, t) => (t.f ? S.o : t);
const val = (S, t) => (isJ(S, t) ? 100 : eff(S, t).n);

function mkDeck() {
  const d = [];
  let id = 0;
  for (let k = 0; k < 2; k++)
    for (let c = 0; c < 4; c++)
      for (let n = 1; n <= 13; n++) d.push({ id: id++, c, n });
  d.push({ id: id++, f: 1 }, { id: id++, f: 1 });
  for (let j = d.length; j > 1; ) {
    const r = (Math.random() * j--) | 0;
    [d[j], d[r]] = [d[r], d[j]];
  }
  return d;
}

function grp(S, a) {
  const L = a.length;
  if (L < 3 || L > 13) return 0;
  const r = a.filter((t) => !isJ(S, t)).map((t) => eff(S, t));
  if (!r.length) return 0;
  if (L <= 4 && r.every((t) => t.n === r[0].n) && new Set(r.map((t) => t.c)).size === r.length) {
    return { s: r[0].n * L, c: Math.min(r[0].n, 14 - L) - 1 };
  }
  if (r.every((t) => t.c === r[0].c) && new Set(r.map((t) => t.n)).size === r.length) {
    const ns = r.map((t) => t.n);
    const mn = Math.min(...ns),
      mx = Math.max(...ns);
    if (mx - mn + 1 <= L) {
      let lj = 0;
      for (const t of a) {
        if (isJ(S, t)) lj++;
        else break;
      }
      const ex = L - (mx - mn + 1);
      const lo = Math.max(1, mx - L + 1),
        hi = Math.min(mn, 14 - L);
      const s = Math.max(lo, Math.min(hi, mn - Math.min(lj, ex)));
      return { s: L * s + (L * (L - 1)) / 2, c: s - 1, run: 1 };
    }
  }
  return 0;
}

function ord(S, g, q) {
  if (!q.run) return g.slice();
  const P = Array(g.length).fill(0),
    J = [];
  g.forEach((t) => (isJ(S, t) ? J.push(t) : (P[eff(S, t).n - q.c - 1] = t)));
  return P.map((x) => x || J.shift());
}

function sendJson(ws, obj) {
  if (ws && ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(obj));
    } catch (e) {}
  }
}

function broadcastLobby(room) {
  for (const [ws, info] of room.clients.entries()) {
    sendJson(ws, {
      type: "lobby",
      roomCode: room.code,
      yourSeat: info.seat,
      seats: room.seats,
      N: room.N,
      started: !!room.S
    });
  }
}

function startHand(room) {
  const d = mkDeck();
  const g = d.splice(d.findIndex((t) => !t.f), 1)[0];
  if (!room.S) room.S = { hand: 1, log: [], mk: {} };
  room.S.mk[room.S.hand] = room.S.log.length;

  Object.assign(room.S, {
    g,
    o: { c: g.c, n: (g.n % 13) + 1 },
    stock: d,
    dc: [[], [], [], []],
    op: [0, 0, 0, 0],
    pers: [],
    gr: [0, 1].map(() => Array.from({ length: 13 }, () => Array(13).fill(0))),
    cf: [],
    vd: 0,
    fd: 0,
    ann: -1,
    ad: {},
    tl: [],
    op0: 0,
    gp: 0,
    ann0: -1,
    bn: 0,
    over: 0,
    dsrc: null,
    msg: ""
  });

  room.H = [[], [], [], []];
  const st = (room.S.hand - 1) % 4;
  room.S.turn = st;
  room.S.drew = 1;
  for (let i = 0; i < 4; i++) {
    const cnt = i === st ? 22 : 21;
    for (let k = 0; k < cnt; k++) room.H[i].push(room.S.stock.pop());
  }
  room.S.msg = (room.seats[st]?.name || "Oyuncu " + (st + 1)) + " başlıyor";
  broadcastState(room);
  scheduleBot(room);
}

function pen(room, seat, v, w) {
  const nm = room.seats[seat]?.name || "Oyuncu " + (seat + 1);
  room.S.log.push({ tm: seat % 2, s: seat, v, w: nm + ": " + w });
  room.S.msg = nm + ": " + w + " (" + v + ")";
}

function acc(room, t) {
  return room.S.pers.some((p) => grp(room.S, p.t.concat(t)));
}

function finishHand(room, w, lastTile) {
  const S = room.S;
  S.over = 1;
  let m = 1;
  if (isJ(S, lastTile)) m *= 2;
  if (S.op[w] === "cift") m *= 2;
  if (S.op.every((x, i) => i === w || !x) && !S.op0) m *= 2;
  const wn = room.seats[w]?.name || "Oyuncu " + (w + 1);
  S.log.push({ tm: w % 2, s: w, v: -100 * m, w: wn + " bitirdi (x" + m + ")" });
  for (let i = 0; i < 4; i++) {
    if (i % 2 !== w % 2) {
      const rem = room.H[i].reduce((a, t) => a + val(S, t), 0);
      S.log.push({
        tm: i % 2,
        s: i,
        v: S.op[i] ? rem * Math.max(m, S.op[i] === "cift" ? 2 : 1) : 200 * m,
        w: room.seats[i]?.name || "Oyuncu " + (i + 1)
      });
    }
  }
  S.msg = wn + " eli bitirdi!";
  broadcastState(room);
}

function endStock(room) {
  const S = room.S;
  if (!S.op.some(Boolean)) {
    S.msg = "Kimse el açmadı, el tekrarlanıyor";
    return startHand(room);
  }
  S.over = 1;
  for (let i = 0; i < 4; i++) {
    const rem = room.H[i].reduce((a, t) => a + val(S, t), 0);
    S.log.push({
      tm: i % 2,
      s: i,
      v: S.op[i] ? rem * (S.op[i] === "cift" ? 2 : 1) : 200,
      w: room.seats[i]?.name || "Oyuncu " + (i + 1)
    });
  }
  broadcastState(room);
}

function nextTurn(room) {
  const S = room.S;
  if (!S || S.over) return;
  const prev = S.turn;
  if (S.op[prev] === "cift" && !S.op0) S.ann = -1;
  S.op0 = S.op[prev];
  S.turn = (prev + 1) % 4;
  S.drew = 0;
  S.dsrc = null;
  S.ad = {};
  S.tl = [];
  S.gp = 0;
  S.vd = 0;
  S.msg = "Sıra: " + (room.seats[S.turn]?.name || "Oyuncu " + (S.turn + 1));
  broadcastState(room);
  scheduleBot(room);
}

function scheduleBot(room) {
  clearTimeout(room.botTimer);
  const S = room.S;
  if (!S || S.over) return;
  const s = S.turn;
  if (room.seats[s]?.isBot) {
    room.botTimer = setTimeout(() => {
      if (!room.S || room.S.over || room.S.turn !== s || !room.seats[s]?.isBot) return;
      const h = room.H[s];
      if (!room.S.drew) {
        if (!room.S.stock.length) return endStock(room);
        h.push(room.S.stock.pop());
        room.S.drew = 1;
      }
      const c = h.filter((x) => !isJ(room.S, x));
      const d = c[(Math.random() * c.length) | 0] || h[0];
      h.splice(h.indexOf(d), 1);
      room.S.dc[s].push(d);
      if (isJ(room.S, d) || acc(room, d)) pen(room, s, 100, "okey ya da işleyen taş attı");
      nextTurn(room);
    }, 850);
  }
}

function handleAction(room, seat, act, p = {}) {
  const S = room.S;
  if (!S || S.over || S.turn !== seat) return;
  const prevSeat = (seat + 3) % 4;
  const tm = seat % 2;
  const isGs = (t) =>
    S.ann === seat &&
    (!S.op[seat] || (S.op[seat] === "cift" && !S.op0)) &&
    !t.f &&
    t.c === S.g.c &&
    t.n === S.g.n;
  const pr = (a, b) =>
    isJ(S, a) ||
    isJ(S, b) ||
    isGs(a) ||
    isGs(b) ||
    (eff(S, a).c === eff(S, b).c && eff(S, a).n === eff(S, b).n);

  if (act === "draw") {
    if (S.drew) return;
    let t;
    if (p.fromSide) {
      if (!S.dc[prevSeat].length) return;
      t = S.dc[prevSeat].pop();
      S.dsrc = t;
    } else {
      if (!S.stock.length) return endStock(room);
      t = S.stock.pop();
    }
    room.H[seat].push(t);
    S.drew = 1;
    S.fd = 1;
    broadcastState(room);
  } else if (act === "undo_draw") {
    if (!S.dsrc) return;
    const idx = room.H[seat].findIndex((t) => t.id === S.dsrc.id);
    if (idx < 0) return;
    room.H[seat].splice(idx, 1);
    S.dc[prevSeat].push(S.dsrc);
    S.dsrc = null;
    S.drew = 0;
    broadcastState(room);
  } else if (act === "announce_gosterge") {
    if (S.fd) return;
    if (!room.H[seat].some((t) => !t.f && t.c === S.g.c && t.n === S.g.n)) return;
    S.ann = seat;
    S.msg = (room.seats[seat]?.name || "Oyuncu") + ": Gösterge bende!";
    broadcastState(room);
  } else if (act === "open_per") {
    if (!S.drew || S.op[seat] === "cift") return;
    const groupsIds = p.groups || [];
    const allIds = groupsIds.flat();
    if (new Set(allIds).size !== allIds.length) return;
    if (!S.op[seat] && S.dsrc && !allIds.includes(S.dsrc.id)) {
      S.msg = "Yandan aldığın taşı kullanmak zorundasın";
      return broadcastState(room);
    }
    const resolved = [];
    for (const gIds of groupsIds) {
      const tiles = gIds.map((id) => room.H[seat].find((t) => t.id === id)).filter(Boolean);
      const q = grp(S, tiles);
      if (!q) return;
      resolved.push({ tiles, q });
    }
    if (!resolved.length) return;
    const GR = S.gr[tm];
    for (const item of resolved) {
      const r = GR.findIndex((row) => !row.some(Boolean));
      if (r < 0) break;
      for (let k = 0; k < item.tiles.length; k++) GR[r][item.q.c + k] = 1;
      item.tiles.forEach((t) => {
        t.by = seat;
        t.fl = 0;
      });
      S.pers.push({ t: ord(S, item.tiles, item.q), tm, r, c: item.q.c, by: seat });
      for (const t of item.tiles) {
        const i = room.H[seat].findIndex((x) => x.id === t.id);
        if (i >= 0) room.H[seat].splice(i, 1);
      }
    }
    if (!S.op[seat]) S.ann0 = S.ann;
    S.op[seat] = "per";
    if (S.ann === seat) S.ann = -1;
    broadcastState(room);
  } else if (act === "open_cift") {
    if (!S.drew || (S.op[seat] && !S.op.includes("cift"))) return;
    let pairsIds = p.pairs || [];
    if (S.op[seat]) pairsIds = pairsIds.slice(0, 4);
    const allIds = pairsIds.flat();
    if (new Set(allIds).size !== allIds.length) return;
    if (!S.op[seat] && S.dsrc && !allIds.includes(S.dsrc.id)) {
      S.msg = "Yandan aldığın taşı kullanmak zorundasın";
      return broadcastState(room);
    }
    for (const pIds of pairsIds) {
      if (pIds.length !== 2) return;
      const ts = pIds.map((id) => room.H[seat].find((t) => t.id === id)).filter(Boolean);
      if (ts.length !== 2 || !pr(ts[0], ts[1])) return;
      ts.forEach((t) => (t.by = seat));
      S.cf.push(ts);
      for (const id of pIds) {
        const i = room.H[seat].findIndex((x) => x.id === id);
        if (i >= 0) room.H[seat].splice(i, 1);
      }
    }
    if (!S.op[seat]) {
      S.ann0 = S.ann;
      S.op[seat] = "cift";
    }
    broadcastState(room);
  } else if (act === "add_meld") {
    if (!S.drew || !S.op[seat]) return;
    const meld = S.pers[p.pIdx];
    const idx = room.H[seat].findIndex((t) => t.id === p.tileId);
    if (!meld || idx < 0) return;
    const x = room.H[seat][idx];
    if (!grp(S, meld.t.concat(x))) return;
    const e = eff(S, x);
    const mn = Math.min(...meld.t.filter((t) => !isJ(S, t)).map((t) => eff(S, t).n));
    const f = isJ(S, x) ? p.q != null && p.q < meld.t.length / 2 : e.n < mn;
    const GR = S.gr[meld.tm];
    const rm = (ff) =>
      ff ? meld.c >= 1 && !GR[meld.r][meld.c - 1] : meld.c + meld.t.length <= 12 && !GR[meld.r][meld.c + meld.t.length];
    if (!rm(f)) return;
    const k = p.pIdx + (f ? "f" : "b");
    if ((S.ad[k] || 0) >= 2) return;
    S.ad[k] = (S.ad[k] || 0) + 1;
    if (f) {
      meld.c--;
      meld.t.unshift(x);
      GR[meld.r][meld.c] = 1;
    } else {
      GR[meld.r][meld.c + meld.t.length] = 1;
      meld.t.push(x);
    }
    x.by = seat;
    room.H[seat].splice(idx, 1);
    broadcastState(room);
  } else if (act === "take_joker_meld") {
    if (!S.drew) return;
    const meld = S.pers[p.pIdx];
    const idx = room.H[seat].findIndex((t) => t.id === p.tileId);
    if (!meld || idx < 0) return;
    const x = room.H[seat][idx];
    if (isJ(S, x) || !isJ(S, meld.t[p.q])) return;
    const j = meld.t[p.q];
    if (j.by % 2 !== seat % 2) pen(room, j.by, 100, "okeyi yerden aldılar");
    meld.t[p.q] = x;
    x.by = seat;
    j.fl = 0;
    room.H[seat][idx] = j;
    broadcastState(room);
  } else if (act === "take_joker_cift") {
    if (!S.drew) return;
    const pair = S.cf[p.ci];
    const idx = room.H[seat].findIndex((t) => t.id === p.tileId);
    if (!pair || idx < 0) return;
    const x = room.H[seat][idx],
      j = pair[p.q],
      o = pair[1 - p.q];
    if (!isJ(S, j) || isJ(S, x) || !pr(x, o)) return;
    if (j.by % 2 !== seat % 2) pen(room, j.by, 100, "okeyi yerden aldılar");
    pair[p.q] = x;
    x.by = seat;
    room.H[seat][idx] = j;
    broadcastState(room);
  } else if (act === "discard") {
    if (!S.drew) return;
    const idx = room.H[seat].findIndex((t) => t.id === p.tileId);
    if (idx < 0) return;
    const t = room.H[seat][idx];
    if (S.dsrc && room.H[seat].some((h) => h.id === S.dsrc.id)) {
      S.msg = "Yandan aldığın taşı yere koy ya da geri bırak";
      return broadcastState(room);
    }
    if (S.op[seat] && !S.vd) {
      const c = S.op[seat] === "cift";
      const n = c
        ? S.cf.filter((prItem) => prItem[0].by === seat).length
        : S.pers.filter((prItem) => prItem.by === seat).reduce((a, prItem) => a + (grp(S, prItem.t).s || 0), 0);
      if (n < (c ? 5 : 101)) {
        S.msg = "Elin henüz açılmadı: " + (c ? "5 çifte" : "101 puana") + " ulaş";
        return broadcastState(room);
      }
      S.vd = 1;
      if (n > (c ? 6 : 150)) {
        S.bn = 1;
        S.log.push({
          tm,
          s: seat,
          v: -100,
          w: (room.seats[seat]?.name || "Oyuncu") + ": " + (c ? "7 çift" : "150 üstü") + " ödülü"
        });
      }
    }
    S.fd = 1;
    room.H[seat].splice(idx, 1);
    if (!room.H[seat].length) {
      if (!S.op[seat]) {
        room.H[seat].push(t);
        S.msg = "Bitirmek için önce el açmalısın";
        return broadcastState(room);
      }
      return finishHand(room, seat, t);
    }
    S.dc[seat].push(t);
    if (isJ(S, t) || acc(room, t)) pen(room, seat, 100, "okey ya da işleyen taş attı");
    nextTurn(room);
  }
}

function broadcastState(room) {
  const S = room.S;
  if (!S) return;
  const names = room.seats.map((s, i) => (s ? s.name : "Koltuk " + (i + 1)));
  const handCounts = room.H.map((h) => h.length);

  for (const [ws, info] of room.clients.entries()) {
    sendJson(ws, {
      type: "state",
      view: {
        mySeat: info.seat,
        myHand: room.H[info.seat] || [],
        hand: S.hand,
        N: room.N,
        log: S.log,
        mk: S.mk,
        g: S.g,
        o: S.o,
        stockCount: S.stock.length,
        handCounts,
        dc: S.dc,
        op: S.op,
        op0: S.op0,
        pers: S.pers,
        gr: S.gr,
        cf: S.cf,
        turn: S.turn,
        drew: S.drew,
        fd: S.fd,
        ann: S.ann,
        over: S.over,
        msg: S.msg,
        names
      }
    });
  }
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url || "/", "http://localhost");
  const room = getOrCreateRoom(url.searchParams.get("room"));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (e) {
      return;
    }

    if (msg.type === "join") {
      const name = String(msg.name || "Oyuncu").trim().slice(0, 16) || "Oyuncu";
      let seat = room.seats.findIndex((s) => !s || s.isBot);
      if (seat === -1) {
        return sendJson(ws, { type: "err", msg: "Masa dolu (4/4)." });
      }
      room.seats[seat] = { name, isBot: false };
      room.clients.set(ws, { seat, name });
      broadcastLobby(room);
      if (room.S) broadcastState(room);
      return;
    }

    const info = room.clients.get(ws);
    if (!info) return;

    if (msg.type === "take_seat") {
      const target = msg.target;
      if (target >= 0 && target < 4 && (!room.seats[target] || room.seats[target].isBot)) {
        room.seats[info.seat] = null;
        room.seats[target] = { name: info.name, isBot: false };
        info.seat = target;
        broadcastLobby(room);
        if (room.S) broadcastState(room);
      }
    } else if (msg.type === "chat") {
      const t = String(msg.t || "").trim().slice(0, 200);
      if (!t) return;
      const payload = { type: "chat", msg: { f: info.name, t } };
      for (const cws of room.clients.keys()) sendJson(cws, payload);
    } else if (msg.type === "start_game") {
      room.N = Math.max(1, Math.min(11, Number(msg.N) || 3));
      const botNames = ["1. Bot", "2. Bot", "3. Bot", "4. Bot"];
      for (let i = 0; i < 4; i++) {
        if (!room.seats[i]) room.seats[i] = { name: botNames[i], isBot: true };
      }
      room.S = { hand: 1, log: [], mk: {} };
      startHand(room);
    } else if (msg.type === "action") {
      handleAction(room, info.seat, msg.act, msg.payload);
    } else if (msg.type === "next_hand") {
      if (room.S && room.S.over && room.S.hand < room.N) {
        room.S.hand++;
        startHand(room);
      }
    }
  });

  ws.on("close", () => {
    const info = room.clients.get(ws);
    if (!info) return;
    room.clients.delete(ws);
    if (room.seats[info.seat] && !room.seats[info.seat].isBot) {
      room.seats[info.seat] = { name: info.name + " (Bot)", isBot: true };
    }
    broadcastLobby(room);
    scheduleBot(room);
  });
});

server.listen(PORT, () => {
  console.log("101 Okey Sunucusu dinleniyor: port " + PORT);
});
