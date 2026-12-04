# Plan — Snowball 抽奖单 API

## 架构选择

- **运行时**：Cloudflare Pages Functions（仓库已有 `functions/`），新增 `functions/api/draws.js`、`functions/api/draws/[id].js`、`functions/api/draws/[id]/settle.js`，共享逻辑放 `functions/api/_lib/draws/`。`_lib` 以 `_` 开头不会被当路由。
- **存储**：新增 D1 绑定 `DRAW_DB`，独立于 `OPENLUCK_KV`。`draws` 表以 `(client_id, idempotency_key)` 唯一索引作为幂等权威；`rate_limits` 做固定小时窗口限速。
- **发号**：`crypto.randomUUID()` 生成公开 id；不暴露自增或 client 信息。
- **认证**：创建/结算使用 `Authorization: Bearer <DRAW_ADMIN_SECRET>`，两侧先 SHA-256 再恒定时间比较。secret 缺失或 <24 字符 → `503 NOT_CONFIGURED`。
- **写接口 CORS**：仅允许 `DRAW_ALLOWED_ORIGINS` 中的 `Origin`；服务端到服务端无 `Origin` 可通过。公开 GET 返回 `Access-Control-Allow-Origin: *`、`Cache-Control: no-store`。

## 创建流程

1. 方法/Origin/鉴权/Content-Type/body 上限（256 KiB）检查。
2. 解析 JSON，严格字段与类型校验；`prizeSlots` 长度 = `count`、slotId 唯一、name 限长。
3. 计算规范 `prizeDigest` 并比对；校验 `rosterDigest`/`rulesVersion`。
4. 以 `(clientId, key)` 先做幂等快查：命中且 `payloadHash` 相同 → 200 重放（不耗 RPC/配额）；不同 → 409。
5. 限速检查（固定 UTC 小时窗口）。
6. 调固定 RPC `eth_blockNumber` 取链高，校验 `targetBlock >= head + margin + 1`。
7. `INSERT ... ON CONFLICT (client_id, idempotency_key) DO NOTHING RETURNING *`；冲突则回读并比较 `payloadHash`，保证并发下收敛到一行。

## 结算流程

1. 鉴权 → 读取单据；`completed`/`failed` 直接返回（不调 RPC）。
2. `eth_chainId` 必须为 `0x1`；`eth_getBlockByNumber(target, false)` 必须返回同高度、64 hex hash、整数 timestamp。
3. 已有 hash 且新 hash 不同 → 预 finality 直接 `failed/CHAIN_REORG`，不重抽；已 final 则拒绝覆写。
4. 计算确认数：`< DRAW_MIN_CONFIRMATIONS` → pending（存 hash 但不存结果）；否则计算 `selectWinners` 并存 `provisional`。
5. finalized 区块（结构合法且高度 >= target）→ `completed`，写 `finalizedAt`；finalized 缺失/失败/低于 target → 保持 `provisional` 可重试，不使用确认数 fallback。
6. RPC 网络/HTTP/结构错误 → 保持 pending，记录 `lastError` 与 `retryable`，同一 key 可重试。
7. 返回公开视图；变更时带 `X-OpenLuck-Updated: 1`。

## 算法

复制上游 `1cdbd64` 的 `selectWinners`：`seed = blockHashWithout0x + round.toString(16).padStart(4,'0')`，SHA-256 前 16 hex 取模 `total + 1`，去重直到 `count` 个。保留首次出现顺序 `winnerOrder`，`winners = [...winnerOrder].sort((a,b)=>a-b)`，`assignments[i] = {number: winnerOrder[i], ...prizeSlots[i]}`。`resultDigest` 用固定字段顺序的 canonical JSON。

## 安全

- 公开序列化白名单：不返回 `client_id`、`idempotency_key`、`payload_hash`、roster 内容、secret、RPC URL。
- 错误响应统一 `{error,message,retryable}`，不回显内部异常/堆栈。
- 不在日志中输出 secret、Authorization、body。
- 页面动态内容一律 `textContent`/`createElement`，无 `innerHTML` 注入用户数据，不读写 localStorage。

## 测试方案

- `node --test` + Miniflare 4（workerd）+ 本地 D1 + 本地 fake JSON-RPC。
- `tests/worker.mjs` 将 Pages 路由映射到 handler；`tests/helpers/fake-rpc.mjs` 可控制链高、区块、finalized、错误。
- `.js` 必须通过 `modulesRules` 强制 ESM，否则 workerd 按 CJS 解析。
- D1 初始化按 `;` 拆分语句逐条 `prepare().run()`（`exec()` 不接受多行/前导注释）。
- 覆盖：鉴权、Origin、body 上限、校验、摘要、幂等重放/并发/唯一索引、限速、未来区块、错误链/区块/hash、RPC 失败恢复、provisional→completed、终态不调 RPC、reorg 终态、公开泄漏、allowlist 打包、页面 textContent、算法向量。
- 额外运行 `wrangler pages functions build` 验证编译。

## 风险与取舍

- 结算为拉取式，无 cron；Snowball 不轮询则停留在 pending/provisional（设计如此）。
- 预 finality 重组选 `failed` 而非自动重抽，优先可审计性。
- 单一固定 RPC，无多源故障转移；RPC 故障表现为可重试 pending。
- 部署需人工创建 D1、应用迁移、设置 secret；本任务只写文档不执行。
- `wrangler.toml` 仅加注释示例，避免占位 id 破坏现有 Pages 部署。

## 执行顺序

1. 共享库（config/errors/http/util/validate/algorithm/rpc/store/settle/serialize）。
2. 三个 handler + `draw.html`。
3. D1 迁移、测试适配器/fake RPC、算法与集成测试。
4. 静态 allowlist 打包脚本、`package.json`、文档、缓存头。
5. 全量验证、任务文档、本分支提交（不 push）。