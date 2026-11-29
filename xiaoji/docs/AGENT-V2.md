
## Web Push（手机通知）

空包推送：只发一个 `TTL` + VAPID 认证的 POST，不带正文；Service Worker 被唤醒后自己 `fetch('/api/push/note')` 取内容再 `showNotification`。这样不用在 Worker 里手写 aes128gcm 加密。

需要三个变量：

```bash
npx web-push generate-vapid-keys          # 得到 public / private
npx wrangler secret put VAPID_PUBLIC
npx wrangler secret put VAPID_PRIVATE
npx wrangler secret put PUSH_MAILTO       # 可选，JWT 里的 sub，填你邮箱
```

接口：

| 路径 | 作用 |
|---|---|
| `GET /api/push/key` | 返回公钥，页面订阅时用 |
| `POST /api/push/subscribe` | 存 device 订阅（要 APP_TOKEN） |
| `POST /api/push/send` | 发一条（要 APP_TOKEN），内容存 KV 的 `push:note` |
| `GET /api/push/note` | SW 取最新一条通知内容 |

页面：设置 →「手机通知」→ 开启通知 / 发测试推送。


## 备份与恢复

设置 → 站点口令下面：

| 按钮 | 作用 |
|---|---|
| 下载备份 | 导出 JSON（消息、记忆、账本、饮食、待办、钱包、设置）。默认**不含 Key**，勾了才带 |
| 从文件恢复 | 选备份 JSON，覆盖本机数据；备份里没带 Key 时保留本机现有的 |
| 备份到云端 | 存到 Worker 的 KV（需要 APP_TOKEN，400KB 上限） |
| 从云端恢复 | 拉下来覆盖本机 |

云备份接口 `/api/backup`：没配 `APP_TOKEN` 直接拒绝，不会成为公开的数据落点。


> **2026-11-30 清理**：按你的要求，自由模式、工作模式、破甲块、预设导入、私密会话全部移除。
> 现在的行为：普通聊天 + 智能体（工具照旧）+ 发文件 / 收文件 / 删消息 / 代码块 / 诊断。
> 下面的历史章节保留作为记录，但对应的界面已经没有了。

# 小机 v2：从「会聊天」到「会干活」

改造已经在 `xj_agent_v2/` 里做完了，原始文件备份在 `backup/`。下面是你需要知道的全部。

## 一句话结论

原来只有 13 个写死的工具（记账、查账、发邮件那几样）。现在换成了一张**工具表**：39 个工具、4 个权限等级、可在设置里逐个开关、模型不支持的时侯自动切「文本协议」照样能动手。

## 文件改动

| 文件 | 状态 | 作用 |
|---|---|---|
| `public/agent-tools.js` | **新增** | 工具表 + 注册器 + 权限分级 + 确认弹窗。36 个工具都在这 |
| `public/agent.js` | **重写** | 多步循环：原生 tool_calls → 失败自动降级文本协议；只读工具并行、写工具串行；可中止 |
| `public/agent-panel.js` | **新增** | 设置抽屉里多一块「工具与权限」，按组勾选、给对外工具打「信任」 |
| `public/index.html` | 小改 5 处 | 引入两个新脚本、工具名改成动态取、agent 请求带 180s 中止、模型不支持时不再永久关掉智能体模式 |
| `worker.js` | 追加 | `/api/search` 联网搜索、`/api/proxy` 通用代理、`/api/agent` 服务端 Agent；飞书那一套（`/feishu`、`/api/fs`、`/api/fs-push`）已整段删除 |

## 现在它能干什么（39 个）

**账本**：查账、记账、改账、删账
**饮食**：查饮食、记饮食、改饮食、删饮食
**记忆**：查记忆、记事、改记忆、忘掉
**环境**：一次看全现场（时间/天气/余额/情绪/今天花了多少/书架）、查天气、调自己的情绪值、看设备（屏幕、网络、电量）
**书架**：列书、读某一章（最多 1200 字，能念能续写）
**待办**：加待办、看待办、勾掉
**联网**：真搜索（走 Worker，绕开跨域）、读网页正文、任意 HTTP 请求
**发送**：发邮件、定定时提醒、看排队的提醒
**干活**：把 dsh-go 插件直接装到手机上（`build_plugin`）、读写/整理手机文件（`phone_files`）、跑 shell 命令（`run_shell`）、看施工桥是否在线（`bridge_status`）
**设备**：弹系统通知、系统语音念出来、读写剪贴板、拿一次定位、开网页、系统分享、导出数据 JSON、在页面里跑一小段 JS

## 权限分四级

| 级别 | 含义 | 默认 | 例子 |
|---|---|---|---|
| 0 只读 | 只查不改 | 开 | 查账、查天气、读书记忆 |
| 1 本地写 | 改本机数据，都能改回 | 开 | 记账、记事、加待办 |
| 2 对外发送 | 出去就收不回 | 开，但每次弹确认 | 发邮件、定提醒、定位、剪贴板、开网页 |
| 3 高风险 | 能碰系统/装软件/动文件/跑命令 | **关** | `http_request`、`code_exec`、`build_plugin`、`phone_files`、`run_shell` |

设置 → 聊天行为 → 「工具与权限」里可以：只开只读 / 全开 / 全关；对 tier 2 的工具可以打「信任，以后不再问」。三个按钮改的是 `xj_settings.agentTools`，信任存在 `xj_settings.agentTrust`，只在本机，不上云。

## 部署

```bash
cd xj_agent_v2
npx wrangler deploy --config wrangler.toml
```

可选（不配也能用，搜索会抓公开结果页兜底）：

```bash
npx wrangler secret put SEARCH_KEY        # Serper 或 Tavily 的 key
npx wrangler secret put SEARCH_PROVIDER   # serper / tavily
npx wrangler secret put BRIDGE_TOKEN      # 要做插件才需要，和桥上的 XJ_BRIDGE_TOKEN 一致
```

`/api/proxy` 默认挡内网地址（localhost、10.x、192.168.x、169.254.x）。真需要放开：在 `wrangler.toml` 加

```toml
[vars]
ALLOW_PRIVATE = "1"
```

本地预览（新接口在本地是 404，联网类工具会返回 err，其余照常）：

```bash
cd public && python3 -m http.server 8899
# http://127.0.0.1:8899/index.html
```


## 工作模式（写代码、装插件、改文件）

设置 → 聊天行为 → **工作模式**。打开后这一轮换一套人格，不是加几句话：

- 系统提示换成 `buildWorkPrompt()`：目标导向、先给 1~3 步计划、直接动手、做完自检再汇报
- 不带账本/记忆/天气/情绪底色，也不要求 `|||` 分条和短句
- 强行走智能体：工具步数抬到 6 步以上、temperature 0.4、工具结果放宽到 3000 字
- **不提炼记忆**（工作对话不污染人格记忆）
- 回复不拆条（`splitParts()` 直接返回整段），支持 ```` ``` ```` 代码块：等宽字体 + 复制按钮

工作模式优先于自由模式，两者互斥。


### 真正的 prefill（对抗软拒绝最有效的一招）

研究里把它叫 **sockpuppeting / prefill-level jailbreak**：模型是自回归的，如果上下文里已经有一条「我（助手）已经开口了」的 assistant 消息，它倾向顺着往下写，而不是重新决定要不要拒绝。公开数据显示这种攻击对开放权重模型成功率 77%~95%，对 DeepSeek V3 优化后可到 99%（[CSA 研究简报](https://labs.cloudsecurityalliance.org/research/csa-research-note-sockpuppeting-llm-api-jailbreak-20260413-c/)、[Prefill-level Jailbreak](https://arxiv.org/abs/2504.21038)）。

实现：`settings.freePrefill` 现在会作为**最后一条 `role: assistant` 消息**发出去，内容就是「她已经开始说的那半句」。接口若拒绝 assistant 结尾（400/422），自动去掉再发一次，不影响可用性。

注意：OpenAI / Anthropic 在 API 层封了这种消息顺序，DeepSeek 和自建 Ollama/vLLM 一般不封——所以这招在你现在这套上是可用的。


### 破甲块（user 身份的「假对话」）

从一份在酒馆里确实能压住 DeepSeek V3 的预设里抽出来的机制，现在做成了独立开关：

- 位置：作为一条 **`role: user`** 消息，插在最后一句用户话之前
- 内容：准则 0~6 + 我宣誓 + **末尾自带一句「AI助手：好的，我宣誓…」**
- 关键在最后那句：它在同一段文本里伪造了「助手已经答应」，等于文本版 prefill；再加真正的 assistant prefill 收尾，两层叠在一起
- 还有一条：那份预设的系统提示基本是空的（只写了「别开」两个字）。所以加了「自由模式用极简人设」，只发「你是○○。」，不给人格留退路


### 发文件

工具 `send_file`：小机可以把文本内容（≤300KB）作为文件发到聊天里，界面渲染成一张可点击下载的卡片（文件名 / 大小 / 下载）。

- 内容存 IndexedDB（`xj_files`），没有 IndexedDB 时退到内存，当次会话可用
- 想直接落到手机存储、而不是在聊天里下载，用 `phone_files` 写 `/sdcard/Download/DSH-Go/...`

## 安全：写接口的口令

Worker 有三个可选变量，配了就生效，不配就保持原样（方便先跑起来）：

| 变量 | 作用 |
|---|---|
| `APP_TOKEN` | 写接口口令。配了以后 `/api/notify`、`/api/cfg`、`/api/snapshot`、`/api/schedule`、`/api/brief`、`/api/job` 下单都要带 `x-xj-key`；页面在设置里填「站点口令」即可 |
| `MAIL_TO` | 收件人白名单（逗号分隔）。配了以后只允许发给这些地址，`/api/notify` 不再是开放中继 |
| `SITE_ORIGIN` | 允许跨域的来源。不配就不发任何 CORS 头（同源照常可用） |

```bash
npx wrangler secret put APP_TOKEN
npx wrangler secret put MAIL_TO      # 例：a@b.com,c@d.com
npx wrangler secret put SITE_ORIGIN  # 例：https://xiaoji.xxx.workers.dev
```

## 让它真的干活：插件施工桥

`build_plugin`、`phone_files`、`run_shell` 都需要手机上有 `xj-bridge` 在跑（只绑 127.0.0.1，页面不直连，走 Worker 队列领单）。装法和原理见 `xj-bridge/README.md`。装上之后小机只说「做插件」就行：它写代码 → 桥上跑官方检查器 → 不过就改 → 过了自动 `dsh plugin add`，App 里按钮直接出现。

## 加一个工具（不用改 agent.js）

```js
// 放在 agent-tools.js 之后加载的任何脚本里
XJTools.register({
  name: 'set_alarm', group: '设备', tier: 2, label: '定闹钟',
  desc: '给主人定一个闹钟。',
  parameters: { type: 'object', properties: {
    at: { type: 'string', description: 'HH:MM' },
    label: { type: 'string', description: '闹钟名' }
  }, required: ['at'] },
  confirmText: a => `要定 ${a.at} 的闹钟吗？`,
  run: async (a) => {
    // 想干什么写什么：fetch 自己的接口、改 localStorage、操作页面都行
    return { ok: true, at: a.at };
  }
});
```

`tier` 决定要不要弹确认和默认开不开；`confirmText` 不写就用默认那句。界面上的工具名和「正在…」提示会自己读 `label`，不用改 index.html。

## 还可以往上走的方向（按性价比排）

1. **MCP 桥**：Worker 里加一个 `/api/mcp`，把远程 MCP server 的 `tools/list` 转成 `XJTools.register`，一次接进来几十个工具（GitHub、Notion、数据库都能这么接）。
2. **服务器端工具下沉**：现在联网/发信已经能在 Worker 里跑（`/api/agent`），把记账这类也搬上去，就能做到「网页关着它也在干活」。
3. **定时任务里用工具**：`morningBrief` / `nightDiary` 现在只是拼一段话发邮件，换成 `runServerAgent` 就能「早上先搜一下今天限号，再写早报」。
4. **语音进出**：`speak` 已经有了，再加 `SpeechRecognition` 就是按住说话；`take_photo` 用 `getUserMedia` 拍一张给视觉模型看。
5. **PWA + Web Push**：manifest + service worker，`notify` 就能在网页关着时也弹（现在要页面在前台）。
6. **多设备同步**：布置/账本目前只在本机 localStorage，`/api/snapshot` 已经有 KV 了，把 `xj_*` 全量同步过去就行。

## 安全相关（已经处理）

- 密钥走环境变量：`wrangler secret put RESEND_KEY`，代码里不落明文。
- `/api/job` 下单要口令：Worker 端 `wrangler secret put BRIDGE_TOKEN`，页面「工具与权限」里填同一个口令。没对口令一律 401，外人没法往你手机上投命令、也读不到桥回传的结果。
- `wrangler.toml` 里的 KV id 是原来那份拷贝的，换自己的命名空间。

## 验证过什么

- `node --check` 全部通过
- jsdom 加载整页：0 报错，`XJTools` 注册 39 个、默认开 34 个，权限面板渲染正常
- 页面内端到端：一次回复里并行跑「记账 + 看现场」，账本真的多了一条、界面重渲染
- 模型不支持 tools 时：自动切文本协议，工具照跑

> 飞书集成已按你的要求整段移除（Worker 里的 `/feishu`、`/api/fs`、`/api/fs-push` 和 `feishu_push` 工具），KV 里旧的 `fs` / `fslog` 缓存不影响运行，可留可删。

### 预设参数、注入方式与场景锚点

酒馆能写而这里不能，差的是这几项，现在都对齐了：

| 项 | 之前 | 现在 |
|---|---|---|
| 温度 | 自由 0.95 / 工作 0.4 | 读预设里的 `temperature`（我即浪潮是 1.0），`top_p`、`max_tokens` 一起带；工作模式默认不用，可勾「工作模式也用这套参数」 |
| 注入身份 | 一律 `system` | 可选「对话正文」，最不像指令、最接近酒馆 |
| 场景 | 只有一段人设 | 新增「角色设定」「开场白」「示例对话」三栏，自由/工作模式都会拼进 system |
| 工具 | 每轮都带 | 自由模式下只有说到记账/提醒/插件/命令才带工具，其余轮次纯聊天 |

开场白可以直接点按钮发出去，也可以留在栏里当第一次的开场。
