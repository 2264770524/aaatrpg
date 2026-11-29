# xj-bridge · 让小机在手机上真的动手

网页里的小机没有文件系统权限，也没法执行 `dsh plugin add`。这个桥补上这一环：它跑在手机上，收到一份插件规格，就写盘 → 跑官方检查器 → 通过才安装。小机只需要「写代码 + 下单」，剩下的它自己完成。

## 为什么不是页面直接调

站点是 https，页面去 `fetch('http://127.0.0.1:8787')` 会被浏览器按 mixed content 拦掉。所以默认走队列：

```
小机（网页） --POST /api/job--> Worker(KV) <--每 4 秒领-- 桥(手机) --写盘/检查/安装--> App
                                     ^                              |
                                     +-------- 回写结果 ------------+
```

页面只是「看结果」。如果站点用 http 打开（本地调试），桥也支持直连：`POST http://127.0.0.1:8787/build`。

## 装桥（一次性）

```sh
# 1) 把整个目录放到手机上（任意位置，下面用 ~/xj-bridge 举例）
mkdir -p ~/xj-bridge && cp -r xj-bridge/* ~/xj-bridge/

# 2) 生成 token，两个地方用同一个
export XJ_BRIDGE_TOKEN="$(head -c 24 /dev/urandom | base64 | tr -d '/+=' )"
echo "$XJ_BRIDGE_TOKEN"          # 记下来

# 3) 让 Worker 也认识它
cd xj_agent_v2 && npx wrangler secret put BRIDGE_TOKEN   # 粘贴上面那串

# 4) 启动（接队列模式）
export XJ_WORKER_URL="https://你的worker域名"
nohup node ~/xj-bridge/xj-bridge.mjs >> ~/.dsh/xj-bridge/bridge.log 2>&1 &
```

不设 `XJ_WORKER_URL` 就只开本地 HTTP 模式（适合 http 页面或 curl 调试）。

自检：

```sh
TB=$(cat ~/.dsh/xj-bridge/token)
node -e "fetch('http://127.0.0.1:8787/health',{headers:{'x-xj-token':'$TB'}}).then(r=>r.json()).then(console.log)"
```

## 小机怎么用

打开设置 →「工具与权限」→ 把 **做插件**（`build_plugin`，高风险那档）打开，然后直接说：

> 给我做个插件：输入框上面多一个按钮，点了把剪贴板里的文字存成待办，再加个状态条显示还剩几条。

它会写 `package.json` + `lib/index.js`，调 `build_plugin` 下单；桥上跑检查器，没过就把错误回给它改，过了就装。你只会看到「装好了」，App 里按钮直接出现。

## 改手机文件

同一个桥还带了一套受限的文件接口，小机用 `phone_files` 调它：

| 动作 | 干什么 |
|---|---|
| `list` | 列目录 |
| `read` | 读文本（超过 200KB 截断；二进制给 base64） |
| `write` / `append` | 写/追加，覆盖前自动备份到 `~/.dsh/xj-bridge/backups/` |
| `mkdir` / `move` | 建目录、移动 |
| `delete` | **移到回收站**（`~/.dsh/xj-bridge/trash/`），不是真删 |
| `search` | 按文件名递归找，最多 6 层、80 条 |

能碰哪里由 `XJ_FS_ROOTS` 决定，默认：

```
/sdcard/Download/DSH-Go : /sdcard/Documents : /root/workspace
```

要放开到整个下载目录（谨慎）：

```sh
export XJ_FS_ROOTS="/sdcard/Download:/sdcard/Documents:/root/workspace"
```

不管怎么配，`/sdcard/Android/data`、`/data` 这类地方扫描不到也别试——那是安卓的沙箱边界，不是桥的限制。

回收站里的东西想捞回来：

```sh
mv ~/.dsh/xj-bridge/trash/<时间戳>/sdcard/Download/DSH-Go/xxx /sdcard/Download/DSH-Go/
```

所有文件操作都会记一行到 `~/.dsh/xj-bridge/fs.log`，出事了能查是谁什么时候动的。

## 跑命令（最狠也最有用）

`run_shell` 让它在 proot Ubuntu 里执行一条 shell：装包、跑脚本、看日志、压缩解压、批量改名。

- 工作目录默认 `~/.dsh/xj-bridge/workspace`，只能落在授权目录内
- 超时默认 30 秒、最长 120 秒；输出截到 8KB
- 几条明显会毁系统的命令（`mkfs`、`dd if=`、`rm -rf /`、`--no-preserve-root`、改分区）直接挡掉
- 每条命令记进 `~/.dsh/xj-bridge/shell.log`

**说清楚风险**：shell 等于 proot 里的 root。它能读到 `/root/.dsh` 下的东西（包括 DSH 的配置和 key），也能装任何包。挡的那几条只是防手滑，不是沙箱。所以这个工具默认关、每次弹确认，确认框里会把命令原文念给你看。真不放心就别开。


## 看门狗（自动拉起）

`watchdog.sh` 每 30 秒检查一次桥；不在就带着 `XJ_WORKER_URL` 重新拉起来。

```sh
setsid nohup ~/.dsh/xj-bridge/watchdog.sh >/dev/null 2>&1 < /dev/null &
```

- 状态：`cat ~/.dsh/xj-bridge/watchdog.pid` 看 pid，`kill -0` 判断活着没
- 日志：`~/.dsh/xj-bridge/watchdog.log`（什么时候拉起的、为什么拉起）
- `~/.bashrc` 里有一段钩子：打开终端时如果看门狗不在，就自动起

注意：proot 不是系统服务，手机重启后要先打开一次 DSH 的终端（触发 bashrc），桥才会回来。

## 安全边界

- 只绑 `127.0.0.1`，token 不匹配一律 401；Worker 那边下单也要同一个 token，没它谁也投不进来
- 插件只能写 `local-` 开头的插件目录；文件操作只能碰 `XJ_FS_ROOTS` 里的路径
- 路径会先归一化再用真实路径复查，符号链接指到外面的直接拒
- 删文件进回收站、改文件先备份
- 检查器有 error 就不装；暂存目录保留在 `~/.dsh/xj-bridge/staging/` 方便排查
- `build_plugin` 是 tier 3（默认关），每次调用前页面弹确认，列出要写的文件

## 已知限制

- 检查器只管清单合法性和「能不能加载」，**管不了行为对不对**。模型写的逻辑仍可能有 bug，所以每次确认、装完自己点一下试试
- 文件工具是 tier 3（默认关），开了以后每次动作都会弹确认，念出路径和内容前 160 字
- 只改 `lib/index.js` 不重装时，要在 App 的「引擎」页重启引擎才生效
- 首次 `dsh plugin add` 会走一次 pnpm，可能慢几十秒
- 手机上 node 是 proot 里的那个；锁屏后进程可能被回收，建议用 `nohup` 并偶尔看一眼 `bridge.log`
