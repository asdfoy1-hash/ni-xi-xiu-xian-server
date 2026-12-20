// 最小測試客戶端：註冊兩個帳號、登入、聊天、組隊、開關卡、打 Boss。
// 用法：先開伺服器（npm start），再跑 node test-client.js
// 預設連 ws://localhost:3000，線上改 WS_URL 環境變數。
"use strict";
const WebSocket = require("ws");

const URL = process.env.WS_URL || "ws://localhost:3000";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const received = [];
    ws.on("open", () => resolve({ ws, received }));
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      received.push(msg);
      console.log(`[${name}]`, JSON.stringify(msg).slice(0, 200));
    });
    ws.on("error", reject);
  });
}
async function waitFor(received, type, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const found = received.find((m) => m.type === type);
    if (found) return found;
    await sleep(100);
  }
  throw new Error(`等不到 ${type}`);
}

(async () => {
  const a = await connect("A");
  const b = await connect("B");
  const send = (c, obj) => c.ws.send(JSON.stringify(obj));

  send(a, { type: "register", username: "test_a", nickname: "測試甲", password: "123456" });
  await waitFor(a.received, "registered").catch(() => console.log("A 可能已註冊過，繼續"));
  send(b, { type: "register", username: "test_b", nickname: "測試乙", password: "123456" });
  await waitFor(b.received, "registered").catch(() => console.log("B 可能已註冊過，繼續"));

  send(a, { type: "login", username: "test_a", password: "123456" });
  await waitFor(a.received, "login_ok");
  send(b, { type: "login", username: "test_b", password: "123456" });
  await waitFor(b.received, "login_ok");

  send(a, { type: "chat", text: "大家好，我是測試甲" });
  await waitFor(b.received, "chat");

  send(a, { type: "party_create" });
  const party = await waitFor(a.received, "party_update");
  send(b, { type: "party_join", partyId: party.party.id });
  await waitFor(a.received, "party_update");

  send(a, { type: "stage_start", stageId: 1 });
  await waitFor(b.received, "stage_start");
  send(b, { type: "stage_boss_hit", damage: 1000 });
  await waitFor(a.received, "stage_complete");

  console.log("✅ 全部測試通過：註冊／登入／聊天／組隊／開關卡／打 Boss／結算");
  a.ws.close();
  b.ws.close();
  process.exit(0);
})().catch((err) => {
  console.error("❌ 測試失敗：", err.message);
  process.exit(1);
});
