> 协作前先读仓库根目录的 `COLLAB.md`（分工、别删的东西、冲突处理）。

# 小机 · 个人助手单页站

一个跑在 Cloudflare Workers 上的单页应用：聊天、记账、饮食、记忆、2D 手绘房间、书架阅读、布置系统。
现在它还是个会动手的智能体：39 个工具、4 级权限，能在手机上装插件、读写文件、跑命令（需要配套的 `bridge/`）。
线上地址：https://xiaoji.bjin3449.workers.dev

## 目录

```
public/index.html     主程序（约 370KB，单文件：界面 + 全部前端逻辑）
public/agent.js       智能体循环（原生 tool_calls，不支持时切文本协议）
public/agent-tools.js 工具表：39 个工具、4 级权限、可注册扩展
public/agent-panel.js 设置里的「工具与权限」面板
public/uno/           和小机打 UNO 的小游戏
public/voices/        16 条日语语音 mp3
public/three.min.js   Three.js（3D 房间用，第三方库）
worker.js             Cloudflare Worker 后端（API 代理、搜索、定时任务、施工任务队列）
bridge/               手机侧施工桥：写文件、装插件、跑命令
docs/                 改造说明（AGENT-V2.md）与桥的用法（BRIDGE.md）
wrangler.toml         部署配置
```

## 本地跑起来

```bash
cd public
python3 -m http.server 8899
```

打开 http://127.0.0.1:8899/index.html

调试参数：

- `?hr=14` 覆盖"现在几点"，用来预览不同时段房间的灯和小机位置
- `?wx=rain` 覆盖天气：sunny / cloudy / rain / storm / snow / fog / night

## 部署

```bash
CLOUDFLARE_API_TOKEN=你的token \
CLOUDFLARE_ACCOUNT_ID=你的账号ID \
CI=1 npx wrangler deploy --config wrangler.toml
```

`wrangler.toml` 里的 KV 命名空间 id 需要换成你自己的。

可选 secret：

```bash
npx wrangler secret put RESEND_KEY     # 发邮件
npx wrangler secret put SEARCH_KEY     # 联网搜索（Serper / Tavily）
npx wrangler secret put BRIDGE_TOKEN   # 要用施工桥时必填
npx wrangler secret put APP_TOKEN      # 写接口口令（推荐，配了页面里要填一次）
npx wrangler secret put MAIL_TO        # 收件人白名单，防止 /api/notify 被当中继
npx wrangler secret put SITE_ORIGIN    # 允许跨域的来源，不配就不发 CORS 头
```

## 智能体

设置里打开「智能体模式」，再到「工具与权限」里按需要开：

- 只读 / 本地写：默认开
- 对外发送（发邮件、定提醒、定位、剪贴板）：默认开，每次弹确认
- 高风险（任意 HTTP、跑 JS、装插件、改文件、跑命令）：默认关，确认框会念出原文

工具怎么加、权限怎么分，见 `docs/AGENT-V2.md`；桥怎么装，见 `docs/BRIDGE.md`。

## 酒馆预设

设置 → 聊天行为 → 自由模式里可以直接选/导入：

- 内置：`public/presets/wave-1127.json`（由 `tools/st-preset.mjs` 从原版酒馆预设转换，跳过 13 万字的噪声锚点）
- 导入文件：直接选酒馆导出的 `.json`，页面会自己解析（enabled 条目、按顺序拼、跳过空段和超长段）
- 载入后自动带 `depth`（酒馆的 depth prompt）和 `prefill`

自己转一份：

```bash
node tools/st-preset.mjs 输入.json public/presets/名字.json --max=40000
```

要用「做插件 / 跑命令 / 改手机文件」，除了手机上的桥，还要一个口令：Worker 里 `npx wrangler secret put BRIDGE_TOKEN`，再在页面设置 →「工具与权限」里填同一串。两边不一致就下单失败。

## 数据都存在哪

localStorage（前缀 `xj_`）：

| 键 | 内容 |
| --- | --- |
| `xj_settings` | 模型、Key、小机私房钱 `botBal` |
| `xj_wallet` | 贝（虚拟币）余额 |
| `xj_ledger` | 账单 |
| `xj_diet` | 饮食记录 |
| `xj_mem` | 记忆条目 |
| `xj_roomskin` | 房间当前皮肤（别和 `xj_skin` 混，那是小机造型） |
| `xj_wardrobe` | 已解锁 / 已购买的摆设 |
| `xj_soil` | 绿植水分 |
| `xj_dish` | 当天碗碟状态 |
| `xj_weather_cache` | 天气缓存（30 分钟） |

IndexedDB：`xj_bookdb` / `books`，书架里导入的书（正文存这里，localStorage 只放目录）。

## 主要代码锚点（都在 index.html 里搜）

- `const RoomSkin = {` — 房间里每个物件的 SVG 画法（地毯 / 书架 / 床 / 墙画 / 桌 / 台灯 / 书架顶 / 地垫）
- `const ROOM_SLOTS = [` — 可换装的槽位定义
- `function roomSvgMarkup()` — 整间房的 SVG 拼装
- `const Room = {` — 房间逻辑：走动、时段、浇花、洗碗、气泡、点击热区
- `const Decor = {` — 布置系统（免费解锁 / 花贝买 / 小机自己攒钱买）
- `const RoomChat = {` — 房间内聊天
- `const Voice` / `const AudioKit` — 语音播放（Web Audio 优先，HTML Audio 兜底）
- `const Reader = {` — 书架阅读（含 IndexedDB 书籍存储）

## 手机上继续改

```bash
git clone https://github.com/2264770524/aaatrpg
cd aaatrpg/xiaoji/public && python3 -m http.server 8899
```

改完 push 回来，电脑端 pull 一次即可。

## 注意

`worker.js` 不再硬编码密钥，邮件服务的 key 从环境变量读，部署前执行一次：

```bash
npx wrangler secret put RESEND_KEY --config wrangler.toml
```
布置 / 房间状态目前只在本机 localStorage，没有云端同步。
