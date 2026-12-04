# Cloudflare运维与验收（2026-12-04）

Codex负责部署，DeepSeek实现。原生产版本1cdbd64，原Cloudflare生产部署bc1820ba-a0d5-4849-9a0e-9bb9c39491a1可回退。

- 新建独立D1：openluck-draws-production、openluck-draws-preview，已分别迁移0001；旧KV数据不变。
- 生产/预览使用不同服务端secret，凭据仅存系统私密配置/Cloudflare secret；仓库没有凭据。
- Wrangler明确发布dist，保留生产旧KV，预览绑定独立preview KV/D1。Cloudflare Git构建命令改为npm run package:static、输出dist，防止仓库任务文件/测试/迁移发布为静态资源。
- 预览部署44056b14：鉴权401；授权但空参数400，无订单创建。
- 仅preview D1插入明显标记“仅预览测试 · 合成数据 · 非真实抽奖”的人工测试行00000000-0000-4000-8000-000000000014。生产没有该行，未调用真实create/settle。
- 浏览器检查完整中奖顺序及奖品分配；修复长hash撑开页面。最终实测320px scrollWidth=320，390px scrollWidth=390，截图见screenshots。
- 预览alias一度缓存上一部署HTML；使用不可变部署URL复验通过，非误判空白加载页。
- 生产已部署：GitHub main 6c8a5b1，Cloudflare canonical deployment b7f48871-5e14-4ebd-a86f-eb496e2f1756，deploy success；先行direct deployment 3a13f40a。
- Codex独立复跑55/55测试通过。生产首页/历史/验证页面200，合成测试ID查询404，生产draws COUNT(*)=0。未授权创建401，正确服务端鉴权+无效空参数400，无订单创建。
- 只发布10项白名单静态文件。请求/wrangler.toml与/tasks/...返回站点默认HTML，不返回配置/文档内容。
- Snowball服务器真实Node fetch鉴权探测400 INVALID_FIELD通过，服务凭据匹配；不执行真实create或settle。
