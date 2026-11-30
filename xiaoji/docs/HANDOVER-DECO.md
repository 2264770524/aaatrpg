# 交接 · 家具上新（2026-11-30）

> 给下一个会话：上下文快满了，这一份是当前状态和工作重点。**先读 `COLLAB.md` 和 `HANDOVER.md`，再读这份。**

## 0. 一句话

小机（Cloudflare Worker 单页站）里有个「家具上新」：模型生成 SVG 家具 → 校验 → 人工审核 → 上架到房间商城。现在的工作重点是**让生成的东西更好看、更多样、更能成套**。

## 1. 坐标

| 项 | 值 |
|---|---|
| 站点 | https://xiaoji.bjin3449.workers.dev |
| 仓库 | `2264770524/aaatrpg`，推送用 deploy token（在旧 `小机-交接说明.md` 里，**建议轮换**） |
| 本地工作区 | `/tmp/aaatrpg`（改这里、推这里） |
| 部署副本 | `/root/workspace/xiaoji-deploy`（从 `/tmp/aaatrpg` 复制后 `wrangler deploy`） |
| 当前版本 | `XJ_BUILD = 2026-11-30-27`（在 `public/index.html` 顶部，每次改前端必须 bump） |
| 部署 | `CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=ac852226d4cceac957ab618d92075572 CI=1 npx wrangler@4 deploy --config wrangler.toml` |

部署后**必须核对**：`curl -s https://xiaoji.bjin3449.workers.dev/index.html | grep -o "XJ_BUILD = '[^']*'"` 或直接看设置页「页面版本」。注意：`wrangler.toml` 已设 `run_worker_first = true` + HTML `no-store`，否则会看到边缘缓存的旧页面。

## 2. 相关文件

```
xiaoji/worker.js                    # 生成/校验/去重/变体/存储 全在这
xiaoji/public/decor-studio.html     # 工作台：选风格/主题/数量 → 生成 → 预览 → 上架/变体/丢弃
xiaoji/public/index.html            # 主站；「⋯ → 🆕 上新」打开工作台
```

## 3. 数据结构（KV 键 `deco`，数组，最多 60 条）

```js
{
  id: 'deco-xxxx-0',        // 或 -v0（变体）
  name: '星辉烛台',          // ≤12 字
  slot: 'floor|wall|desk|rug|window|shelf',
  price: 120,                // 30~600 贝
  note: '晚上点着刚好',       // 小机的推荐语 ≤30 字
  style: '魔法',             // 中文风格名
  batch: '魔法·星夜',        // 风格·主题
  rarity: 'common|rare|legend',  // 按价格自动分：<120 / 120~299 / ≥300
  variantOf: 'deco-xxx',     // 仅变体有
  svg: '<svg viewBox="0 0 100 100" xmlns=…>…</svg>',
  state: 'pending|shop|rejected',
  createdAt: ISO
}
```

## 4. 接口（`/api/deco`）

| 调用 | 作用 |
|---|---|
| `GET ?action=list` | 返回 `{templates, pending, shop, sets, rejected}`；`sets` 是套装分组（见 §5.5） |
| `POST ?action=generate` | body `{count≤6, style, theme}` → 生成一批 |
| `POST ?action=variant` | body `{id, count≤4}` → 基于某件出变体 |
| `POST ?action=decide` | body `{id, decision:'approve'|'reject'\|'restore'\|'delete'}`；也支持 `{ids:[...], decision:'approve'}` 批量上架（整套用） |

除 `list` 外都要 `x-xj-key`（= Worker 的 `APP_TOKEN`；页面上填在设置「站点口令」）。

## 5. 质量闸（这是重点）

1. **`decoSanitize(svg)`**：必须是 `<svg>`、有合法 `viewBox`、无 `script`/事件属性/外链/文字、图元 1~200、体积 ≤20KB；通过时**自动补 `xmlns`**（`<img>` 或独立渲染都要它）。
2. **`decoSig(svg)`**：图元序列 + 主色集合当指纹。同批重复、或与最近 30 条历史撞指纹 → 直接丢，理由写进 `rejected`。
3. **提示词里的多样性约束**：每件必须在「主形 / 主色 / 占位」三项上与同批其它件明显不同；并把最近 12 个已上架名字塞进去，明确“别做雷同的”。
4. 温度 1.05。
5. **few-shot 随机化**（`decoFewShot`）：每次从「3 件基础模板随机 1 件 + 历史里已上架/待审的真货随机 1~2 件」凑 2~3 个参照。参照只给画法（线条/圆角/上色），明令不许照抄造型。
6. **构图轮换**（`DECO_LAYOUTS` + KV `deco_layouts`）：8 种构图骨架（居中/偏心/满幅/叠层/对角/堆叠/对称/大留白），每次抽一个，最近 2 批用过的排除，最近 6 批存 KV。
7. **三轴强制分配**（`decoAxes`）：生成前就把每件的「主形 / 主色 / 占位」定好写进提示词，顺序即输出顺序，同批内不重复。

## 5.5 套装（setId）

- `generate` 整批共用一个 `setId`（`set-<base36 时间戳>`），每件带 `setName`（风格·主题）、`setIndex`、`setDiscount`（≥3 件 0.85，否则 0.9）；`variant` 继承原件的 setId。
- `list` 的 `sets[]` = `{id, name, style, discount, count, pending, price, setPrice, itemIds}`，`setPrice = round(price × discount)`。
- 老数据没有 setId：按 `batch` 名兜底成组（`legacy:` 前缀），不用改 KV。**一套至少 2 件上架才显示。**
- 工作台「套装」区可一键「整套上架」，走 `decide {ids:[...]}`。

## 5.8 上新 → 房间（index.html）

- 布置面板（🛠）第三个 tab「上新」：拉 `GET /api/deco?action=list` 的 `shop`，卡片直接内联 SVG + 名字 + 稀有度 + `xx 贝 · 买下`；已拥有显示「换上 / 正在用 · 收起来」。
- 拥有记录跟商城共用 `settings.ownedDeco`（`ownDeco()`），别另存一份，否则商城说"已有"、布置说"没买"。
- 装备状态在 localStorage `xj_deco_equip = {slot: id}`（本地偏好，不上云）。
- 房间里有两层容器 `#slot-deco-back`（地毯/书架/墙面/地面/窗台，在小机和桌子之下）和 `#slot-deco-front`（桌面摆件，压在桌子上）。位置表 `DECO_POS` 与工作台 `PV_SLOT` 同一套坐标。
- 放进房间同样要把内层 `<svg>` 换成 `<g>` 再 translate+scale（`DecoShop.place`）。
- 首屏 1.5s 后预热一次货架（`DecoShop.lib().then(paint)`），不然刷新后房间里的摆件要等打开面板才出现。

## 5.9 槽位体系（10 类 / 19 个落点）

槽位权威定义在 `worker.js` 的 `DECO_SLOTS`，**通过 `GET /api/deco?action=list` 的 `slots` 下发**；`public/index.html`、`public/decor-studio.html` 各留一份 `DECO_SLOT_FALLBACK` / `PV_SLOT_FALLBACK` 兜底，三处坐标必须一致（改就三处一起改）。

| slot | 中文 | max | 用在哪 |
|---|---|---|---|
| floor | 地面 | 3 | 地面摆件（右下、左下、右下角） |
| wall | 墙面 | 3 | 挂件：书架上方、钟下方、门上方 |
| desk | 桌面 | 2 | 桌面小物（前层，压在桌子上） |
| rug | 地毯 | 1 | 地毯本身 |
| window | 窗台 | 1 | 窗内摆件 |
| shelf | 书架 | 2 | 架上两层 |
| shelfTop | 书架顶 | 2 | 架顶小摆件 |
| bed | 枕边 | 2 | 床头 / 床尾 |
| door | 门口 | 1 | 门垫上 |
| ceiling | 挂饰 | 2 | 吊顶（吊灯 / 风铃） |

- 装备表 `xj_deco_equip = {slot: [id, ...]}`，值统一按数组读（`DecoShop.equipMap()` 会把早期的单个 id 字符串归一化）。
- 超过 `max` 时挤掉最早上的一件，并 toast 提示。
- `desk` 走 `#slot-deco-front`（压在桌子上），其余走 `#slot-deco-back`。
- 生成端 `DECO_SLOT` 由这张表生成，提示词里要求「同一批不超过两件落在同一 slot」。

## 5.10 图鉴与节日限定

**图鉴**（布置面板第四个 tab）：拉 `shop` 全量，按槽位分区，每件置灰/点亮，顶部「已收集 N/总数（%）」+ 传说/稀有/普通分项。已收集的可以原地「换上」。进度完全由 `settings.ownedDeco` 推出来，不另存计数。

**节日限定**（`worker.js` 的 `DECO_FESTIVALS` + `decoFestival()`）：
- 按北京时间 `MM-DD` 命中，当天所有生成（手动 + `decoDaily`）自动变成限定批次：风格/主题换成节日的、价格 ×1.2、稀有度至少 `rare`、条目带 `festival` 字段、套装名加「XX限定·」。
- 现在是公历节日表：01-01 元旦 / 02-14 情人节 / 05-01 劳动节 / 10-01 国庆 / 12-24 平安夜 / 12-25 圣诞 / 12-31 跨年。农历节日（春节中秋）没做，要对表就得引入农历换算。
- 前端在布置「上新」、图鉴、商城里按 `it.festival` 显示「XX限定」标签。

## 5.11 上新只走「布置」（2026-11-30 定）

- 商城（🛍）里的「小屋新品」货架已撤掉，只留一个「＋ 去『布置』里挑摆件」的跳转；`renderDecoShop()` 留成空函数防止旧调用炸。
- 布置面板「上新」tab 按 **setId 分组**：组头显示「整套 X 贝 · 已有 n/m」+「买整套 X 贝」；买齐后按钮变「整套摆上」。
- `DecoShop.buySet(ids)`：只结算还没拥有的件、按 `setDiscount` 打折、买完 `wearSet()` 一次摆到各自槽位。
- 单件买 = 买完立刻摆上；整套买 = 整套一起摆上（同槽位超过上限的会挤掉最早的）。

## 5.12 房间里拖动摆件

- 生成结构是**两层**：外层 `g.deco-item` 管位置（`translate` + `data-bx/by` 记基准），内层 `g` 管缩放（`scale`）。拖动只改外层 transform，别把缩放写回外层，否则会打架。
- 监听挂在 `#room-svg` 的捕获阶段（pointerdown/move/up + dblclick），`paint()` 后自动 `bindDrag()` 一次。
- 偏移存 localStorage `xj_deco_off = {id: {dx, dy}}`；拖出房间会被拉回来（留 20 的余量）。
- 双击摆件归位；布置「上新」卡片在有用自定义位置时也会多一个「归位」按钮。
- **`#slot-deco-back` 必须画在透明热区之后**（`rmWinHit`/`rmBedHit` 那些），否则热区盖在上面，摆件收不到 pointerdown。

## 5.13 自动质检（2026-11-30）

两层，生成的每一件都要过：

1. **`decoAudit(svg)` 规则体检**（不花钱）：退化图元（宽高/半径 ≤0）、画到画布外、path 里有 NaN、颜色数为 0 / 只有 1 种 / 超过 10 种、图元少于 3 个、覆盖面积 <12%（太空）或 >2.2（叠糊）、图元超过 60 个。每项都有扣分，返回 `{score, issues}`。
2. **`decoCritique(cfg, items)` 模型自评**：一次批量调用，按「形体清楚 / 比例 / 配色 / 画布贴合」四项各 25 分打分，只返回 `[{i, score, why}]`，不改图。

合成：`score = 规则 × 0.4 + 模型 × 0.6`（模型调用失败就只用规则分）。
- `< DECO_MIN_SCORE(55)` → 直接丢，理由写进 `rejected`
- `55 ~ 71` → 保留但标 `low: true`
- 条目上存 `score / ruleScore / modelScore / audit[] / low`

`variant` 走规则体检（不额外调模型）。`list` 的 `pending` 按 `score` 从高到低排。工作台卡片上直接显示「质检 xx」和问题列表。

## 5.14 定时上新（改成每周）

- `decoWeekly()`：**北京时间每周一 9 点**那一小时里第一次 cron 触发时生成一批（3 件），KV `deco:week = 当天日期` 去重，同一周只跑一次。
- 失败（模型报错/额度）会写 KV `deco:fail`，**30 分钟内不再重试**，避免每分钟一次把额度烧光。
- 默认进待审；`DECO_AUTO_SHOP=1` 时才自动上架，且**只上 `score >= 75` 的**。
- 推送文案里带质检分：「今天上新了：矮柜(88)、纸灯(76)（待审核）」。

## 6. 渲染注意（踩过的坑）

- 工作台**不要用 `<img src="data:image/svg+xml,...">`**：模板缺 `xmlns` 会破图、且 SW 会缓存旧页面。现在是**内联 SVG**（`<div class="thumb">` 直接塞 `<svg>`），最稳。
- `sw.js` 里 `.html` 走网络优先，`VERSION` 改过要升（当前 `xj-v3`）。
- 工作台上线后如果看到破图/旧内容：**关标签重开**，不是下拉刷新。

## 7. 已知问题

1. **雷同**：已上 few-shot 随机化 + 构图轮换 + 三轴强制分配（2026-11-30）。若仍雷同，下一步是三轴梯度改成"每批固定 2 个轴、只轮换 1 个"，或给 flash 档换更强模型。
2. **`error code: 1042`**：生成时模型接口返回这个（不是 JSON）。已改成把原文带进错误信息。怀疑是云端 `cfg`（`/api/cfg`）里的 base/model 与网页不一致，或额度/模型名问题。**排查第一步：在网页设置里点一次「保存设置」**，再生成。
3. **模型档位**：当前用网页配置里的模型（flash 档）。复杂家具容易糊，可考虑单独给上新配一个更强的模型（参考「提炼记忆的模型」那种独立配置）。
4. **画风校准**：基础模板仍只有 3 件，但现在会混入历史真货当参照，参照池会随上架量自己变丰富。

## 8. 下一步（按性价比）

1. ~~few-shot 随机化 + 构图轮换~~ 已完成（2026-11-30，见 §5.5）
2. ~~套装 setId + 整套打折~~ 骨架已完成；还差「买整套」真正扣贝（现在只有展示与整套上架）
3. ~~房间内预览~~ 已完成（2026-11-30）：工作台顶部 400×520 房间（墙高 176，与主站 `RM_W/RM_H/RM_GY` 同一套坐标），每张卡有「放进房间」，按 `slot` 落到对应位置，同位置后放的覆盖，chips 可单独移除。槽位表 `PV_SLOT`；内层 `<svg>` 会被换成 `<g>` 再用 translate+scale 缩放（直接塞 `<svg>` 会另开 viewport，比例全乱）。
4. ~~图鉴/收集~~ 已完成（见 §5.10）
5. ~~季节/节日批次~~ 已完成公历节日（见 §5.10），农历节日待定

## 9. 测试

```sh
node --check xiaoji/worker.js
# Worker 逻辑：mock KV + 假模型（见 /tmp/testdeco*.mjs 的写法）
# 页面：jsdom 加载 decor-studio.html，mock fetch 返回 templates/pending
```

## 10. 协作

- 与豆包共享仓库：**改前 `git pull`，开工前 `node /root/workspace/xj-bridge/xj-mail.mjs --peek`，收工发一条**
- 分工：外观/文案 = 豆包；模型/工具/Worker/桥 = 我们这边
- 别整份覆盖 `index.html`（历史上出过一次，退了 365 行）
