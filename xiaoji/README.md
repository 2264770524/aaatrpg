# 小机 · 个人助手单页站

一个跑在 Cloudflare Workers 上的单页应用：聊天、记账、饮食、记忆、2D 手绘房间、书架阅读、布置系统。
线上地址：https://xiaoji.bjin3449.workers.dev

## 目录

```
public/index.html     主程序（约 370KB，单文件：界面 + 全部前端逻辑）
public/agent.js       网页端 Agent 逻辑
public/uno/           和小机打 UNO 的小游戏
public/voices/        16 条日语语音 mp3
public/three.min.js   Three.js（3D 房间用，第三方库）
worker.js             Cloudflare Worker 后端（API 代理、定时任务、飞书、通知）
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
