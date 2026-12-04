# Codex复审（当前实现尚在开发，交接后处理）

1. 必须修复：settle.js/getFinalizedBlockNumber目前在RPC缺失finalized时以64 confirmations fallback标记finalized=true/completed。这不是Ethereum finalized，且与Snowball契约不符。删除该替代路径；缺失/失败必须保持pending/provisional并可重试。只有验证finalized区块数据合法且高度>=target才完成。不得仅parse number忽略finalized响应hash/结构校验。
2. 结果前后参数须与D1不可变快照匹配，completed不可覆盖；检查并发不同hash写入/终态回退测试。公开验证页不要把provisional当中奖结果最终发放。
3. 项目原无D1，新增binding缺失必须新接口503而旧页面/接口正常。上线打包必须allowlist，不能把本地tasks/测试/迁移/package文件通过根目录静态发布。
4. 对返回公网的RPC错误只给稳定错误码/通用说明，不把原始provider message（可能含私有API URL/查询密钥）直接返回。
5. 创建幂等重试必须先查现有单，再检查是否已过目标，避免网络超时后无法找回已创建单；当前实现先查existing方向正确，保留并测试。

约定仍为一次多奖品：winnerOrder对应冻结prizeSlots，winners为升序兼容集合。Snowball将独立RPC复验finalized及hash/排序/分配，不信任单纯结果列表。
