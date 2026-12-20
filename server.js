// 逆襲修仙：廢柴系統覺醒 — 最小可用多人遊戲後端
// Node.js + WebSocket（ws），無資料庫，帳號存在 JSON 檔。
// 功能：註冊／登入（bcrypt 雜湊密碼，絕不明文存）、大廳線上玩家列表、
// 聊天室、組隊（最多 4 人）、組隊打關卡同步（開關卡、玩家狀態、Boss 血量、結算）。
//
// ⚠️ 免費版限制（見 README）：
//  - Render 免費版檔案系統是暫存的，服務休眠／重啟後 data/users.json 會遺失，
//    帳號要重註冊。正式用請接 Render 免費 Postgres（30 天到期）或 Supabase。
//  - 單一進程、記憶體內狀態，重啟後線上列表／隊伍／關卡全部清空。
//  - 本後端不處理遊戲內付費（轉職 US$9 等）；那是遊戲客戶端的設定顯示，
//    不要把信用卡資料送到這台伺服器。
"use strict";

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || "dev-only-change-me";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const MAX_PARTY_SIZE = Number(process.env.MAX_PARTY_SIZE || 4);
// GM 帳號：只用環境變數 GM_USERNAMES（逗號分隔的帳號名）判斷，
// 絕對不要把 GM 帳號或密碼寫進程式碼、GitHub 或遊戲前端。
// Render 上部署後，在 Dashboard → Environment 設定 GM_USERNAMES 後重新部署才生效。
const GM_USERNAMES = String(process.env.GM_USERNAMES || "")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
function isGMUsername(username) {
  return GM_USERNAMES.includes(String(username || "").toLowerCase());
}
function applyGMFlag(user) {
  const flag = isGMUsername(user.username);
  if (user.isGM !== flag) { user.isGM = flag; saveUsers(users); }
  else user.isGM = flag;
  return user;
}
const USERS_FILE = path.join(DATA_DIR, "users.json");

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- 帳號儲存（JSON 檔，密碼只存 bcrypt 雜湊） ----------
function loadUsers() {
  try {
    const raw = fs.readFileSync(USERS_FILE, "utf8");
    const data = JSON.parse(raw);
    return Array.isArray(data.users) ? data.users : [];
  } catch {
    return [];
  }
}
function saveUsers(users) {
  const tmp = USERS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ users }, null, 2), "utf8");
  fs.renameSync(tmp, USERS_FILE);
}
let users = loadUsers();
const findUser = (username) =>
  users.find((u) => u.username.toLowerCase() === String(username).toLowerCase());

// 登入 token：HMAC 簽名的 base64（username.到期時間.簽名），無狀態、可驗證。
function signToken(username) {
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 天
  const payload = `${username}.${exp}`;
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("hex");
  return Buffer.from(`${payload}.${sig}`).toString("base64url");
}
function verifyToken(token) {
  try {
    const decoded = Buffer.from(String(token), "base64url").toString("utf8");
    const [username, exp, sig] = decoded.split(".");
    if (!username || !exp || !sig) return null;
    if (Number(exp) < Date.now()) return null;
    const expect = crypto.createHmac("sha256", SESSION_SECRET).update(`${username}.${exp}`).digest("hex");
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    return findUser(username) || null;
  } catch {
    return null;
  }
}

// ---------- 記憶體內狀態：線上玩家、隊伍、關卡 ----------
const online = new Map(); // username -> { ws, nickname, level, job, partyId }
const parties = new Map(); // partyId -> { id, leader, members: [username], stage: null }
const stages = new Map(); // partyId -> { stageId, bossHp, bossMaxHp, players: { username: {hp, x, y} } }
let nextPartyId = 1;

function publicProfile(u) {
  return { username: u.username, nickname: u.nickname, level: u.level, job: u.job || "無", isGM: !!u.isGM };
}
function lobbyList() {
  return [...online.values()].map((p) => publicProfile(p.user));
}
function broadcast(obj, exceptWs) {
  const msg = JSON.stringify(obj);
  for (const p of online.values()) {
    if (p.ws !== exceptWs && p.ws.readyState === 1) p.ws.send(msg);
  }
}
function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function partyMembers(partyId) {
  const party = parties.get(partyId);
  return party ? party.members.map((name) => online.get(name)).filter(Boolean) : [];
}
function broadcastParty(partyId, obj) {
  const msg = JSON.stringify(obj);
  for (const p of partyMembers(partyId)) {
    if (p.ws.readyState === 1) p.ws.send(msg);
  }
}
function leaveParty(username) {
  const p = online.get(username);
  if (!p || !p.partyId) return;
  const party = parties.get(p.partyId);
  if (!party) { p.partyId = null; return; }
  party.members = party.members.filter((m) => m !== username);
  broadcastParty(party.id, { type: "party_update", party: partyView(party) });
  if (party.members.length === 0) {
    parties.delete(party.id);
    stages.delete(party.id);
  } else if (party.leader === username) {
    party.leader = party.members[0];
    broadcastParty(party.id, { type: "party_update", party: partyView(party) });
  }
  p.partyId = null;
}
function partyView(party) {
  return {
    id: party.id,
    leader: party.leader,
    members: party.members.map((name) => {
      const o = online.get(name);
      return o ? publicProfile(o.user) : { username: name };
    }),
  };
}

// ---------- 訊息處理 ----------
// 客戶端每則訊息都是 JSON：{ type, ... }
// 未登入只能用：register / login / ping
// 登入後可用：chat / party_create / party_join / party_leave / party_invite /
//             party_invite_accept / profile_update / stage_start / stage_state /
//             stage_boss_hit / stage_complete / logout
function handleMessage(ws, ctx, msg) {
  const { type } = msg;

  if (type === "ping") return send(ws, { type: "pong", time: Date.now() });

  if (type === "register") {
    const username = String(msg.username || "").trim();
    const nickname = String(msg.nickname || username).trim();
    const password = String(msg.password || "");
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username))
      return send(ws, { type: "error", code: "bad_username", message: "帳號限 3–20 字英數字底線" });
    if (password.length < 6)
      return send(ws, { type: "error", code: "bad_password", message: "密碼至少 6 碼" });
    if (findUser(username))
      return send(ws, { type: "error", code: "user_exists", message: "帳號已被註冊" });
    const user = { username, nickname, passwordHash: bcrypt.hashSync(password, 10), level: 1, job: "無", createdAt: new Date().toISOString(), isGM: isGMUsername(username), muted: false };
    users.push(user);
    saveUsers(users);
    return send(ws, { type: "registered", username, nickname });
  }

  if (type === "login") {
    const user = findUser(msg.username || "");
    if (!user || !bcrypt.compareSync(String(msg.password || ""), user.passwordHash))
      return send(ws, { type: "error", code: "bad_login", message: "帳號或密碼錯誤" });
    applyGMFlag(user);
    if (online.has(user.username))
      return send(ws, { type: "error", code: "already_online", message: "此帳號已在別處登入" });
    ctx.user = user;
    online.set(user.username, { ws, user, partyId: null });
    send(ws, { type: "login_ok", token: signToken(user.username), profile: publicProfile(user), lobby: lobbyList() });
    broadcast({ type: "lobby_update", lobby: lobbyList() }, ws);
    return;
  }

  // 以下需要登入；也接受 login 時發的 token 重新認證（斷線重連用）
  if (!ctx.user && msg.token) {
    const user = verifyToken(msg.token);
    if (user && !online.has(user.username)) {
      applyGMFlag(user);
      ctx.user = user;
      online.set(user.username, { ws, user, partyId: null });
      send(ws, { type: "login_ok", token: msg.token, profile: publicProfile(user), lobby: lobbyList() });
      broadcast({ type: "lobby_update", lobby: lobbyList() }, ws);
    }
  }
  if (!ctx.user) return send(ws, { type: "error", code: "not_logged_in", message: "請先登入" });
  const me = online.get(ctx.user.username);
  const user = ctx.user;

  // ---------- GM 專用指令（伺服器端驗證 isGM，普通玩家呼叫一律拒絕） ----------
  if (type.startsWith("gm_")) {
    if (!user.isGM) return send(ws, { type: "error", code: "not_gm", message: "需要 GM 權限" });
    if (type === "gm_announce") {
      const text = String(msg.text || "").slice(0, 200);
      if (!text.trim()) return send(ws, { type: "error", code: "empty_text", message: "公告內容不可空白" });
      return broadcast({ type: "gm_announce", from: user.nickname, username: user.username, text, time: Date.now() });
    }
    if (type === "gm_stats") {
      return send(ws, { type: "gm_stats", online: online.size, parties: parties.size, stages: stages.size, totalUsers: users.length, mutedUsers: users.filter((u) => u.muted).map((u) => u.username), onlineUsers: lobbyList() });
    }
    if (type === "gm_kick") {
      const targetName = String(msg.username || "");
      if (isGMUsername(targetName)) return send(ws, { type: "error", code: "cannot_kick_gm", message: "不能踢出 GM" });
      const target = online.get(targetName);
      if (!target) return send(ws, { type: "error", code: "not_online", message: "對方不在線上" });
      leaveParty(targetName);
      online.delete(targetName);
      try { target.ws.close(4001, "kicked by GM"); } catch {}
      broadcast({ type: "lobby_update", lobby: lobbyList() });
      return send(ws, { type: "gm_ok", action: "kick", username: targetName });
    }
    if (type === "gm_mute") {
      const targetUser = findUser(msg.username || "");
      if (!targetUser) return send(ws, { type: "error", code: "no_user", message: "找不到此帳號" });
      if (isGMUsername(targetUser.username)) return send(ws, { type: "error", code: "cannot_mute_gm", message: "不能禁言 GM" });
      targetUser.muted = msg.muted !== false;
      saveUsers(users);
      const t = online.get(targetUser.username);
      if (t) send(t.ws, { type: "gm_muted", muted: targetUser.muted });
      return send(ws, { type: "gm_ok", action: "mute", username: targetUser.username, muted: targetUser.muted });
    }
    if (type === "gm_give") {
      const targetUser = findUser(msg.username || "");
      if (!targetUser) return send(ws, { type: "error", code: "no_user", message: "找不到此帳號" });
      const gold = Math.max(0, Math.min(1000000, Number(msg.gold || 0)));
      const item = typeof msg.item === "string" ? msg.item.slice(0, 50) : "";
      if (!gold && !item) return send(ws, { type: "error", code: "empty_give", message: "請指定金幣或物品" });
      const t = online.get(targetUser.username);
      if (t) send(t.ws, { type: "gm_grant", gold, item, from: user.nickname });
      return send(ws, { type: "gm_ok", action: "give", username: targetUser.username, gold, item });
    }
    return send(ws, { type: "error", code: "unknown_gm_type", message: `不支援的 GM 指令：${type}` });
  }

  if (type === "chat") {
    if (user.muted) return send(ws, { type: "error", code: "muted", message: "你已被 GM 禁言" });
    const text = String(msg.text || "").slice(0, 200);
    if (!text.trim()) return;
    return broadcast({ type: "chat", from: user.nickname, username: user.username, isGM: !!user.isGM, text, time: Date.now() });
  }

  if (type === "profile_update") {
    if (msg.level != null) user.level = Math.max(1, Math.min(99, Number(msg.level) || 1));
    if (typeof msg.job === "string" && msg.job) user.job = msg.job.slice(0, 20);
    saveUsers(users);
    broadcast({ type: "lobby_update", lobby: lobbyList() });
    return send(ws, { type: "profile_ok", profile: publicProfile(user) });
  }

  if (type === "party_create") {
    if (me.partyId) return send(ws, { type: "error", code: "in_party", message: "你已經在隊伍裡" });
    const party = { id: `P${nextPartyId++}`, leader: user.username, members: [user.username] };
    parties.set(party.id, party);
    me.partyId = party.id;
    return send(ws, { type: "party_update", party: partyView(party) });
  }

  if (type === "party_join") {
    const party = parties.get(String(msg.partyId || ""));
    if (!party) return send(ws, { type: "error", code: "no_party", message: "隊伍不存在" });
    if (me.partyId) return send(ws, { type: "error", code: "in_party", message: "你已經在隊伍裡" });
    if (party.members.length >= MAX_PARTY_SIZE)
      return send(ws, { type: "error", code: "party_full", message: `隊伍已滿（最多 ${MAX_PARTY_SIZE} 人）` });
    party.members.push(user.username);
    me.partyId = party.id;
    return broadcastParty(party.id, { type: "party_update", party: partyView(party) });
  }

  if (type === "party_leave") {
    leaveParty(user.username);
    return send(ws, { type: "party_left" });
  }

  if (type === "party_invite") {
    const target = online.get(String(msg.to || ""));
    if (!target) return send(ws, { type: "error", code: "not_online", message: "對方不在線上" });
    if (!me.partyId) return send(ws, { type: "error", code: "no_party", message: "請先建立隊伍" });
    return send(target.ws, { type: "party_invite", from: user.nickname, partyId: me.partyId });
  }

  if (type === "party_invite_accept") {
    // 邀請接受 = 加入該隊伍（共用 party_join 的檢查）
    return handleMessage(ws, ctx, { type: "party_join", partyId: msg.partyId });
  }

  if (type === "stage_start") {
    const party = parties.get(me.partyId || "");
    if (!party) return send(ws, { type: "error", code: "no_party", message: "請先組隊" });
    if (party.leader !== user.username)
      return send(ws, { type: "error", code: "not_leader", message: "只有隊長可以開關卡" });
    const stageId = Number(msg.stageId || 1);
    const bossMaxHp = 1000 * stageId; // 關卡越後面 Boss 血越多（最小同步邏輯）
    const stage = { stageId, bossHp: bossMaxHp, bossMaxHp, players: {} };
    for (const name of party.members) stage.players[name] = { hp: 100, x: 0, y: 0 };
    stages.set(party.id, stage);
    return broadcastParty(party.id, { type: "stage_start", stageId, bossMaxHp, bossHp: bossMaxHp });
  }

  if (type === "stage_state") {
    const stage = stages.get(me.partyId || "");
    if (!stage) return;
    stage.players[user.username] = {
      hp: Math.max(0, Number(msg.hp ?? 100)),
      x: Number(msg.x || 0),
      y: Number(msg.y || 0),
    };
    return broadcastParty(me.partyId, { type: "stage_state", from: user.username, players: stage.players });
  }

  if (type === "stage_boss_hit") {
    const stage = stages.get(me.partyId || "");
    if (!stage) return;
    stage.bossHp = Math.max(0, stage.bossHp - Math.max(0, Number(msg.damage || 0)));
    broadcastParty(me.partyId, { type: "stage_boss_hp", bossHp: stage.bossHp, bossMaxHp: stage.bossMaxHp, by: user.username });
    if (stage.bossHp === 0) {
      broadcastParty(me.partyId, { type: "stage_complete", stageId: stage.stageId, reward: "通關獎勵：金幣 100 × 隊伍人數" });
      stages.delete(me.partyId);
    }
    return;
  }

  if (type === "stage_complete") {
    stages.delete(me.partyId || "");
    return broadcastParty(me.partyId, { type: "stage_complete", stageId: Number(msg.stageId || 0) });
  }

  if (type === "logout") {
    leaveParty(user.username);
    online.delete(user.username);
    ctx.user = null;
    broadcast({ type: "lobby_update", lobby: lobbyList() });
    return send(ws, { type: "logout_ok" });
  }

  return send(ws, { type: "error", code: "unknown_type", message: `不支援的訊息類型：${type}` });
}

// ---------- HTTP + WebSocket 伺服器 ----------
const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true, online: online.size, parties: parties.size, time: new Date().toISOString() }));
  }
  if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`<h1>逆襲修仙多人伺服器</h1><p>線上 ${online.size} 人，隊伍 ${parties.size} 隊。請用 WebSocket 連線，見 README 的通訊協定。</p>`);
  }
  res.writeHead(404);
  res.end("not found");
});

const wss = new WebSocketServer({ server });
wss.on("connection", (ws) => {
  const ctx = { user: null };
  // 30 秒沒登入就斷線，避免殭屍連線佔用免費額度
  const loginTimer = setTimeout(() => {
    if (!ctx.user && ws.readyState === 1) ws.close(4000, "login timeout");
  }, 30000);
  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return send(ws, { type: "error", code: "bad_json", message: "訊息必須是 JSON" }); }
    try { handleMessage(ws, ctx, msg); } catch (err) { send(ws, { type: "error", code: "server_error", message: String(err.message || err) }); }
  });
  ws.on("close", () => {
    clearTimeout(loginTimer);
    if (ctx.user) {
      leaveParty(ctx.user.username);
      online.delete(ctx.user.username);
      broadcast({ type: "lobby_update", lobby: lobbyList() });
    }
  });
});

server.listen(PORT, () => {
  console.log(`逆襲修仙多人伺服器啟動，埠號 ${PORT}，線上人數 ${online.size}`);
  console.log(`健康檢查：http://localhost:${PORT}/health`);
});
