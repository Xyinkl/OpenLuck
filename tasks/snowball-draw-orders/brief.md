# OpenLuck — Snowball抽奖单API

用户授权：Snowball同步向OpenLuck下单，必要时给OpenLuck新增接口。项目原工作目录未跟踪AGENTS.md/tasks必须保留；实现只在本worktree snowball-draw-orders分支，不修改主工作目录，不push/deploy/访问生产凭据/创建真实抽奖。

角色按NeoCoding SOP：Codex审查；实际编码DeepSeek bailian/deepseek-v4.1-flash-1017。当前任务仅准备，还未派工。

目标契约：POST /api/draws 创建未来区块抽奖单；GET /api/draws/:id 查询；页面 /draw.html?id=... 公开显示参数、目标区块、结果与验证材料。Snowball服务端以专用secret认证创建，无密钥进网页或仓库。公开查询不含Agent ID、TG、微信、签名secret。

不可变抽奖单：random UUID或稳定安全ID，clientId+Idempotency-Key唯一；相同key同payload回同单，异payload409。需强一致唯一约束（D1事务/唯一索引或DO），不能用KV先get后put宣称并发幂等。配置支持2<=total<=1000，1<=count<total，count/total<=0.8；严格整数与未知字段校验，标题限长；必含名单/奖品冻结摘要sha256、规则版本，目标区块必须大于链上latest+最小余量。创建接口向可信固定RPC查询链高；客户端不能指定RPC URL。记录创建时链高与创建时间。

结果：使用固定上游1cdbd64 selectWinners算法，兼容测试向量，公开规则版本。服务端验证对应真实Ethereum chainId=1区块hash，不接受用户winners/hash当真；至少选定确认策略并明确status pending/provisional/completed/failed。Snowball可轮询触发幂等结算；后台浏览器关闭不影响持久单，查询不依赖网页localStorage。无需伪造定时器永远运行。RPC失败pending/retryable、不可换区块重抽；finalized检查后结果不可覆写。

兼容：原index.html/history.html和/api/lottery不改行为、不覆盖旧KV键；新增独立D1绑定/迁移清楚文档，无绑定时新API503且旧站正常。后台secret未配置failclosed、限速、body上限、CORS/Origin边界、密钥不日志。页面用户内容textContent防XSS，已有视觉风格。

验收：真实HTTP handler本地测试（fakeRPC/数据库适配或wrangler本地D1）鉴权、幂等并发、参数冻结、过去区块拒绝、不同链/区块/哈希拒绝、RPC失败恢复、终态不重抽、公众不泄露secret、上游算法同向量。不得线上测试开奖。记录部署步骤、所需D1/secret配置，handoff交Codex。

## 用户已确认的追加合同（覆盖前述count比例限制）
一次抽完所有奖品，一个倒计时，统一展示中奖人和对应奖品。
新接口参数1<=count<=total<=1000，不限制80%；旧网页/旧API原限制完全保留，新单走draw.html验证。
新增prizeSlots数组[{slotId, name}]，长度=count，slotId唯一且限长/安全字符，name限100字；冻结按数组顺序不可变。prizeDigest必须等于JSON.stringify(prizeSlots规范对象)的SHA256，rosterDigest为Snowball名单承诺64hex。
算法抽取过程与上游selectWinners一致；保留去重原始选出顺序winnerOrder，winners为其数值升序副本。依winnerOrder[i]对应prizeSlots[i]，返回assignments[{number,slotId,name}]。这样集合可按原算法复验，奖品分配也公开可复验，禁止升序编号直接配不同价值奖品。
新增规则版本固定openluck-sha256-v1-order。公开单据不含玩家Agent ID/TG/微信；由Snowball私下号码映射到Agent ID。

部署准备必须提供显式静态资源打包allowlist，避免直接发布项目根目录时把tasks、测试、迁移或本地文件作为公开静态资源。不自行部署；Pages functions编译入口与静态输出分离并在handoff说明。不要升级/改变旧页面逻辑或现有KV键。
