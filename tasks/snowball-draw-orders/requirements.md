# Requirements — Snowball 抽奖单 API

来源：`tasks/snowball-draw-orders/brief.md`（含“用户已确认的追加合同”）。
任务编号：`snowball-draw-orders`。分支/工作树：本仓库 `snowball-draw-orders`。

## 目标

在不改变旧站（`index.html`、`history.html`、`/api/lottery`、`OPENLUCK_KV`）行为的前提下，新增一套面向 Snowball 的不可变抽奖单：

1. `POST /api/draws` 创建未来区块抽奖单。
2. `GET /api/draws/{id}` 公开查询参数、目标区块、结果与验证材料。
3. `POST /api/draws/{id}/settle` 由 Snowball 轮询触发幂等结算。
4. `GET /draw.html?id={id}` 公开验证页。

## 非目标

- 不部署、不 push、不读取或写入生产 secret。
- 不创建真实抽奖，不对主网开奖做线上验收。
- 不改旧页面/旧 API/旧 KV 键，不迁移旧数据。
- 不提供抽奖单列表/搜索、不做后台定时器。
- 不把玩家身份（Agent ID/TG/微信）写入 OpenLuck。

## 功能与约束（验收条目）

| # | 要求 | 验收证据 |
| --- | --- | --- |
| R1 | `clientId + Idempotency-Key` 强唯一，数据库唯一索引为准；禁止 KV get-then-put | `migrations/0001_draws.sql` unique index；并发创建测试 |
| R2 | 同 key 同 payload 回同一单（200 + `Idempotent-Replayed`）；异 payload 409 | 集成测试 |
| R3 | `1 <= count <= total <= 1000`，不适用 80% 限制；旧页面/旧 API 限制保留 | 校验测试 + 旧 i18n 回归 |
| R4 | 严格校验：整数、未知字段、标题/名称限长、未知顶层字段拒绝 | 校验测试 |
| R5 | 冻结 `prizeSlots[{slotId,name}]` 与 `prizeDigest = SHA256(JSON.stringify(规范对象))`；`rosterDigest` 64 hex；规则版本 `openluck-sha256-v1-order` | 摘要/冻结测试 |
| R6 | 目标区块必须 `>= chainHead + DRAW_MIN_BLOCK_MARGIN + 1`；记录创建链高与时间；固定可信 RPC，客户端不可指定 URL | future-block 测试 |
| R7 | 算法与上游 `1cdbd64 selectWinners` 一致；保留 `winnerOrder`，`winners` 为升序副本，`assignments[i]=winnerOrder[i]→prizeSlots[i]` | 算法向量测试 + assignments 测试 |
| R8 | 服务端验证 chainId=1 的真实区块 hash；状态 pending/provisional/completed/failed | 生命周期/RPC 测试 |
| R9 | RPC 失败保持 pending/retryable；不可换区块重抽；finalized 后不可覆写 | 失败恢复、reorg、终态测试 |
| R10 | secret 未配置 fail closed；限速、body 上限、CORS/Origin 边界；密钥不日志 | 401/403/413/429/503 测试 |
| R11 | 公开数据不含 Agent ID/TG/微信/idempotency key/secret/roster；GET 只读不触发 RPC | 泄漏与只读测试 |
| R12 | 页面只用 `textContent` 渲染动态内容，沿用现有视觉风格，不依赖 localStorage | 页面静态检查 + 人工代码审查 |
| R13 | 显式静态资源 allowlist 打包；Functions 编译入口与静态输出分离；记录部署/D1/secret 步骤 | `scripts/package-static.sh` + 打包测试 + `docs/draw-api.md` |

## 用户确认

- 追加合同见 brief 第 17–24 行，用户已确认；覆盖原 `count/total<=0.8` 限制。
- 原工作目录未跟踪的 `AGENTS.md`/`tasks` 必须保留；只在本分支实现。

## 未决问题

无阻塞项。部署时的真实 `D1_DATABASE_ID`、`DRAW_ADMIN_SECRET`、`DRAW_ALLOWED_ORIGINS` 由运维在部署阶段提供，本任务不接触。