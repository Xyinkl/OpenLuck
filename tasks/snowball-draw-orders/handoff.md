# Handoff — snowball-draw-orders → Codex 审查

- 分支：`snowball-draw-orders`（基线 `1cdbd64`）
- 实现提交：`cfb05ca` feat(draws): add Snowball draw-order API with D1 idempotency
- 复审修复提交：`bbff386` fix(draws): require verified finality and harden settlement
- 移动端修复提交：`10f9ac9` fix(draw): prevent mobile horizontal overflow from long digests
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
- 状态：`pending`（确认不足/RPC 可重试失败）→ `provisional`（hash 已验证、结果已存）→ `completed`（RPC 的 finalized 区块结构合法且高度 >= target）；finalized 缺失/失败保持 provisional 可重试；预 finality 重组 → `failed/CHAIN_REORG`，不重抽；终态不调 RPC。
- 安全：secret 缺失 fail closed；Bearer 恒定时间比较；限速、256 KiB body 上限、写接口 Origin allowlist；公开响应白名单不含 clientId/key/roster/secret/RPC URL。

## 移动端复审修复（2026-12-04）

针对 `mobile-review.md`（预览页 390 宽 `document.scrollWidth=633`，长摘要撑大表格）：

- `draw.html` 表格改为 `table-layout: fixed`，单元格 `overflow-wrap: anywhere`，64 hex 摘要/区块哈希/结果摘要只在列内换行；`pre` 增加 `max-width: 100%`，代码块内部横向滚动。
- 320/390 宽真实浏览器验证：用同一页面注入合成数据（64 字符 digest/hash、长 slotId、长奖品名、长标题），headless Chrome `scrollWidth` 分别等于 320/390；修复前同一用例为 1094。
- 新增静态回归测试 `draw.html constrains long hashes and tables on narrow screens`。
- 仅改 `draw.html`、`tests/draws.test.mjs`、`docs/draw-api.md` 与任务记录；未修改/提交 Codex 正在配置的 `wrangler.toml`，未部署、未 push。

## Codex 复审修复（2026-12-04）

针对 `codex-review.md` 的 5 条意见已处理：

1. **finality fallback 已删除**：`DRAW_FINALITY_CONFIRMATIONS` 配置项移除；`getFinalizedBlock` 校验 `number` 与 64-hex `hash`，只有 finalized 高度 `>= target` 才 `completed`；缺失/错误/低于 target 保持 `provisional`，`finalized:false`、`retryable:true`，并记录稳定错误码。同高度 hash 不一致记 `FINALITY_HASH_MISMATCH`，不完成。新增测试：`confirmations alone never complete...`。
2. **快照与终态不可覆写**：`persistSettlement` 增加 `target_block/total/count/prize_digest/roster_digest` 与 `block_hash` 守卫，`completed` 行不被更新。新增测试：`completed rows reject late writers...`（直接调用真实 D1 store 写不同 block/result，均 0 行变更）。
3. **绑定缺失与 allowlist**：无 `DRAW_DB`/secret 时新接口 503，旧站不变；静态发布继续使用 `scripts/static-allowlist.txt`（已测排除 tasks/tests/migrations/functions）。
4. **RPC 错误脱敏**：`RPC_PROVIDER_ERROR` 只返回固定文案，不再拼接 provider message。新增测试：`provider RPC error text is never exposed...`（断言不含 URL/密钥片段）。
5. **幂等快查顺序**：创建仍先按 `(clientId, key)` 查现有单，再限速/RPC/未来区块校验；网络超时后同 key 可找回原单，已有重放/并发测试覆盖。

## 检查结果（已执行）

```text
npm test
ℹ tests 55  ℹ pass 55  ℹ fail 0
（37 handler/D1 集成 + 7 algorithm + 11 legacy i18n）

bash scripts/package-static.sh /tmp/openluck-dist-check
packaged 10 static files
（含 draw.html；不含 tasks/tests/migrations/functions/node_modules/wrangler.toml/ref.htm）

npx wrangler pages functions build --outdir /tmp/openluck-fn-check
✨ Compiled Worker successfully
```

新增测试直接运行真实 `onRequest` handler，使用 Miniflare/workerd + 本地 D1 + 可控 fake JSON-RPC，覆盖：401/403/409/413/415/429/502/503、并发同 key 收敛一行、唯一索引直接冲突、并发不同 hash 仅一个写入、参数/摘要冻结、过去区块、错误链/高度/hash、RPC 失败恢复、provisional→completed、finalized 缺失/畸形/低于 target 不完成、完成/失败终态不可覆写、RPC 错误文案脱敏、PRE-finality reorg → failed、公开泄漏、allowlist、页面 textContent、算法固定向量。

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