# Handoff — snowball-draw-orders → Codex 审查

- 分支：`snowball-draw-orders`（基线 `1cdbd64`）
- 实现提交：`cfb05ca` feat(draws): add Snowball draw-order API with D1 idempotency
- 会话：`ses_dbeb48da4ffeUvqOjluRN101lt`；模型：`bailian/deepseek-v4.1-flash-1017`
- 状态：仅本地实现与测试；**未 push、未部署、未创建真实抽奖、未读取生产 secret**

## 已完成

| 范围 | 内容 |
| --- | --- |
| API | `functions/api/draws.js`（创建）、`draws/[id].js`（公开查询）、`draws/[id]/settle.js`（幂等结算） |
| 共享库 | `functions/api/_lib/draws/`：config、errors、http、util、validate、algorithm、rpc、store、settle、serialize |
| 存储 | `migrations/0001_draws.sql`：`draws` 唯一索引 `(client_id, idempotency_key)`、CHECK、`rate_limits` |
| 页面 | `draw.html`：公开参数/区块/结果/验证材料，动态内容仅 `textContent` |
| 文档 | `docs/draw-api.md`：契约、状态机、错误码、D1/secret 配置、allowlist 打包、回退、独立验证 |
| 打包 | `scripts/static-allowlist.txt` + `scripts/package-static.sh`；`dist/` 与 Functions 编译入口分离 |
| 配置 | `_headers` 增加 `/draw.html` 60s 缓存；`wrangler.toml` 仅加注释形式 D1 示例；README 增加入口 |
| 任务文件 | `requirements.md`、`plan.md`、`tasks.md`、`status.md`、本文件 |

## 契约要点

- 幂等：`(clientId, Idempotency-Key)` 唯一索引为准；同 key 同 payload 200 重放且不调 RPC/不耗配额，异 payload 409；并发插入 `ON CONFLICT DO NOTHING RETURNING` 后回读比较 `payloadHash`。
- 参数：`1 <= count <= total <= 1000`；`prizeSlots.length = count`，`slotId` 唯一；`prizeDigest = SHA256(JSON.stringify(规范对象))`；`rosterDigest` 64 hex；规则版本 `openluck-sha256-v1-order`。
- 区块：创建时固定 RPC 取链高，`targetBlock >= head + margin + 1`，记录 `createdChainHeight`/`createdAt`；客户端不能指定 RPC。
- 算法：上游 `1cdbd64 selectWinners`；`winnerOrder` 原始顺序，`winners` 升序，`assignments[i] = winnerOrder[i] → prizeSlots[i]`。
- 状态：`pending`（确认不足/RPC 可重试失败）→ `provisional`（hash 已验证、结果已存）→ `completed`（finalized 或确认数达阈值）；预 finality 重组 → `failed/CHAIN_REORG`，不重抽；终态不调 RPC。
- 安全：secret 缺失 fail closed；Bearer 恒定时间比较；限速、256 KiB body 上限、写接口 Origin allowlist；公开响应白名单不含 clientId/key/roster/secret/RPC URL。

## 检查结果（已执行）

```text
npm test
ℹ tests 50  ℹ pass 50  ℹ fail 0
（32 handler/D1 集成 + 7 algorithm + 11 legacy i18n）

bash scripts/package-static.sh /tmp/openluck-dist-check
packaged 10 static files
（含 draw.html；不含 tasks/tests/migrations/functions/node_modules/wrangler.toml/ref.htm）

npx wrangler pages functions build --outdir /tmp/openluck-fn-check
✨ Compiled Worker successfully
```

新增测试直接运行真实 `onRequest` handler，使用 Miniflare/workerd + 本地 D1 + 可控 fake JSON-RPC，覆盖：401/403/409/413/415/429/502/503、并发同 key 收敛一行、唯一索引直接冲突、参数/摘要冻结、过去区块、错误链/高度/hash、RPC 失败恢复、provisional→completed、完成后不调 RPC、PRE-finality reorg → failed、公开泄漏、allowlist、页面 textContent、算法固定向量。

## 未完成 / 未验证

- 未部署；未执行 remote D1 迁移、未设置 `DRAW_ADMIN_SECRET`/`DRAW_ALLOWED_ORIGINS`。
- 未验证真实主网 finality 时序、Cloudflare 边缘缓存与限速、浏览器视觉 QA。
- `wrangler.toml` 中 D1 块为注释示例，需运维替换真实 `database_id` 后启用。
- 未在真实 Pages 环境验证 `/*` routes（现有 `_middleware.js` 导致，旧站既有行为）。

## 部署步骤（由运维执行，勿在审查前执行）

1. `npx wrangler d1 create openluck-draws`
2. `npx wrangler d1 migrations apply openluck-draws --remote`
3. 在 Pages 项目绑定 `DRAW_DB`（或取消 `wrangler.toml` 注释并填 id）
4. `npx wrangler pages secret put DRAW_ADMIN_SECRET --project-name openluck`
5. 按需设置 `DRAW_ALLOWED_ORIGINS` 等变量（见 `docs/draw-api.md` §6）
6. `npm run package:static && npx wrangler pages deploy dist --project-name openluck --branch main`

## 回退

- 停止部署新增 `functions/api/draws*` 路由并移除 `DRAW_DB`/secret；旧 KV API 与页面不受影响。
- D1 可独立保留审计或删除；本功能不读写任何旧 KV 键。
- 代码回退：`git revert cfb05ca`（本分支，不 push）。

## 交付给 Codex

请按 `requirements.md` R1–R13 审查：重点看幂等并发路径、结算状态迁移与 reorg 处理、公开序列化白名单、`prizeDigest`/`resultDigest` 规范顺序、allowlist 是否漏/多文件。审查只读；修复请回填 `review.md` 并派回 DeepSeek。