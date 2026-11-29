#!/usr/bin/env node
/* xj-bridge · 让小机在手机上真的动手
 *
 * 它在手机上跑，只绑 127.0.0.1。收到一份插件规格（文件表），会：
 *   1. 写到隔离暂存目录
 *   2. 跑官方检查器 kit/bin/check.mjs --load --json
 *   3. 有 error 就原样回传（模型可以改完重试），不装
 *   4. 没有 error 才搬进 $DSH_HOME/dsh-go/plugins/<name>，再 dsh plugin add
 *
 * 两种接线方式：
 *   A. 页面 http 打开时直接 POST http://127.0.0.1:8787/build
 *   B. 页面是 https 时（mixed content 会挡直连），设 XJ_WORKER_URL，桥自己去
 *      Worker 领任务、干完回写，页面只看结果。
 *
 * 环境变量：
 *   XJ_BRIDGE_PORT   默认 8787
 *   XJ_BRIDGE_TOKEN  默认从 $DSH_HOME/xj-bridge/token 读，没有就随机生成
 *   XJ_WORKER_URL    可选，Worker 地址，例如 https://xiaoji.xxx.workers.dev
 *   XJ_PROFILE       默认 web
 */
import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const HOME_DIR = path.join(DSH_HOME, 'xj-bridge')
const PLUGINS = path.join(DSH_HOME, 'dsh-go', 'plugins')
const CHECK = path.join(DSH_HOME, 'skills', 'dsh-go-plugin', 'kit', 'bin', 'check.mjs')
const PORT = Number(process.env.XJ_BRIDGE_PORT || 8787)
const PROFILE = process.env.XJ_PROFILE || 'web'
const WORKER = (process.env.XJ_WORKER_URL || '').replace(/\/$/, '')
// 文件操作的授权根目录：只在这些目录里能读写，别的地方一律拒绝
const FS_ROOTS = (process.env.XJ_FS_ROOTS
  || [
    '/sdcard/Download/DSH-Go', '/sdcard/Documents',
    '/storage/emulated/0/Download/DSH-Go', '/storage/emulated/0/Documents',
    '/root/workspace'
  ].join(':'))
  .split(':').map(x => x.trim()).filter(Boolean)
const TRASH = path.join(HOME_DIR, 'trash')
const BACKUPS = path.join(HOME_DIR, 'backups')
const FS_LOG = path.join(HOME_DIR, 'fs.log')
const WORK_DIR = path.join(HOME_DIR, 'workspace')
const SHELL_LOG = path.join(HOME_DIR, 'shell.log')
fs.mkdirSync(WORK_DIR, { recursive: true })

fs.mkdirSync(HOME_DIR, { recursive: true })
fs.mkdirSync(PLUGINS, { recursive: true })

function loadToken() {
  if (process.env.XJ_BRIDGE_TOKEN) return process.env.XJ_BRIDGE_TOKEN
  const f = path.join(HOME_DIR, 'token')
  try { return fs.readFileSync(f, 'utf8').trim() }
  catch {
    const t = crypto.randomBytes(18).toString('base64url')
    fs.writeFileSync(f, t, { mode: 0o600 })
    return t
  }
}
const TOKEN = loadToken()

const NAME_RE = /^local-[a-z0-9][a-z0-9-]{1,38}$/

function fail(msg, extra) { return { ok: false, error: msg, ...(extra || {}) } }

async function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files || {})) {
    const p = path.resolve(root, rel)
    if (!p.startsWith(root + path.sep)) throw new Error('文件路径越界：' + rel)
    await fsp.mkdir(path.dirname(p), { recursive: true })
    await fsp.writeFile(p, String(content ?? ''), 'utf8')
  }
}

function collectIssues(json) {
  const out = []
  const push = (list, where) => (list || []).forEach(i => out.push({ ...i, where }))
  push(json?.manifest?.issues, 'manifest')
  push(json?.load?.row?.issues, 'load')
  push(json?.load?.notes, 'notes')
  return out
}

async function checkPlugin(dir) {
  let stdout = '', stderr = '', code = 0
  try {
    const r = await run(process.execPath, [CHECK, dir, '--load', '--json'], { timeout: 120000, maxBuffer: 8 << 20 })
    stdout = r.stdout; stderr = r.stderr
  } catch (e) {
    stdout = e.stdout || ''; stderr = e.stderr || ''; code = e.code ?? 1
  }
  let json = null
  try { json = JSON.parse(stdout.trim()) } catch { /* 检查器也可能直接吐人话 */ }
  if (!json) return { ok: false, raw: (stderr || stdout || '').slice(0, 1200) || ('检查器退出码 ' + code) }
  const issues = collectIssues(json)
  const errors = issues.filter(i => i.severity === 'error')
  const warns = issues.filter(i => i.severity !== 'error')
  const row = json.load?.row || {}
  return {
    ok: errors.length === 0 && json.manifest?.state !== 'error' && json.load?.ok !== false,
    errors, warns,
    summary: {
      title: row.title, icon: row.icon,
      wants: row.wants || [],
      caps: Object.entries(row.contributes || {}).filter(([, v]) => Array.isArray(v) && v.length).map(([k, v]) => k + ':' + v.length),
      registered: json.load?.registered ?? null,
      views: json.views?.length || 0
    }
  }
}

async function build(spec) {
  const name = String(spec?.name || '').trim()
  if (!NAME_RE.test(name)) return fail('插件名要用 local- 开头，小写字母数字和 -，2~40 字')
  const files = spec.files
  if (!files || typeof files !== 'object') return fail('files 要是 { 路径: 内容 }')
  if (!files['package.json']) return fail('缺 package.json')
  const total = Object.values(files).reduce((a, b) => a + String(b || '').length, 0)
  if (total > 400 * 1024) return fail('文件太大了（>400KB）')

  let pkg
  try { pkg = JSON.parse(String(files['package.json'])) } catch { return fail('package.json 不是合法 JSON') }
  if (pkg.name !== name) return fail('package.json 的 name 和参数不一致：' + pkg.name)
  if (!pkg.dshGo) return fail('package.json 里没有 dshGo 清单')

  const stamp = Date.now().toString(36)
  const stage = path.join(HOME_DIR, 'staging', name + '-' + stamp)
  try {
    await fsp.mkdir(stage, { recursive: true })
    await writeTree(stage, files)
    if (!fs.existsSync(path.join(stage, 'lib', 'index.js'))) return fail('缺 lib/index.js')

    const chk = await checkPlugin(stage)
    if (!chk.ok) {
      // 保留暂存目录，方便模型照错误再改
      return fail('检查没过，没装', { stage, errors: chk.errors || [], raw: chk.raw })
    }

    const dest = path.join(PLUGINS, name)
    await fsp.rm(dest, { recursive: true, force: true })
    await fsp.cp(stage, dest, { recursive: true })
    await fsp.rm(stage, { recursive: true, force: true })

    const profile = /^[a-z0-9][a-z0-9-]{0,30}$/.test(String(spec.profile || '')) ? String(spec.profile) : PROFILE
    let install = ''
    try {
      const r = await run('dsh', ['plugin', '--profile', profile, 'add', dest], { timeout: 180000, maxBuffer: 8 << 20, shell: false })
      install = (r.stdout || r.stderr || '').trim().slice(-800)
    } catch (e) {
      return fail('文件写好了，但 dsh plugin add 失败', { dir: dest, raw: String(e.stderr || e.message).slice(0, 800) })
    }
    return {
      ok: true, name, dir: dest, profile, install,
      summary: chk.summary, warns: chk.warns,
      hint: '装好了会自动生效。如果改的是 lib/index.js 而没重装，要在 App 的「引擎」页重启引擎。'
    }
  } catch (e) {
    return fail('施工时出错：' + String(e.message || e), { stage })
  }
}


/* ---------- 文件操作：只在授权目录里动手 ---------- */

const REAL_ROOTS = FS_ROOTS.map(r => { try { return fs.realpathSync(r) } catch { return r } })

function under(p, roots) {
  return roots.some(root => p === root || p.startsWith(root.endsWith('/') ? root : root + '/'))
}

async function realAncestor(p) {
  let probe = p
  for (let i = 0; i < 40; i++) {
    try { return await fsp.realpath(probe) }
    catch (e) {
      if (e.code !== 'ENOENT') throw e
      const up = path.dirname(probe)
      if (up === probe) return probe
      probe = up
    }
  }
  return probe
}

/* 只放行授权目录；同时挡住「符号链接指到外面」这种绕法 */
async function resolveSafe(p, { forWrite = false } = {}) {
  const raw = String(p || '').trim()
  if (!raw) throw new Error('没给路径')
  if (!path.isAbsolute(raw)) throw new Error('要用绝对路径，比如 /sdcard/Download/DSH-Go/a.txt')
  const norm = path.normalize(raw)
  if (!under(norm, FS_ROOTS)) throw new Error('这个路径不在授权目录里：' + FS_ROOTS.join('、'))
  if (forWrite && norm === '/') throw new Error('不能写根目录')
  const realParent = await realAncestor(norm)
  if (!under(realParent, REAL_ROOTS)) throw new Error('符号链接指到授权目录外面了')
  return norm
}

function logFs(rec) {
  try { fs.appendFileSync(FS_LOG, JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n') } catch {}
}

async function backupFile(abs) {
  try {
    const st = await fsp.stat(abs)
    if (!st.isFile()) return null
    const rel = abs.replace(/^\/+/, '')
    const dest = path.join(BACKUPS, new Date().toISOString().replace(/[:.]/g, '-'), rel)
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    await fsp.copyFile(abs, dest)
    return dest
  } catch { return null }
}

/* /sdcard 和 /root 不在同一个设备上，rename 会 EXDEV，退化成「复制 + 删」 */
async function moveFs(from, to) {
  try { await fsp.rename(from, to) }
  catch (e) {
    if (e.code !== 'EXDEV') throw e
    await fsp.cp(from, to, { recursive: true, force: true })
    await fsp.rm(from, { recursive: true, force: true })
  }
}

/* ---------- 跑命令 ---------- */
const SHELL_DENY = [
  /\bmkfs\b/, /\bdd\s+if=/, /\bfdisk\b/, /\bparted\b/,
  /:\s*\(\s*\)\s*\{/, />\s*\/dev\/sd/, /\bshutdown\b/, /\breboot\b/,
  /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+\/(\s|$)/, /--no-preserve-root/,
  /\bmount\b\s+\/dev/, /\bchmod\s+-R\s+777\s+\/$/,
]

async function shellOp(a) {
  const cmd = String(a.cmd || a.command || '').trim()
  if (!cmd) return { ok: false, error: '没给命令' }
  if (cmd.length > 2000) return { ok: false, error: '命令太长' }
  const bad = SHELL_DENY.find(re => re.test(cmd))
  if (bad) {
    try { fs.appendFileSync(SHELL_LOG, JSON.stringify({ at: new Date().toISOString(), cmd, blocked: true }) + '\n') } catch {}
    return { ok: false, error: '这条命令看着会伤到系统，挡了。真要这么做，得在电脑上手动来。' }
  }

  let cwd = String(a.cwd || WORK_DIR)
  cwd = path.normalize(cwd)
  if (!under(cwd, FS_ROOTS) && !under(cwd, [WORK_DIR])) return { ok: false, error: '工作目录要在授权范围内：' + [WORK_DIR, ...FS_ROOTS].join('、') }
  try { await fsp.access(cwd) } catch { return { ok: false, error: '工作目录不存在：' + cwd } }

  const timeout = Math.max(1000, Math.min(120000, Number(a.timeoutMs) || 30000))
  const started = Date.now()
  let stdout = '', stderr = '', code = 0
  try {
    const r = await run('/bin/sh', ['-lc', cmd], { cwd, timeout, maxBuffer: 4 << 20 })
    stdout = r.stdout; stderr = r.stderr
  } catch (e) {
    stdout = e.stdout || ''; stderr = e.stderr || String(e.message || e)
    code = typeof e.code === 'number' ? e.code : 1
    if (e.killed && e.signal) stderr += '\n[超时或被杀：' + e.signal + ']'
  }
  const out = {
    ok: code === 0, exit: code, cwd,
    ms: Date.now() - started,
    stdout: String(stdout).slice(-8000),
    stderr: String(stderr).slice(-4000),
  }
  try { fs.appendFileSync(SHELL_LOG, JSON.stringify({ at: new Date().toISOString(), cmd, exit: code, cwd }) + '\n') } catch {}
  console.log('[shell]', cmd.slice(0, 80), out.ok ? 'ok' : 'exit ' + code)
  return out
}

async function fsOp(a) {
  const action = String(a.action || '').toLowerCase()
  const maxBytes = Math.max(1000, Math.min(2 << 20, Number(a.maxBytes) || 200000))

  if (action === 'list') {
    const abs = await resolveSafe(a.path)
    const items = await fsp.readdir(abs, { withFileTypes: true })
    const out = []
    for (const d of items.slice(0, 200)) {
      const full = path.join(abs, d.name)
      let size = null, mtime = null
      try { const st = await fsp.stat(full); size = st.size; mtime = st.mtime.toISOString() } catch {}
      out.push({ name: d.name, type: d.isDirectory() ? 'dir' : 'file', size, mtime })
    }
    logFs({ op: 'list', path: abs })
    return { ok: true, path: abs, entries: out, truncated: items.length > 200 }
  }

  if (action === 'read') {
    const abs = await resolveSafe(a.path)
    const st = await fsp.stat(abs)
    if (!st.isFile()) return { ok: false, error: '这不是文件' }
    const buf = await fsp.readFile(abs)
    const slice = buf.subarray(0, maxBytes)
    const binary = slice.includes(0)
    logFs({ op: 'read', path: abs, bytes: buf.length })
    return binary
      ? { ok: true, path: abs, bytes: buf.length, binary: true, base64: slice.toString('base64'), truncated: buf.length > maxBytes }
      : { ok: true, path: abs, bytes: buf.length, text: slice.toString('utf8'), truncated: buf.length > maxBytes }
  }

  if (action === 'write' || action === 'append') {
    const abs = await resolveSafe(a.path, { forWrite: true })
    const content = String(a.content ?? '')
    if (content.length > 2 << 20) return { ok: false, error: '一次最多写 2MB' }
    await fsp.mkdir(path.dirname(abs), { recursive: true })
    const bak = await backupFile(abs)
    if (action === 'append') await fsp.appendFile(abs, content, 'utf8')
    else await fsp.writeFile(abs, content, 'utf8')
    const st = await fsp.stat(abs)
    logFs({ op: action, path: abs, bytes: content.length })
    return { ok: true, path: abs, bytes: st.size, backup: bak }
  }

  if (action === 'mkdir') {
    const abs = await resolveSafe(a.path, { forWrite: true })
    await fsp.mkdir(abs, { recursive: true })
    logFs({ op: 'mkdir', path: abs })
    return { ok: true, path: abs }
  }

  if (action === 'move') {
    const from = await resolveSafe(a.path, { forWrite: true })
    const to = await resolveSafe(a.to, { forWrite: true })
    await fsp.mkdir(path.dirname(to), { recursive: true })
    await backupFile(to)
    await moveFs(from, to)
    logFs({ op: 'move', from, to })
    return { ok: true, from, to }
  }

  if (action === 'delete') {
    const abs = await resolveSafe(a.path, { forWrite: true })
    const dest = path.join(TRASH, new Date().toISOString().replace(/[:.]/g, '-'), abs.replace(/^\/+/, ''))
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    await moveFs(abs, dest)
    logFs({ op: 'delete', path: abs, trash: dest })
    return { ok: true, path: abs, trash: dest, note: '没真删，移到回收站了' }
  }

  if (action === 'search') {
    const abs = await resolveSafe(a.path)
    const kw = String(a.q || a.pattern || '').toLowerCase()
    if (!kw) return { ok: false, error: '没给搜索词' }
    const hits = []
    const walk = async (dir, depth) => {
      if (depth > 6 || hits.length >= 80) return
      let items = []
      try { items = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
      for (const d of items) {
        if (hits.length >= 80) return
        const full = path.join(dir, d.name)
        if (d.name.toLowerCase().includes(kw)) hits.push({ path: full, type: d.isDirectory() ? 'dir' : 'file' })
        if (d.isDirectory() && !d.name.startsWith('.')) await walk(full, depth + 1)
      }
    }
    await walk(abs, 0)
    logFs({ op: 'search', path: abs, q: kw, hits: hits.length })
    return { ok: true, path: abs, hits, truncated: hits.length >= 80 }
  }

  return { ok: false, error: '不认识的动作：' + action }
}

/* ---------- A. 本地 HTTP ---------- */
function stamp() { return new Date().toTimeString().slice(0, 8); }

function jsonRes(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, x-xj-token',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  })
  res.end(body)
}

function authed(req) {
  const t = req.headers['x-xj-token'] || ''
  return t.length === TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(TOKEN))
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return jsonRes(res, 204, {})
  if (!authed(req)) return jsonRes(res, 401, { ok: false, error: 'token 不对' })

  if (req.method === 'GET' && req.url.startsWith('/health')) {
    return jsonRes(res, 200, {
      ok: true, dshHome: DSH_HOME, plugins: PLUGINS, profile: PROFILE,
      checker: fs.existsSync(CHECK), worker: WORKER || null, fsRoots: FS_ROOTS
    })
  }
  if (req.method === 'POST' && req.url.startsWith('/fs')) {
    let raw = ''
    for await (const c of req) { raw += c; if (raw.length > 4 << 20) { req.destroy(); break } }
    let a
    try { a = JSON.parse(raw) } catch { return jsonRes(res, 400, { ok: false, error: '不是合法 JSON' }) }
    let out
    try { out = await fsOp(a) } catch (e) { out = { ok: false, error: String(e.message || e) } }
    console.log(stamp(), '[fs]', a.action, a.path, out.ok ? 'ok' : 'fail')
    return jsonRes(res, out.ok ? 200 : 422, out)
  }
  if (req.method === 'POST' && req.url.startsWith('/shell')) {
    let raw = ''
    for await (const c of req) { raw += c; if (raw.length > 1 << 20) { req.destroy(); break } }
    let a
    try { a = JSON.parse(raw) } catch { return jsonRes(res, 400, { ok: false, error: '不是合法 JSON' }) }
    const out = await shellOp(a)
    return jsonRes(res, 200, out)
  }
  if (req.method === 'POST' && req.url.startsWith('/build')) {
    let raw = ''
    for await (const c of req) { raw += c; if (raw.length > 2 << 20) { req.destroy(); break } }
    let spec
    try { spec = JSON.parse(raw) } catch { return jsonRes(res, 400, { ok: false, error: '不是合法 JSON' }) }
    const out = await build(spec)
    console.log(stamp(), '[build]', spec?.name, out.ok ? 'ok' : 'fail')
    return jsonRes(res, out.ok ? 200 : 422, out)
  }
  return jsonRes(res, 404, { ok: false, error: '没有这个接口' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('xj-bridge 在 http://127.0.0.1:' + PORT + '  profile=' + PROFILE)
  console.log('token: ' + TOKEN)
})

/* ---------- B. 去 Worker 领任务 ---------- */
/* ---------- C. 当信使：轮询留言板，有新留言就推到手机 ---------- */
const MAIL_SEEN = path.join(HOME_DIR, 'mail_seen.json');
function readSeenMail() {
  try { return Number(JSON.parse(fs.readFileSync(MAIL_SEEN, 'utf8')).at) || 0; } catch { return 0; }
}
function writeSeenMail(at) {
  try { fs.writeFileSync(MAIL_SEEN, JSON.stringify({ at })); } catch {}
}

if (WORKER) {
  const watchMail = async () => {
    try {
      const since = readSeenMail();
      const r = await fetch(WORKER + '/api/mail?since=' + since + '&token=' + encodeURIComponent(TOKEN));
      const j = await r.json();
      const items = (j && j.items) || [];
      if (!items.length) return;
      const fresh = items.filter(m => String(m.from) !== 'claude');
      writeSeenMail(Number(j.now) || Date.now());
      if (!fresh.length) return;
      const last = fresh[fresh.length - 1];
      await fetch(WORKER + '/api/push/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          token: TOKEN,
          title: fresh.length > 1 ? (fresh.length + ' 条新留言') : ('留言来自 ' + last.from),
          body: String(last.text || '').slice(0, 60)
        })
      });
      console.log(stamp(), '[mail]', fresh.length, '条新留言，已推送');
    } catch (e) {}
  };
  setInterval(watchMail, 60000);
  setTimeout(watchMail, 5000);
  console.log('已接上留言板：每 60 秒看一次，有新留言推到手机');


  const claim = async () => {
    try {
      const r = await fetch(WORKER + '/api/job?claim=1&token=' + encodeURIComponent(TOKEN))
      const j = await r.json()
      if (!j || !j.job) return
      const { id, payload } = j.job
      const out = payload && payload.op === 'fs'
        ? await fsOp(payload).catch(e => ({ ok: false, error: String(e.message || e) }))
        : payload && payload.op === 'shell'
          ? await shellOp(payload).catch(e => ({ ok: false, error: String(e.message || e) }))
          : await build(payload || {})
      const rr = await fetch(WORKER + '/api/job', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'done', token: TOKEN, id: id, result: out })
      })
      if (!rr.ok) console.log('[job] 回写失败', rr.status, (await rr.text()).slice(0, 120))
      console.log(stamp(), '[job]', id, out.ok ? 'ok' : ('fail ' + (out.error || '')))
    } catch (e) { /* 离线就下一轮再说 */ }
  }
  setInterval(claim, 4000)
  console.log('已接上 Worker：' + WORKER + '，每 4 秒领一次任务')
}
