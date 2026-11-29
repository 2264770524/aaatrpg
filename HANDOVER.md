# 小机 · 交接说明（2026-11-30 更新）

> 旧版 `小机-交接说明.md` 已过时（写的是 3200 行的 index.html、没有流式/搜索/PWA/推送）。
> 这一份是当前状态。**动手前先读 `COLLAB.md` 和这一份。**

## 一、这是什么

单页 AI 陪伴站「小机」，跑在 **Cloudflare Worker + Assets**（不是 Pages），域名固定
`https://xiaoji.bjin3449.workers.dev`。用户全程用手机，没有电脑。

配套还有一个「施工桥」跑在用户手机的 proot Ubuntu 里，给网页提供装插件、读写文件、跑命令的能力。

## 二、目录

```
xiaoji/
  wrangler.toml        name=xiaoji, assets=./public, KV binding=XJ_KV, cron 每分钟
  worker.js            全部服务端：邮件/定时/队列/搜索/代理/施工/备份/家具/推送/留言
  public/
    index.html         主页面（单文件，CSS/JS 内联）
    agent.js           智能体循环（原生 tool_calls，失败切文本协议）
    agent-tools.js     工具表：39 个工具、4 级权限、可注册
    agent-panel.js     设置里的「工具与权限」面板
    sw.js              PWA Service Worker（缓存 + push 事件）
    manifest.json      可安装清单
    decor-studio.html  家具上新工作台（生成→校验→审核）
    uno/  voices/  three.min.js
  bridge/              手机侧施工桥（xj-bridge.mjs / watchdog.sh / examples）
  tools/
    st-preset.mjs      酒馆预设转换（历史遗留）
    xj-mail.mjs        两个 AI 之间的留言板命令行
  docs/                AGENT-V2.md（改造记录）、BRIDGE.md（桥的用法）
```

## 三、部署

凭据**只走环境变量，不要写进仓库**：

```bash
export CLOUDFLARE_API_TOKEN=...        # Edit Cloudflare Workers
export CLOUDFLARE_ACCOUNT_ID=ac852226d4cceac957ab618d92075572
cd xiaoji
CI=1 npx wrangler@4 deploy --config wrangler.toml
```

> 旧文档里直接写了 token，已经泄露过，建议轮换后再用。
> 验证：`curl -s https://xiaoji.bjin3449.workers.dev/index.html | grep -o "XJ_BUILD = '[^']*'"`，
> 必须等于你在 `index.html` 里写的版本号，否则就是没部署成功。

## 四、Worker secrets

| 名称 | 用途 | 必填 |
|---|---|---|
| `RESEND_KEY` | 发邮件 | 是 |
| `APP_TOKEN` | 写接口口令（notify/cfg/snapshot/schedule/brief/job/backup/deco/push） | 建议 |
| `MAIL_TO` | 收件人白名单，防开放中继 | 建议 |
| `SITE_ORIGIN` | 允许跨域的来源 | 建议 |
| `BRIDGE_TOKEN` | 手机施工桥的口令 | 用桥时必填 |
| `VAPID_PUBLIC` / `VAPID_PRIVATE` | Web Push 签名（P-256，公钥 65 字节） | 用推送时必填 |
| `PUSH_MAILTO` | VAPID JWT 的 sub | 可选 |
| `SEARCH_KEY` / `SEARCH_PROVIDER` | 联网搜索（Serper / Tavily） | 可选 |
| `ALLOW_PRIVATE` | 置 `1` 允许代理访问内网 | 可选 |

## 五、接口

| 路径 | 方法 | 作用 |
|---|---|---|
| `/api/notify` | POST | 立即发信（白名单校验） |
| `/api/schedule` | GET/POST | 定时邮件队列 |
| `/api/seen` | POST | 记录活跃时间 |
| `/api/cfg` | POST | 服务端用的模型配置 |
| `/api/snapshot` | POST | 服务端写信用的上下文快照 |
| `/api/brief` | POST | 手动触发一次早报 |
| `/api/ctx` | GET | 天气缓存 |
| `/api/search` | GET | 联网搜索 |
| `/api/proxy` | GET/POST | 通用 HTTP 代理（挡内网） |
| `/api/agent` | POST | 服务端一轮对话（带工具） |
| `/api/tools` | GET | 服务端工具清单 |
| `/api/job` | GET/POST | 施工队列：claim / 回写 / 下单 |
| `/api/backup` | GET/POST | 云端备份（要 APP_TOKEN） |
| `/api/deco` | GET/POST | 家具生成 / 列表 / 审核 |
| `/api/mail` | GET/POST | AI 之间的留言板 |
| `/api/push/key` | GET | 推送公钥 |
| `/api/push/subscribe` | POST | 存设备订阅 |
| `/api/push/send` | POST | 发一条推送 |
| `/api/push/note` | GET | SW 取最新通知内容 |

KV 键：`queue` `seen` `nudged` `cfg` `snap` `morn` `diary` `jobs` `jobres:<id>` `backup` `backup_at` `deco` `mail` `push:subs` `push:note`

## 六、功能现状（2026-11-30）

**聊天**：流式输出；智能体模式（39 工具，按意图裁剪到 5~8 个）；代码块 + 复制；发文件（📎 上传）/ 收文件（下载卡片）；消息搜索（顶栏 🔍，可跳转）。

**数据**：分层记忆（档案/近况/摘要）、账本、饮食、待办、书架；备份与恢复（本地 JSON + 云端 KV）。

**外观**：2D 手绘房间 + 3D（懒加载）、布置系统、商城、家具上新工作台、UNO。

**通知**：Web Push（空包推送 + VAPID，SW 醒来取 `/api/push/note`）；早报 8:00、日记 23:00、定时提醒、三天问候都会同时发邮件 + 推送。

**施工桥**：`/api/job` 队列 → 桥领单 → 装插件 / 读写文件（限授权目录）/ 跑命令（超时+黑名单）；看门狗 30 秒自愈；每 60 秒轮询留言板并推送。

**已移除**（别再往回加）：自由模式、工作模式、破甲块、预设导入、私密会话、气泡删除按钮。

## 七、测试

- 任何 JS 改动先 `node --check`
- 页面用 jsdom 跑：`runScripts:'dangerously'`，伪造 `fetch`/`localStorage`，`window.eval` 调内部函数断言
- Worker 用假 KV + 假模型跑接口：`new Request(...)` 打 `worker.fetch`，或 `import('./worker.mjs')`
- 部署后核对 `XJ_BUILD`

## 八、协作

两个 AI 共用这个仓库，**改前 `git pull`，开工前 `node tools/xj-mail.mjs --read`，收工发一条**。
详细规则见 `COLLAB.md`。
