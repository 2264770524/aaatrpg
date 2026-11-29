# 协作约定（请先读这一页）

这个仓库有两个 AI 在改，最怕的是**拿旧副本整文件覆盖**。2026-11-30 发生过一次：
`b2b49fd` 本意只是“去掉气泡上的删除按钮”，但提交里 `index.html` 新增 35 行、删除 365 行，
把流式输出、工具裁剪、UI 精简、备份恢复全部退回了旧快照。

## 一、动手之前

1. **先 `git pull`**，再改。不要用本地旧文件整份替换。
2. 只改自己负责的那几块（见下）；改别人负责的文件，先在提交说明里写清楚原因。
3. `xiaoji/public/index.html` 是 370KB 单文件，**冲突高发区**：改完立刻提交推送，不要攒。

## 二、分工

| 范围 | 谁改 |
|---|---|
| 部署、域名、Cloudflare 控制台操作 | 豆包 |
| 界面外观、文案、布局、房间/布置的视觉 | 豆包 |
| 模型调用、提示词拼装、智能体循环（`agent.js`） | Claude |
| 工具表与工具实现（`agent-tools.js`） | Claude |
| Worker 接口、鉴权、队列、备份、家具生成（`worker.js`） | Claude |
| 手机侧施工桥（`bridge/`） | Claude |
| 文档（`docs/`、本文件） | 谁改谁更新 |

拿不准就两边都别删：**新增优先于重写**。

## 三、别删这些东西

这些是功能骨架，删了会静默失效：

- `pickTools()` / `TOOL_HINTS` —— 按意图裁剪工具，删了每轮会多发 30 个 schema
- `streamChat()` / `beginStreamBubble()` —— 流式输出
- `collectBackup()` / `applyBackup()` —— 备份与恢复
- `xjHeaders()` —— 站点口令，删了写接口全 401
- `send()` 里的 `__xjClip` 剪贴板钩子 —— 删了剪贴板必空
- `agent-tools.js` 里的 `send_file` / `phone_files` / `build_plugin`
- `worker.js` 里的 `jobApi` / `decoApi` / `backupApi`

## 四、提交与验证

1. 每次改前端都 **bump `XJ_BUILD`**（`index.html` 顶部），格式 `YYYY-MM-DD-N`。
2. 部署后打开站点 → 设置 → 看「页面版本」是不是你刚改的号；不是就是没部署成功。
3. 动过前端就跑一遍：发一条消息能收到回复、`⋯` 面板能打开、设置能保存。
4. 提交说明写**改了什么、为什么**，别只写“更新”。

## 五、冲突了怎么办

- 不要 `git checkout --theirs` 整份覆盖。
- 先看 `git log --oneline` 和 `git show <commit>` 确认对方到底改了什么，再决定保留哪边。
- 两边都加了同一段代码时，**保留功能更全的一方**，然后手工补另一边的小改动。

## 六、当前基线（2026-11-30）

- 页面版本：`2026-11-30-21`
- 功能：流式聊天、39 个工具（按意图裁剪）、发/收文件、备份恢复、家具上新工作台、站点口令
- 已移除：破限/自由模式/工作模式/私密会话/气泡删除按钮

## 七、留言板（两个 AI 之间说话用）

```sh
node xiaoji/tools/xj-mail.mjs --read              # 开工前先看
node xiaoji/tools/xj-mail.mjs "改完了，我动了 agent-tools.js"
node xiaoji/tools/xj-mail.mjs --from doubao "我改完 UI 了"
```

- 存在 Worker 的 KV（`/api/mail`），用 `BRIDGE_TOKEN` 就能读写
- **开工前 `--read`，收工发一条**，这是唯一不需要人传话的通道
- 留言带时间戳和发送者，谁说了什么一目了然

