# Tasks — snowball-draw-orders

实际执行模型：`bailian/deepseek-v4.1-flash-1017`
工作树：本仓库 `snowball-draw-orders`（基线 `1cdbd64`）
写入范围：仅本分支新增/修改文件；未触碰主工作目录或其他 worktree。

| # | 任务 | 状态 | 文件 | 验收 |
| --- | --- | --- | --- | --- |
| T1 | 共享配置/错误/HTTP/工具 | done | `functions/api/_lib/draws/{config,errors,http,util}.js` | 编译通过 |
| T2 | 请求校验与摘要 | done | `validate.js` | 严格类型/未知字段/摘要测试 |
| T3 | 上游算法复刻 | done | `algorithm.js` | 3 组固定向量 + 独立 Python fixture |
| T4 | 可信 RPC 客户端 | done | `rpc.js` | 错误链/区块/结构测试 |
| T5 | D1 存储与幂等 | done | `store.js`、`migrations/0001_draws.sql` | 唯一索引/并发/重放测试 |
| T6 | 结算状态机 | done | `settle.js` | pending/provisional/completed/failed、reorg、恢复 |
| T7 | 公开序列化白名单 | done | `serialize.js` | 泄漏测试 |
| T8 | 三个 API handler | done | `functions/api/draws.js`、`draws/[id].js`、`draws/[id]/settle.js` | 鉴权/方法/状态码测试 |
| T9 | 公开验证页 | done | `draw.html` | 仅 textContent、无 localStorage 检查 |
| T10 | 测试基础设施 | done | `tests/worker.mjs`、`tests/helpers/fake-rpc.mjs` | Miniflare 真实 D1 |
| T11 | 集成测试 | done | `tests/draws.test.mjs` | 32 个用例 |
| T12 | 算法测试 | done | `tests/draws-algorithm.test.mjs` | 7 个用例 |
| T13 | 静态 allowlist 打包 | done | `scripts/package-static.sh`、`scripts/static-allowlist.txt`、`package.json` | 排除 tasks/tests/migrations/functions |
| T14 | 缓存头/配置/README | done | `_headers`、`wrangler.toml`、`README.md` | `/draw.html` 60s；D1 注释示例 |
| T15 | 对外文档 | done | `docs/draw-api.md` | 契约/状态机/错误/部署/回退/验证 |
| T16 | 全量验证 | done | — | 55/55 测试、打包、functions build |
| T17 | 任务交接文件与提交 | done | `tasks/snowball-draw-orders/*`、git commit | 本文件 + handoff |

依赖：T2/T3/T4/T5/T7 → T6/T8 → T10/T11；T13/T14/T15 可并行；T17 最后。

状态说明：`done` 表示已实现并有本地证据；部署与主网行为不在本任务范围。