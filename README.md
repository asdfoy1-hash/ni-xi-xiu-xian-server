# 逆襲修仙：廢柴系統覺醒 — 多人遊戲後端

最小可用的多人遊戲後端：Node.js + WebSocket，不用資料庫就能跑。
功能：註冊／登入、大廳線上玩家列表、聊天室、組隊（最多 4 人）、組隊打關卡同步。

> ⚠️ 這是「最小可用」版本：帳號存在 JSON 檔、狀態存在記憶體，適合測試和幾十人小規模玩。
> 正式營運前要做的事見文末「上線前必做」。

## 選了哪家？為什麼？

**選定：Render 免費版（Free Web Service）**

| 方案 | 免費額度（2026-12-17 查，見下方來源） | 信用卡 | WebSocket | 資料庫 | 適合嗎 |
|---|---|---|---|---|---|
| **Render 免費版 ★選定** | 750  instance hours／月（1 台跑整月剛好夠）、512 MB RAM、0.1 CPU、5 GB 流量／月、500 建置分鐘／月 | 不用 | 支援，WebSocket 訊息算流量，可保持喚醒 | 免費 Postgres 1 GB，但 30 天後到期刪除 | ★ 最適合：原生 Node.js + WebSocket，不用改寫程式碼 |
| Railway 試用→免費版 | 新帳號 $5 試用金 30 天，之後免費版每月 $1（部分 2026-12 資料寫 $5，說法不一，未確認）／月、1 vCPU／0.5 GB、1 專案 3 服務 | 試用不用，付費版要 | 支援，WebSocket 可長期開著 | 可加 Postgres（要扣額度） | 備選：額度小，服務 5–10 分鐘沒流量就休眠 |
| Fly.io | 新帳號 $1 試用金 7 天（機器跑 5 分鐘就停），之後要綁卡才有每月 $5 額度 | 試用不用，長期要綁卡 | 支援，VM 可常駐 | 託管 Postgres $38／月起，太貴 | 不適合：免費期只有 7 天，之後要綁卡 |
| Cloudflare Workers 免費版 | 每天 100,000 請求、每次 10 ms CPU、Durable Objects 每天 100,000 請求 | 不用 | 支援，但要改寫成 Durable Objects + Hibernation API | D1 免費 5 GB、KV 1 GB | 不適合：不能直接跑 Node.js `ws`，要重寫 |
| Supabase 免費版 | 2 個專案、每專案 500 MB 資料庫、50,000 月活躍用戶、200 個即時連線、5 GB 流量 | 不用 | Realtime 頻道（不是原生 WebSocket 遊戲伺服器） | ★ Postgres 500 MB，專案 1 週沒活動會暫停 | 適合當「帳號＋資料庫」，不適合直接當遊戲伺服器；可當第二階段搭配 Render 用 |
| Firebase 免費版（Spark） | Auth、Firestore、Realtime Database 都有免費額度 | 不用 | Realtime Database／Firestore 監聽 | Firestore 1 GB | 同 Supabase：適合存資料，不適合跑自訂 WebSocket 遊戲邏輯 |

**為什麼選 Render：**
1. 不用信用卡、不用綁卡，註冊就能部署，超額不會扣款（沒綁卡時超額是暫停服務，不是收費）。
2. 就是一台普通的 Node.js 伺服器，`ws` 原生 WebSocket 直接跑，不用為了平台重寫。
3. 750 小時／月剛好夠 1 台跑整個月（31 天＝744 小時）。
4. 有 `render.yaml`，推到 GitHub 就能一鍵部署。

**Render 免費版的限制（一定要知道）：**
- **15 分鐘沒流量就休眠**，下一個人連線要等約 1 分鐘喚醒。有人連著 WebSocket 玩時不會睡；半夜沒人就睡了。
- **檔案系統是暫存的**：重啟、重新部署、休眠後，`data/users.json` 裡的帳號會遺失，玩家要重註冊。正式用請接資料庫（Render 免費 Postgres 只能活 30 天，之後要 $6／月；或接 Supabase 免費版）。
- 單一進程、不能擴到多台；512 MB 記憶體，幾十人同時玩沒問題，幾百人要升級。
- 沒有備份、沒有 SSH；頻寬超 5 GB／月會暫停（小遊戲訊息很小，很難超）。

來源（2026-12-17 查詢，免費額度會變，部署前請再看一次官方定價頁）：
- Render 定價／免費方案：https://render.com/pricing
- Render 免費方案說明：https://render.com/docs/free
- Railway 定價：https://railway.com/pricing
- Fly.io 定價：https://fly.io/docs/about/pricing/
- Cloudflare Workers 定價：https://developers.cloudflare.com/workers/platform/pricing/
- Supabase 定價：https://supabase.com/pricing

## 檔案說明

| 檔案 | 說明 |
|---|---|
| `server.js` | 後端主程式：HTTP 健康檢查＋WebSocket 遊戲伺服器 |
| `package.json` | 依賴：`ws`、`bcryptjs`（Node ≥ 20） |
| `render.yaml` | Render Blueprint 部署設定（Free 方案） |
| `.env.example` | 環境變數範本，複製成 `.env` 再改 |
| `test-client.js` | 本機測試：註冊→登入→聊天→組隊→開關卡→打 Boss→結算 |
| `data/` | 帳號檔 `users.json` 存放處（程式第一次註冊時自動建立） |

## 本機跑起來

```bash
cd ni-xi-xiu-xian-server
npm install
cp .env.example .env   # 改 SESSION_SECRET 成隨機字串
npm start              # 預設 http://localhost:3000
curl http://localhost:3000/health
```

測試（另開一個終端機）：

```bash
npm test
# 會看到：✅ 全部測試通過：註冊／登入／聊天／組隊／開關卡／打 Boss／結算
```

本機測試已在 2026-12-17 跑過，全部通過。

## 部署到 Render（使用者要自己做的事）

**要準備的帳號（免費，不用信用卡）：**
1. Render 帳號：https://render.com，用 Email 或 GitHub 註冊。
2. GitHub 帳號：把這個資料夾推到一個 GitHub repo（公開或私人都可以）。

**部署步驟：**
1. 把本目錄推到 GitHub：
   ```bash
   git init && git add . && git commit -m "逆襲修仙多人伺服器"
   git remote add origin https://github.com/你的帳號/ni-xi-xiu-xian-server.git
   git push -u origin main
   ```
   注意：`data/`、`.env`、`node_modules/` 已在 `.gitignore`，不會推上去。
2. 打開 Render Dashboard → **New → Blueprint** → 選剛才的 repo。
3. Render 會讀 `render.yaml`，建立一個 **Free** Web Service，`SESSION_SECRET` 會自動產生隨機值。
4. 等部署完成，Render 會給一個網址，例如 `https://ni-xi-xiu-xian-server.onrender.com`。
5. 檢查：打開 `https://你的網址/health`，看到 `{"ok":true,...}` 就是跑起來了。
6. 遊戲前端把 WebSocket 連線網址改成 `wss://你的網址`（注意是 `wss` 不是 `ws`）。

**環境變數（Render Dashboard → 服務 → Environment 可改）：**

| 變數 | 必填 | 說明 |
|---|---|---|
| `PORT` | 否 | Render 自動注入，不用自己設 |
| `SESSION_SECRET` | 是 | `render.yaml` 會自動產生；自己部署時一定要改成隨機字串 |
| `DATA_DIR` | 否 | 預設 `./data` |
| `MAX_PARTY_SIZE` | 否 | 預設 4 |
| `GM_USERNAMES` | 否 | GM 帳號名（逗號分隔）。伺服器只用這個環境變數判斷 GM 身分，GM 密碼絕對不要寫在程式碼或環境變數裡，用正常註冊流程以 bcrypt 雜湊儲存。Render 上設定後要重新部署才生效。 |

## GM 帳號（遊戲管理員）

- GM 用正常註冊／登入流程建立帳號，密碼只存 bcrypt 雜湊。
- 伺服器在註冊／登入／token 重連時，用 `GM_USERNAMES` 環境變數判斷該帳號是否為 GM，寫入帳號紀錄的 `isGM` 欄位；登入回傳的 `profile` 和大廳列表會帶 `isGM: true`，遊戲前端只憑這個欄位顯示 GM 徽章與 GM 面板，**前端程式碼裡沒有任何 GM 帳號或密碼**，普通玩家看不到 GM 面板。
- GM 面板功能（全部伺服器端驗證，非 GM 呼叫會被拒絕 `not_gm`）：
  - `{"type":"gm_announce","text":"..."}` 全服公告（全體收到 `gm_announce`）
  - `{"type":"gm_stats"}` 伺服器狀態（線上人數、隊伍數、關卡數、註冊總數、禁言名單、線上列表）
  - `{"type":"gm_kick","username":"..."}` 踢出線上玩家（不能踢 GM）
  - `{"type":"gm_mute","username":"...","muted":true}` 禁言／解除禁言（被禁言者發言會被拒絕，收到 `gm_muted`）
  - `{"type":"gm_give","username":"...","gold":1000,"item":"..."}` 發金幣／物品給玩家（對方線上時收到 `gm_grant`，由前端入帳）
- 注意：Render 免費版檔案系統是暫存的，服務重啟／重新部署後 `data/users.json` 會遺失，GM 帳號要重註冊（`GM_USERNAMES` 環境變數仍在，重新註冊同一帳號名就會自動恢復 GM 身分）。正式用請接資料庫。
| `CORS_ORIGIN` | 否 | 預設 `*`（本後端是 WebSocket，瀏覽器連線不受 CORS 限） |

## 通訊協定（給遊戲前端接）

連線：`new WebSocket("wss://你的網址")`，每則訊息都是 JSON。

**未登入可用：**

| 傳送 | 說明 | 回傳 |
|---|---|---|
| `{"type":"register","username":"abc","nickname":"阿明","password":"123456"}` | 註冊。帳號限 3–20 字英數字底線，密碼至少 6 碼 | `{"type":"registered",...}` 或 `{"type":"error","code":"user_exists"/"bad_password",...}` |
| `{"type":"login","username":"abc","password":"123456"}` | 登入。同一帳號不能兩處同時登入 | `{"type":"login_ok","token":"...","profile":{...},"lobby":[...]}` |
| `{"type":"ping"}` | 保活 | `{"type":"pong"}` |
| 斷線重連 | 傳任何訊息時附 `"token"`（登入回傳的 token，7 天有效），伺服器會自動恢復登入 | `{"type":"login_ok",...}` |

**登入後可用：**

| 傳送 | 說明 | 回傳／廣播 |
|---|---|---|
| `{"type":"chat","text":"大家好"}` | 聊天室（最多 200 字） | 全體收到 `{"type":"chat","from":"暱稱","text":"..."}` |
| `{"type":"profile_update","level":15,"job":"劍客"}` | 更新等級／職業（轉職成功後前端要傳這個，伺服器才知道） | `{"type":"profile_ok","profile":{...}}`，全體收到 `lobby_update` |
| `{"type":"party_create"}` | 建立隊伍（自己當隊長） | `{"type":"party_update","party":{"id":"P1","leader":"...","members":[...]}}` |
| `{"type":"party_join","partyId":"P1"}` | 加入隊伍（滿 4 人會被拒絕） | 全隊收到 `party_update` |
| `{"type":"party_leave"}` | 離開隊伍（隊長離開會換隊長） | `{"type":"party_left"}` |
| `{"type":"party_invite","to":"對方帳號"}` | 邀請線上玩家 | 對方收到 `{"type":"party_invite","from":"暱稱","partyId":"P1"}` |
| `{"type":"party_invite_accept","partyId":"P1"}` | 接受邀請加入 | 同 `party_join` |
| `{"type":"stage_start","stageId":1}` | 隊長開關卡（Boss 血量＝1000×關卡） | 全隊收到 `{"type":"stage_start","stageId":1,"bossHp":1000,"bossMaxHp":1000}` |
| `{"type":"stage_state","hp":80,"x":10,"y":5}` | 同步自己位置／血量 | 全隊收到 `{"type":"stage_state","from":"...","players":{...}}` |
| `{"type":"stage_boss_hit","damage":120}` | 對 Boss 造成傷害 | 全隊收到 `{"type":"stage_boss_hp","bossHp":...}`；血量歸零全隊收到 `{"type":"stage_complete","stageId":1,"reward":"..."}` |
| `{"type":"logout"}` | 登出 | `{"type":"logout_ok"}` |
| GM 專用（伺服器驗證 `isGM`，非 GM 會被拒絕） | 見上方「GM 帳號」一節：`gm_announce` 全服公告、`gm_stats` 伺服器狀態、`gm_kick` 踢人、`gm_mute` 禁言／解禁、`gm_give` 發金幣／物品 | `{"type":"gm_ok",...}`／`{"type":"gm_stats",...}`／`{"type":"gm_grant",...}` |

**伺服器主動推播：** `{"type":"lobby_update","lobby":[{username,nickname,level,job}]}`（有人上下線、更新資料時）。

**錯誤格式：** `{"type":"error","code":"...","message":"中文說明"}`。

## 安全提醒

- 密碼用 `bcryptjs` 雜湊後才存檔，**絕對不要把明文密碼寫進 `users.json` 或傳給別人**。
- `SESSION_SECRET` 外洩等於任何人都能偽造登入 token，上線前一定要改，絕對不要推到 GitHub。
- 這個版本沒有防刷機制（註冊、聊天、打 Boss 都沒限速），公開上線前要加限速和檢舉。
- 遊戲內付費（轉職 US$9 等）不要接在這台伺服器上，也不要叫玩家把信用卡資料傳到這裡。

## 上線前必做（正式營運）

1. 把帳號從 `data/users.json` 換成真正的資料庫（建議 Supabase 免費版 Postgres，或 Render 付費 Postgres $6／月）。
2. 加限速（例如每人每秒最多 10 則訊息），防止洗頻和作弊。
3. 伺服器要驗證傷害數字（現在是客戶端說多少就扣多少，會被改封包作弊）。
4. Render 免費版休眠會斷線：前端要做斷線重連（用 `token` 恢復登入），或升級 Starter $7／月不休眠。
5. 定期備份帳號資料。
