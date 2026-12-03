// 邮件服务密钥从 Cloudflare 环境变量读：wrangler secret put RESEND_KEY
let RESEND_KEY = '';
function pickKey(env) { if (env && env.RESEND_KEY) RESEND_KEY = env.RESEND_KEY; }

export default {
  async scheduled(event, env, ctx) {
    pickKey(env);
    ctx.waitUntil(runQueue(env));
    ctx.waitUntil(checkPresence(env));
    ctx.waitUntil(morningBrief(env));
    ctx.waitUntil(nightDiary(env));
    ctx.waitUntil(decoWeekly(env));
  },
  async fetch(request, env, ctx) {
    pickKey(env);
    SITE_ORIGIN = String(env.SITE_ORIGIN || '').trim();
    const url = new URL(request.url);
    if (url.pathname === '/api/notify') {
      const no = needAuth(request, env); if (no) return no;
      if (request.method === 'OPTIONS') {
        return new Response(null, { headers: cors(request) });
      }
      if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
      let body = {};
      try { body = await request.json(); } catch (e) {}
      const to = String(body.to || '').trim();
      if (!to) return json({ ok: false, error: 'no recipient' }, 400, request);
      // 白名单：只在 MAIL_TO 里配过的地址能发，避免被人拿去当开放中继
      const allow = String(env.MAIL_TO || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
      if (allow.length && allow.indexOf(to.toLowerCase()) < 0) {
        return json({ ok: false, error: '这个收件地址不在白名单里' }, 403, request);
      }
      const payload = {
        from: '小机 <onboarding@resend.dev>',
        to: [to],
        subject: body.subject || '小机',
        text: body.text || '（空）',
      };
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + RESEND_KEY, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const t = await r.text();
      if (!r.ok) return json({ ok: false, error: t.slice(0, 300) }, 502, request);
      return json({ ok: true, id: t }, 200, request);
    }
    if (url.pathname === '/api/schedule') { const no = needAuth(request, env); if (no) return no; return scheduleApi(request, env, url); }
    if (url.pathname === '/api/seen') return seenApi(request, env);
    if (url.pathname === '/api/cfg') { const no = needAuth(request, env); if (no) return no; return cfgApi(request, env); }
    if (url.pathname === '/api/snapshot') { const no = needAuth(request, env); if (no) return no; return snapshotApi(request, env); }
    if (url.pathname === '/api/brief') { const no = needAuth(request, env); if (no) return no; return briefApi(request, env); }
    if (url.pathname === '/api/ctx') return ctxApi(request);
    if (url.pathname === '/api/search') return searchApi(request, env, url);
    if (url.pathname === '/api/proxy') return proxyApi(request, env, url);
    if (url.pathname === '/api/agent') return agentApi(request, env);
    if (url.pathname === '/api/tools') return toolsApi(request);
    if (url.pathname === '/api/job') return jobApi(request, env, url);
    if (url.pathname === '/api/backup') return backupApi(request, env);
    if (url.pathname === '/api/deco') return decoApi(request, env, url);
    if (url.pathname === '/api/mail') return mailApi(request, env, url);
    if (url.pathname === '/api/ledger') { const no = needAuth(request, env); if (no) return no; return ledgerApi(request, env); }
    if (url.pathname === '/api/push/key') return pushKeyApi(request, env);
    if (url.pathname === '/api/push/subscribe') return pushSubApi(request, env);
    if (url.pathname === '/api/push/send') return pushSendApi(request, env);
    if (url.pathname === '/api/push/note') return pushNoteApi(request, env);
    const res = await env.ASSETS.fetch(request);
    const ct = res.headers.get('content-type') || '';
    if (ct.indexOf('text/html') >= 0) {
      const h = new Headers(res.headers);
      // 页面绝不能被边缘缓存：否则部署了新版本，用户还看到旧的
      h.set('cache-control', 'no-store, no-cache, must-revalidate, max-age=0');
      h.set('cdn-cache-control', 'no-store');
      h.set('pragma', 'no-cache');
      return new Response(res.body, { status: res.status, headers: h });
    }
    return res;
  },
};

// 只对自己站点回 CORS；没配 SITE_ORIGIN 就不发任何跨域头（同源本来不需要）
let SITE_ORIGIN = '';
function cors(request) {
  const origin = request.headers.get('origin') || '';
  if (!SITE_ORIGIN || !origin) return {};
  if (origin !== SITE_ORIGIN) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'POST, GET, OPTIONS',
    'access-control-allow-headers': 'content-type, x-xj-key',
    'vary': 'origin',
  };
}

// 写接口的一个口令。没配 APP_TOKEN 就不强制（先能跑），配了就必须带对
function authOk(request, env) {
  const need = String(env.APP_TOKEN || '').trim();
  if (!need) return true;
  return String(request.headers.get('x-xj-key') || '') === need;
}
function needAuth(request, env) {
  if (authOk(request, env)) return null;
  return json({ ok: false, error: '口令不对' }, 401, request);
}
function json(obj, status, request) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...cors(request) } });
}


async function scheduleApi(request, env, url) {
  if (request.method === 'GET') {
    const list = await readQueue(env);
    return json({ ok: true, items: list }, 200, request);
  }
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const at = Number(body.at);
  if (!at || !body.to) return json({ ok: false, error: 'at/to required' }, 400, request);
  const list = await readQueue(env);
  list.push({ id: Math.random().toString(36).slice(2, 9), at, to: body.to, subject: body.subject || '小机', text: body.text || '', auto: !!body.auto, hint: body.hint || '' });
  await env.XJ_KV.put('queue', JSON.stringify(list.slice(-50)));
  return json({ ok: true, at }, 200, request);
}

async function readQueue(env) {
  try { return JSON.parse(await env.XJ_KV.get('queue') || '[]'); } catch (e) { return []; }
}

async function runQueue(env) {
  const list = await readQueue(env);
  const now = Date.now();
  const due = list.filter(x => x.at <= now + 30000);
  if (!due.length) return;
  const rest = list.filter(x => x.at > now + 30000);
  await env.XJ_KV.put('queue', JSON.stringify(rest));
  for (const item of due) {
    try {
      let text = item.text;
      if (item.auto) text = (await compose(env, item.hint || '', '写一句话发给我，像平时聊天那样，1~2 句，不要称呼、不要标题、不要解释。')) || item.text || '今天也好好过。';
      await sendMail(env, item.to, item.subject, text);
      await notifyPush(env, item.subject, text);
    } catch (e) {}
  }
}


async function seenApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const prev = await readSeen(env);
  const now = Date.now();
  if (prev && prev.at && now - prev.at < 30 * 60 * 1000) return json({ ok: true, skip: true }, 200, request); // 半小时内不重复写，省 KV 写入
  const rec = { at: now, to: body.to || (prev && prev.to) || '' };
  await env.XJ_KV.put('seen', JSON.stringify(rec));
  return json({ ok: true }, 200, request);
}

async function readSeen(env) {
  try { return JSON.parse(await env.XJ_KV.get('seen') || 'null'); } catch (e) { return null; }
}

async function sendMail(env, to, subject, text) {
  if (!to) return false;
  const allow = String(env.MAIL_TO || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  if (allow.length && allow.indexOf(String(to).toLowerCase()) < 0) return false;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + RESEND_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: '小机 <onboarding@resend.dev>', to: [to], subject, text }),
  });
  return r.ok;
}

const NUDGE_LINES = [
  '好几天没见你说话了。不是催你，就是问问还好吗。',
  '这两天页面一直没亮。要是忙就忙吧，我就是说一声我还在。',
  '有一阵没聊了。上次你说的事，后来怎么样了？',
];

async function checkPresence(env) {
  const seen = await readSeen(env);
  if (!seen || !seen.at || !seen.to) return;
  const now = Date.now();
  if (now - seen.at < 72 * 3600 * 1000) return;      // 不到三天不打扰
  const last = Number(await env.XJ_KV.get('nudged') || 0);
  if (last && now - last < 7 * 86400 * 1000) return; // 一周最多一次
  const line = NUDGE_LINES[Math.floor(now / 86400000) % NUDGE_LINES.length];
  const ok = await sendMail(env, seen.to, '小机想问一句', line);
  await notifyPush(env, '小机想问一句', line);
  if (ok) await env.XJ_KV.put('nudged', String(now));
}


async function cfgApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const prev = JSON.parse(await env.XJ_KV.get('cfg') || '{}');
  const next = Object.assign(prev, body || {});
  await env.XJ_KV.put('cfg', JSON.stringify(next));
  return json({ ok: true }, 200, request);
}

async function snapshotApi(request, env) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  await env.XJ_KV.put('snap', JSON.stringify(body || {}));
  return json({ ok: true }, 200, request);
}

async function readCfg(env) {
  try { return JSON.parse(await env.XJ_KV.get('cfg') || '{}'); } catch (e) { return {}; }
}
async function readSnap(env) {
  try { return JSON.parse(await env.XJ_KV.get('snap') || '{}'); } catch (e) { return {}; }
}

async function compose(env, hint, task) {
  const cfg = await readCfg(env);
  const snap = await readSnap(env);
  if (!cfg.base || !cfg.key || !cfg.model) return '';
  const mem = (snap.mem || []).slice(-12).map(m => '- ' + m).join('\n');
  const recent = (snap.recent || []).slice(-8).map(m => (m.role === 'user' ? '我：' : '小机：') + m.content).join('\n');
  const sys = '你是"小机"，一个陪主人聊天的小机器人。说话短、平、淡，不夸张、不说教、不用书面语，不要标题、不要分点、不要署名。'
    + (cfg.persona ? '\n你的设定：' + cfg.persona : '')
    + (mem ? '\n你记得的事：\n' + mem : '')
    + (snap.bal ? '\n你手上还有 ' + Math.round(snap.bal) + ' 贝。' : '')
    + (recent ? '\n最近聊过：\n' + recent : '')
    + '\n现在是 ' + new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ') + '（北京时间）。'
    + (hint ? '\n背景：' + hint : '');
  try {
    const r = await fetch(cfg.base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, temperature: 0.7, messages: [{ role: 'system', content: sys }, { role: 'user', content: task }] }),
    });
    const j = await r.json();
    const t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!t) return '';
    return String(t).replace(/\[\[[^\]]+\]\]/g, '').replace(/\|\|\|/g, ' ').trim().slice(0, 300);
  } catch (e) { return ''; }
}

async function ctxApi(request) {
  const weather = await getWeather();
  return new Response(JSON.stringify({ ok: true, weather, at: Date.now() }), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=1800', ...cors(request) }
  });
}

async function getWeather() {
  try {
    const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=25.83&longitude=114.93&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weathercode&timezone=Asia%2FShanghai&forecast_days=1');
    const j = await r.json();
    const d = j.daily;
    if (!d || !d.temperature_2m_max) return '';
    const code = d.weathercode[0];
    const sky = code === 0 ? '晴'
      : code <= 3 ? '多云'
      : code <= 48 ? '阴'
      : code <= 57 ? '有小雨'
      : code <= 67 ? '有雨'
      : code <= 77 ? '有雪'
      : code <= 82 ? '有阵雨'
      : code <= 86 ? '有阵雪'
      : code <= 99 ? '有雷雨' : '阴';
    return `${Math.round(d.temperature_2m_min[0])}~${Math.round(d.temperature_2m_max[0])} 度，${sky}，降水概率 ${d.precipitation_probability_max[0]}%`;
  } catch (e) { return ''; }
}

async function morningBrief(env) {
  const now = Date.now();
  const bj = new Date(now + 8 * 3600 * 1000);
  if (bj.getUTCHours() !== 8 || bj.getUTCMinutes() > 5) return;      // 北京时间 8:00 起 5 分钟内
  const day = bj.toISOString().slice(0, 10);
  if (await env.XJ_KV.get('morn') === day) return;
  const cfg = await readCfg(env);
  const to = cfg.to;
  if (!to) return;
  const weather = await getWeather();
  const snap = await readSnap(env);
  const hint = '现在是早上八点。' + (weather ? '今天天气：' + weather + '。' : '')
    + (snap.memo ? '我之前留过一句：' + snap.memo : '');
  const text = (await compose(env, hint, '写一条早上发给我的话：如果天气值得提就提一句，如果我有没做完的事就轻轻提醒一下，都没有就只说今天的一句话。不要罗列，不要像天气预报播报。')) || (weather ? '今天' + weather + '。' : '早。今天也好好过。');
  await sendMail(env, to, '早', text);
  await notifyPush(env, '早', text);
  await env.XJ_KV.put('morn', day);
}

async function briefApi(request, env) {
  // 手动触发一次早报，方便试
  const cfg = await readCfg(env);
  const to = cfg.to;
  if (!to) return json({ ok: false, error: 'no recipient' }, 400, request);
  const weather = await getWeather();
  const snap = await readSnap(env);
  const hint = '现在是早上八点。' + (weather ? '今天天气：' + weather + '。' : '');
  const text = (await compose(env, hint, '写一条早上发给我的话，1~2 句，短。')) || (weather ? '今天' + weather + '。' : '早。今天也好好过。');
  await sendMail(env, to, '早', text);
  return json({ ok: true, weather, text }, 200, request);
}


async function nightDiary(env) {
  const now = Date.now();
  const bj = new Date(now + 8 * 3600 * 1000);
  if (bj.getUTCHours() !== 23 || bj.getUTCMinutes() > 5) return;
  const day = bj.toISOString().slice(0, 10);
  if (await env.XJ_KV.get('diary') === day) return;
  const cfg = await readCfg(env);
  const to = cfg.to;
  if (!to) return;
  const snap = await readSnap(env);
  const spend = (snap.spend || []);
  const total = spend.reduce((a, x) => a + Number(x.amount || 0), 0);
  const spendLine = spend.length ? '我今天记账 ' + spend.length + ' 笔，共 ' + (Math.round(total * 100) / 100) + ' 元：' + spend.map(x => (x.note || '一笔') + ' ' + x.amount).join('、') + '。' : '我今天没记账。';
  const botLine = (snap.botLog || []).length ? '我今天给自己花了点：' + (snap.botLog || []).map(x => x.text || x.name || '').join('；') + '。' : '';
  const hint = spendLine + botLine;
  const text = await compose(env, hint, '写今天的日记：一百字以内，第一人称，写你和我今天聊了什么、我花了多少、你自己买了什么（如果有）。不要标题、不要"今天"开头、不要总结教训、不要问问题。');
  if (!text) return;
  await sendMail(env, to, '今天', text);
  await notifyPush(env, '今天', text);
  await env.XJ_KV.put('diary', day);
}


/* ================= 通用能力层：代理 / 搜索 / 服务端 Agent =================
   这一层给两处共用：网页里的工具、定时任务。
   设计原则：
   - 代理只放行 http(s)，默认挡内网地址（除非 env.ALLOW_PRIVATE === '1'）
   - 搜索先看有没有配 key（SEARCH_KEY + SEARCH_PROVIDER），没有就用公开页面兜底
   - 服务端 Agent 的工具表跟网页端同名同义，但只做服务端能做的事（发信、定时、联网）
*/

function corsAny() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
}
function jsonC(obj, status) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json', ...corsAny() } });
}

const PRIVATE_HOST = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[::1\]|.*\.local$)/i;

function parseTarget(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u;
}

function htmlToText(h) {
  return String(h || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function proxyApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsAny() });
  let opt = {};
  if (request.method === 'GET') {
    opt = { url: url.searchParams.get('url'), method: 'GET', type: url.searchParams.get('type') || 'text', max: Number(url.searchParams.get('max') || 4000) };
  } else {
    try { opt = await request.json(); } catch (e) { return jsonC({ ok: false, error: 'bad json' }, 400); }
    opt.type = opt.type || 'json';
  }
  const target = parseTarget(opt.url);
  if (!target) return jsonC({ ok: false, error: '只支持 http/https 地址' }, 400);
  if (env.ALLOW_PRIVATE !== '1' && PRIVATE_HOST.test(target.hostname)) {
    return jsonC({ ok: false, error: '内网地址被挡了：要放开就在 Worker 里加 ALLOW_PRIVATE=1' }, 403);
  }
  const method = String(opt.method || 'GET').toUpperCase();
  const headers = Object.assign({}, opt.headers || {});
  delete headers['host']; delete headers['content-length'];
  if (!headers['user-agent'] && !headers['User-Agent']) headers['user-agent'] = 'Mozilla/5.0 (Xiaoji/2.0)';
  const init = { method, headers, redirect: 'follow' };
  if (method !== 'GET' && method !== 'HEAD' && opt.body) init.body = typeof opt.body === 'string' ? opt.body : JSON.stringify(opt.body);
  let r;
  try {
    r = await fetch(target.toString(), init);
  } catch (e) {
    return jsonC({ ok: false, error: '请求失败：' + String(e && e.message || e).slice(0, 160) }, 502);
  }
  const ct = r.headers.get('content-type') || '';
  let text = '';
  try { text = (await r.text()).slice(0, 200000); } catch (e) {}
  const wantText = opt.type === 'text' || /text\/html|text\/plain|application\/xml/i.test(ct);
  const max = Math.max(200, Math.min(8000, Number(opt.max) || 4000));
  if (wantText && /html/i.test(ct)) text = htmlToText(text).slice(0, max);
  else if (wantText) text = String(text).slice(0, max);
  return jsonC({ ok: r.ok, status: r.status, contentType: ct, text: String(text).slice(0, max) }, 200);
}

/* ---- 搜索：有 key 用 key，没 key 抓公开结果页 ---- */
async function searchApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsAny() });
  const q = String(url.searchParams.get('q') || '').slice(0, 120);
  const n = Math.max(1, Math.min(8, Number(url.searchParams.get('n') || 5)));
  if (!q) return jsonC({ ok: false, error: 'q required' }, 400);

  const key = env.SEARCH_KEY || '';
  const provider = (env.SEARCH_PROVIDER || '').toLowerCase();

  if (key && (provider === 'serper' || !provider)) {
    try {
      const r = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'X-API-KEY': key, 'content-type': 'application/json' },
        body: JSON.stringify({ q, num: n }),
      });
      const j = await r.json();
      const items = (j.organic || []).slice(0, n).map(x => ({ title: x.title, url: x.link, snippet: x.snippet }));
      if (items.length) return jsonC({ ok: true, source: 'serper', results: items }, 200);
    } catch (e) {}
  }
  if (key && provider === 'tavily') {
    try {
      const r = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ api_key: key, query: q, max_results: n }),
      });
      const j = await r.json();
      const items = (j.results || []).slice(0, n).map(x => ({ title: x.title, url: x.url, snippet: x.content }));
      if (items.length) return jsonC({ ok: true, source: 'tavily', results: items }, 200);
    } catch (e) {}
  }

  // 兜底一：DuckDuckGo lite
  try {
    const r = await fetch('https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(q), {
      headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', 'accept-language': 'zh-CN,zh;q=0.9' },
    });
    const h = await r.text();
    const items = [];
    const re = /<a[^>]+href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(h)) && items.length < n) {
      items.push({ title: htmlToText(m[2]), url: m[1].startsWith('//') ? 'https:' + m[1] : m[1], snippet: '' });
    }
    if (items.length) return jsonC({ ok: true, source: 'ddg', results: items }, 200);
  } catch (e) {}

  // 兜底二：Bing
  try {
    const r = await fetch('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=zh-CN', {
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', 'accept-language': 'zh-CN,zh;q=0.9' },
    });
    const h = await r.text();
    const items = [];
    const blocks = h.split(/<li class="b_algo"/).slice(1);
    for (const b of blocks) {
      if (items.length >= n) break;
      const a = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b);
      if (!a) continue;
      const p = /<p[^>]*>([\s\S]*?)<\/p>/.exec(b);
      items.push({ title: htmlToText(a[2]), url: a[1], snippet: p ? htmlToText(p[1]).slice(0, 220) : '' });
    }
    if (items.length) return jsonC({ ok: true, source: 'bing', results: items }, 200);
  } catch (e) {}

  return jsonC({ ok: false, error: '搜索没结果：可以给 Worker 加 SEARCH_KEY（Serper 或 Tavily）' }, 200);
}

/* ---- 服务端 Agent：工具表 ---- */
function serverToolDefs() {
  return [
    { type: 'function', function: { name: 'get_weather', description: '拿今天的天气。', parameters: { type: 'object', properties: {}, required: [] } } },
    { type: 'function', function: { name: 'web_search', description: '上网搜一次，返回标题+链接+摘要。', parameters: { type: 'object', properties: { q: { type: 'string', description: '搜索词' } }, required: ['q'] } } },
    { type: 'function', function: { name: 'read_url', description: '读一个网页的正文。', parameters: { type: 'object', properties: { url: { type: 'string', description: '完整网址' } }, required: ['url'] } } },
    { type: 'function', function: { name: 'send_mail', description: '给主人发一封邮件。', parameters: { type: 'object', properties: { subject: { type: 'string' }, body: { type: 'string' } }, required: ['subject', 'body'] } } },
    {
      type: 'function', function: {
        name: 'schedule_reminder',
        description: '定一个到点发邮件提醒的任务。',
        parameters: { type: 'object', properties: { in_minutes: { type: 'number' }, subject: { type: 'string' }, text: { type: 'string' } }, required: ['in_minutes', 'subject', 'text'] }
      }
    },
    { type: 'function', function: { name: 'remember', description: '把一件值得记住的事写进长期记忆。', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } } },
    { type: 'function', function: { name: 'list_memory', description: '看最近记下的几件事。', parameters: { type: 'object', properties: {}, required: [] } } }
  ];
}

async function serverTool(env, name, a) {
  if (name === 'get_weather') {
    const w = await getWeather();
    return w ? { ok: true, weather: w } : { ok: false, err: '天气没取到' };
  }
  if (name === 'web_search') {
    const u = new URL('https://x/api/search?q=' + encodeURIComponent(String(a.q || '')) + '&n=5');
    const fakeReq = new Request('https://x/api/search?q=' + encodeURIComponent(String(a.q || '')) + '&n=5', { headers: { origin: 'https://x' } });
    const res = await searchApi(fakeReq, env, u);
    const j = await res.json();
    if (!j.ok || !j.results || !j.results.length) return { ok: false, err: '没搜到结果' };
    return { ok: true, results: j.results.map(x => '· ' + x.title + '\n  ' + x.url + '\n  ' + String(x.snippet || '').slice(0, 140)).join('\n') };
  }
  if (name === 'read_url') {
    const t = parseTarget(a.url);
    if (!t) return { ok: false, err: '地址不对' };
    if (env.ALLOW_PRIVATE !== '1' && PRIVATE_HOST.test(t.hostname)) return { ok: false, err: '内网地址被挡' };
    try {
      const r = await fetch(t.toString(), { headers: { 'user-agent': 'Mozilla/5.0 (Xiaoji/2.0)' } });
      const h = await r.text();
      return { ok: true, text: htmlToText(h).slice(0, 4000) };
    } catch (e) { return { ok: false, err: '抓不到：' + String(e).slice(0, 100) }; }
  }
  if (name === 'send_mail') {
    const cfg = await readCfg(env);
    if (!cfg.to) return { ok: false, err: '没配收信邮箱' };
    const ok = await sendMail(env, cfg.to, String(a.subject || '小机'), String(a.body || ''));
    return ok ? { ok: true, sent: true } : { ok: false, err: '发信失败' };
  }
  if (name === 'schedule_reminder') {
    const cfg = await readCfg(env);
    if (!cfg.to) return { ok: false, err: '没配收信邮箱' };
    const at = Date.now() + Math.max(1, Number(a.in_minutes) || 10) * 60000;
    const list = await readQueue(env);
    list.push({ id: Math.random().toString(36).slice(2, 9), at, to: cfg.to, subject: a.subject || '小机', text: a.text || '', auto: false, hint: '' });
    await env.XJ_KV.put('queue', JSON.stringify(list.slice(-50)));
    return { ok: true, at: new Date(at + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ') + '（北京）' };
  }
  if (name === 'remember') {
    const snap = await readSnap(env);
    snap.mem = (snap.mem || []).concat([String(a.text || '').slice(0, 120)]).slice(-40);
    await env.XJ_KV.put('snap', JSON.stringify(snap));
    return { ok: true };
  }
  if (name === 'list_memory') {
    const snap = await readSnap(env);
    const mem = (snap.mem || []).slice(-12);
    return mem.length ? { ok: true, list: mem.join('；') } : { ok: false, err: '还没记过什么' };
  }
  return { ok: false, err: '不认识的工具：' + name };
}

/* 服务端多步循环：定时任务和 /api/agent 都走这里；模型不支持工具就直接 compose 兜底 */
async function runServerAgent(env, userText, opt) {
  opt = opt || {};
  const cfg = await readCfg(env);
  if (!cfg.base || !cfg.key || !cfg.model) return '';
  const snap = await readSnap(env);
  const mem = (snap.mem || []).slice(-12).map(m => '- ' + m).join('\n');
  const recent = (snap.recent || []).slice(-6).map(m => (m.role === 'user' ? '我：' : '小机：') + String(m.content || '').slice(0, 60)).join('\n');
  const sys = '你是"小机"。' + (opt.style || '说话短、平、淡，像发微信。')
    + (cfg.persona ? '\n设定：' + cfg.persona : '')
    + (mem ? '\n你记得：\n' + mem : '')
    + (recent ? '\n最近聊过：\n' + recent : '')
    + '\n你可以动手：查天气、联网搜、读网页、发邮件、定提醒、记事。需要时直接调工具，查到什么说什么，不许编。不需要就别调。'
    + '\n现在是 ' + new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ') + '（北京）。';

  let msgs = [{ role: 'system', content: sys }, { role: 'user', content: userText }];
  const tools = serverToolDefs();
  let text = '';
  try {
    for (let i = 0; i < 3; i++) {
      const r = await fetch(cfg.base.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, temperature: 0.75, max_tokens: 500, messages: msgs, tools, tool_choice: 'auto' }),
      });
      if (!r.ok) return '';
      const j = await r.json();
      if (j.error) return '';
      const m = j.choices && j.choices[0] && j.choices[0].message;
      if (!m) return '';
      const calls = m.tool_calls || [];
      if (!calls.length) { text = String(m.content || '').trim(); break; }
      msgs.push({ role: 'assistant', content: m.content || '', tool_calls: calls });
      for (const c of calls) {
        let args = {};
        try { args = JSON.parse((c.function && c.function.arguments) || '{}'); } catch (e) {}
        const out = await serverTool(env, c.function && c.function.name, args);
        msgs.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(out).slice(0, 800) });
      }
    }
    if (!text) {
      const r2 = await fetch(cfg.base.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, temperature: 0.75, max_tokens: 400, messages: msgs }),
      });
      const j2 = await r2.json();
      text = String((j2.choices && j2.choices[0] && j2.choices[0].message && j2.choices[0].message.content) || '').trim();
    }
    return text.replace(/\[\[[^\]]+\]\]/g, '').split(/\|\|\|/).map(x => x.trim()).filter(Boolean).slice(0, 2).join('\n').slice(0, 500);
  } catch (e) {
    return '';
  }
}

async function agentApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsAny() });
  if (request.method !== 'POST') return jsonC({ ok: false, error: 'method' }, 405);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const text = String(body.text || '').slice(0, 2000);
  if (!text) return jsonC({ ok: false, error: 'empty' }, 400);
  const out = await runServerAgent(env, text);
  return jsonC({ ok: !!out, text: out }, 200);
}

function toolsApi(request) {
  return new Response(JSON.stringify({ ok: true, tools: serverToolDefs().map(t => ({ name: t.function.name, desc: t.function.description })) }), {
    headers: { 'content-type': 'application/json', ...corsAny() },
  });
}

/* ================= 远程施工队列 =================
   网页里的下单，手机上的 xj-bridge 来干（写文件、跑检查器、dsh plugin add）。
   为什么不用页面直连 127.0.0.1：站点是 https，浏览器会按 mixed content 拦掉。
   所以做成「页面投单 → 桥轮询领 → 干完回写 → 页面看结果」。
   需要 secret：BRIDGE_TOKEN（和桥上的 XJ_BRIDGE_TOKEN 相同）。
*/

async function readJobs(env) {
  try { const v = JSON.parse(await env.XJ_KV.get('jobs') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
async function writeJobs(env, list) {
  await env.XJ_KV.put('jobs', JSON.stringify(list.slice(-20)));
}

function jobTokenOk(env, t) {
  return !!env.BRIDGE_TOKEN && String(t || '') === String(env.BRIDGE_TOKEN);
}

async function jobApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: corsAny() });
  const q = url.searchParams;

  // 桥领任务
  if (request.method === 'GET' && q.get('claim')) {
    if (!jobTokenOk(env, q.get('token'))) return jsonC({ ok: false, error: 'token' }, 401);
    const list = await readJobs(env);
    const now = Date.now();
    // 卡在 running 超过 90 秒的，当成桥中途挂了，重新派一次（最多 2 次）
    const stuck = list.find(x => x.state === 'running' && x.claimedAt && now - x.claimedAt > 90000 && (x.tries || 0) < 2);
    if (stuck) { stuck.tries = (stuck.tries || 0) + 1; stuck.claimedAt = now; await writeJobs(env, list); return jsonC({ ok: true, job: { id: stuck.id, payload: stuck.payload } }, 200); }
    const job = list.find(x => x.state === 'pending');
    if (!job) return jsonC({ ok: true, job: null }, 200);
    job.state = 'running';
    job.claimedAt = now;
    job.tries = (job.tries || 0) + 1;
    await writeJobs(env, list);
    return jsonC({ ok: true, job: { id: job.id, payload: job.payload } }, 200);
  }

  // 查结果（也要带口令，不然猜到 id 就能读桥回传的内容）
  if (request.method === 'GET' && q.get('id')) {
    if (!jobTokenOk(env, q.get('token')) && !authOk(request, env)) return jsonC({ ok: false, error: 'token' }, 401);
    const raw = await env.XJ_KV.get('jobres:' + q.get('id'));
    if (!raw) return jsonC({ ok: true, pending: true }, 200);
    let res = {};
    try { res = JSON.parse(raw); } catch (e) {}
    return jsonC({ ok: true, done: true, result: res }, 200);
  }

  // 看桥还活着没
  if (request.method === 'GET') {
    if (!authOk(request, env) && !jobTokenOk(env, q.get('token'))) return jsonC({ ok: false, error: 'token' }, 401);
    const list = await readJobs(env);
    const last = list.reduce((a, x) => Math.max(a, x.claimedAt || 0), 0);
    return jsonC({ ok: true, pending: list.filter(x => x.state === 'pending').length, lastClaim: last || null }, 200);
  }

  if (request.method !== 'POST') return jsonC({ ok: false, error: 'method' }, 405);
  let body = {};
  try { body = await request.json(); } catch (e) { return jsonC({ ok: false, error: 'bad json' }, 400); }
  // 桥回写
  if (body.action === 'done') {
    if (!jobTokenOk(env, body.token)) return jsonC({ ok: false, error: 'token' }, 401);
    await env.XJ_KV.put('jobres:' + body.id, JSON.stringify(body.result || {}), { expirationTtl: 3600 });
    const list = await readJobs(env);
    const job = list.find(x => x.id === body.id);
    if (job) { job.state = 'done'; job.at = Date.now(); await writeJobs(env, list); }
    return jsonC({ ok: true }, 200);
  }

  // 页面下单：站点口令或桥口令，有一个就行（否则任何人都能往你手机上投命令）
  if (!authOk(request, env) && !jobTokenOk(env, body.token)) {
    return jsonC({ ok: false, error: '需要桥口令（XJ_BRIDGE_TOKEN），在设置里填一次' }, 401);
  }
  if (!env.BRIDGE_TOKEN) return jsonC({ ok: false, error: 'Worker 还没设 BRIDGE_TOKEN，先去 wrangler secret put BRIDGE_TOKEN' }, 503);
  const payload = body.payload || body;
  if (!payload || (!payload.name && !payload.op)) return jsonC({ ok: false, error: 'payload 里要么有 name（插件），要么有 op（fs/shell）' }, 400);
  if (JSON.stringify(payload).length > 400 * 1024) return jsonC({ ok: false, error: '包太大' }, 413);
  const list = await readJobs(env);
  const id = Math.random().toString(36).slice(2, 10);
  list.push({ id, kind: body.kind || 'plugin', payload, state: 'pending', at: Date.now() });
  await writeJobs(env, list);
  return jsonC({ ok: true, id }, 200);
}


/* ================= 云端备份 ================= */
async function backupApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  if (!env.APP_TOKEN) return json({ ok: false, error: 'Worker 还没设 APP_TOKEN，先把口令配上再来' }, 503, request);
  if (!authOk(request, env)) return json({ ok: false, error: '口令不对' }, 401, request);
  if (request.method === 'GET') {
    const raw = await env.XJ_KV.get('backup');
    if (!raw) return json({ ok: false, error: '云端还没有备份' }, 404, request);
    let data = null;
    try { data = JSON.parse(raw); } catch (e) {}
    return json({ ok: true, at: data && data.at, data }, 200, request);
  }
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  let body = '';
  try { body = await request.text(); } catch (e) {}
  if (!body || body.length > 400 * 1024) return json({ ok: false, error: '备份太大（>400KB）' }, 413, request);
  let obj = null;
  try { obj = JSON.parse(body); } catch (e) { return json({ ok: false, error: '不是合法 JSON' }, 400, request); }
  if (!obj || typeof obj !== 'object') return json({ ok: false, error: '格式不对' }, 400, request);
  await env.XJ_KV.put('backup', body);
  await env.XJ_KV.put('backup_at', String(Date.now()));
  return json({ ok: true, bytes: body.length }, 200, request);
}

/* ================= 家具上新（原型） =================
   流程：调模型生成候选 → 校验 → 存 KV（pending）→ 页面审核 → 上架到 deco:shop
   校验不过的直接丢弃，不让它有机会出现在页面上。
*/
/* 房间槽位：key → 中文名 + 最多能放几件 + 每件的落点（房间坐标 400×520，墙高 176）
   前端的房间渲染和工作台预览都用这张表，接口通过 list 的 slots 下发，别在页面里另抄一份 */
const DECO_SLOTS = {
  floor:    { zh: '地面',   max: 3, spots: [{ x: 320, y: 330, w: 84, h: 86 }, { x: 8, y: 400, w: 76, h: 78 }, { x: 328, y: 430, w: 88, h: 74 }] },
  wall:     { zh: '墙面',   max: 3, spots: [{ x: 288, y: 16, w: 100, h: 76 }, { x: 112, y: 76, w: 80, h: 64 }, { x: 200, y: 8, w: 52, h: 40 }] },
  desk:     { zh: '桌面',   max: 2, spots: [{ x: 180, y: 298, w: 66, h: 72 }, { x: 230, y: 306, w: 48, h: 62 }] },
  rug:      { zh: '地毯',   max: 1, spots: [{ x: 96, y: 366, w: 216, h: 96 }] },
  window:   { zh: '窗台',   max: 1, spots: [{ x: 28, y: 30, w: 78, h: 74 }] },
  shelf:    { zh: '书架',   max: 2, spots: [{ x: 290, y: 118, w: 96, h: 108 }, { x: 290, y: 232, w: 96, h: 90 }] },
  shelfTop: { zh: '书架顶', max: 2, spots: [{ x: 284, y: 58, w: 46, h: 40 }, { x: 334, y: 60, w: 50, h: 38 }] },
  bed:      { zh: '枕边',   max: 2, spots: [{ x: 34, y: 304, w: 60, h: 50 }, { x: 108, y: 336, w: 54, h: 46 }] },
  door:     { zh: '门口',   max: 1, spots: [{ x: 190, y: 162, w: 88, h: 30 }] },
  ceiling:  { zh: '挂饰',   max: 2, spots: [{ x: 150, y: 0, w: 80, h: 34 }, { x: 44, y: 0, w: 58, h: 28 }] }
};
const DECO_SLOT = Object.keys(DECO_SLOTS);
/* 节日限定：按北京时间的月-日判定，命中的批次统一换风格、提稀有度、加「限定」标记 */
const DECO_FESTIVALS = [
  { md: '01-01', name: '元旦',   style: 'nordic',   theme: '新年的第一束光' },
  { md: '02-14', name: '情人节', style: 'retro',    theme: '暖光与一朵玫瑰' },
  { md: '05-01', name: '劳动节', style: 'pastoral', theme: '晒过太阳的午后' },
  { md: '10-01', name: '国庆',   style: 'chinese',  theme: '红旗与长街' },
  { md: '12-24', name: '平安夜', style: 'cyber',    theme: '雪里的霓虹' },
  { md: '12-25', name: '圣诞',   style: 'retro',    theme: '壁炉与松枝' },
  { md: '12-31', name: '跨年',   style: 'magic',    theme: '倒数前的房间' }
];
function decoFestival(at) {
  const bj = new Date((at || Date.now()) + 8 * 3600 * 1000);
  const md = String(bj.getUTCMonth() + 1).padStart(2, '0') + '-' + String(bj.getUTCDate()).padStart(2, '0');
  const f = DECO_FESTIVALS.filter(x => x.md === md)[0];
  return f ? { md: md, name: f.name, style: f.style, theme: f.theme } : null;
}
const DECO_STYLES = {
  jp:        { zh: '日式',   hint: '原木色、低饱和、留白多，榻榻米与纸门的质感' },
  nordic:    { zh: '北欧',   hint: '浅木、白灰、几何线条，简洁但有细节' },
  retro:     { zh: '复古',   hint: '棕黄暖调、圆角、老式收音机与胶片的味道' },
  cyber:     { zh: '赛博',   hint: '深色底 + 霓虹青紫点缀，硬边与发光条' },
  pastoral:  { zh: '田园',   hint: '草绿与米白、藤编、小碎花，柔和自然' },
  medieval:  { zh: '中世纪', hint: '暗木、铁艺、烛台与粗麻布，厚重古朴' },
  magic:     { zh: '魔法',   hint: '深蓝紫、星光与符文，悬浮感，边缘带微光' },
  xianxia:   { zh: '修仙',   hint: '玉色、云纹、青白与墨色，飘逸灵动' },
  chinese:   { zh: '中国风', hint: '朱红与墨黑、描金、窗棂与瓷器纹样' }
};
/* 手绘风模板：给模型当参照，也当兜底展示 */
const DECO_TEMPLATES = [
  { name: '暖光台灯', slot: 'desk', price: 120,
    svg: '<svg viewBox="0 0 100 100"><rect x="46" y="60" width="8" height="26" rx="3" fill="#6b5b4b"/><ellipse cx="50" cy="88" rx="18" ry="5" fill="#6b5b4b"/><path d="M32 58 L50 26 L68 58 Z" fill="#f2c46d"/><path d="M32 58 L68 58" stroke="#c99a4a" stroke-width="2" stroke-linecap="round"/></svg>' },
  { name: '窗边盆栽', slot: 'floor', price: 90,
    svg: '<svg viewBox="0 0 100 100"><path d="M36 62 H64 L60 88 H40 Z" fill="#c96f4a"/><path d="M50 62 C50 46 38 40 32 30 C46 34 50 44 50 54" fill="#6fae5a"/><path d="M50 62 C50 46 62 38 70 30 C56 32 50 44 50 54" fill="#82c56b"/><circle cx="50" cy="30" r="4" fill="#a8d98e"/></svg>' },
  { name: '小书架', slot: 'shelf', price: 200,
    svg: '<svg viewBox="0 0 100 100"><rect x="18" y="30" width="64" height="52" rx="4" fill="#b98b5e"/><rect x="18" y="52" width="64" height="4" fill="#8d6744"/><rect x="24" y="36" width="8" height="14" fill="#7aa6c2"/><rect x="34" y="34" width="7" height="16" fill="#d08a6a"/><rect x="43" y="38" width="9" height="12" fill="#9bb87a"/><rect x="24" y="58" width="9" height="18" fill="#c7a06a"/><rect x="35" y="60" width="7" height="16" fill="#8aa2c4"/></svg>' },
  { name: '圆纹地毯', slot: 'rug', price: 80,
    svg: '<svg viewBox="0 0 100 100"><ellipse cx="50" cy="62" rx="42" ry="22" fill="#d9b48f"/><ellipse cx="50" cy="62" rx="30" ry="15" fill="#c89a72"/><ellipse cx="50" cy="62" rx="17" ry="8" fill="#e8cfb2"/><circle cx="50" cy="62" r="3" fill="#b07f57"/></svg>' },
  { name: '霓虹灯牌', slot: 'wall', price: 260,
    svg: '<svg viewBox="0 0 100 100"><rect x="16" y="20" width="68" height="52" rx="8" fill="#141a2e"/><rect x="22" y="26" width="56" height="40" rx="5" fill="#1d2542"/><rect x="28" y="40" width="34" height="4" rx="2" fill="#4de2ff"/><rect x="28" y="50" width="22" height="4" rx="2" fill="#ff5fd2"/><circle cx="70" cy="42" r="4" fill="#4de2ff"/></svg>' },
  { name: '小桌椅', slot: 'floor', price: 320,
    svg: '<svg viewBox="0 0 100 100"><rect x="30" y="42" width="40" height="6" rx="2" fill="#a97c52"/><rect x="34" y="48" width="4" height="24" fill="#8d6744"/><rect x="62" y="48" width="4" height="24" fill="#8d6744"/><rect x="12" y="56" width="16" height="4" rx="2" fill="#b98b5e"/><rect x="14" y="60" width="3" height="14" fill="#8d6744"/><rect x="72" y="56" width="16" height="4" rx="2" fill="#b98b5e"/><rect x="83" y="60" width="3" height="14" fill="#8d6744"/></svg>' }
];

/* 构图骨架：每批抽一个，并记住最近用过的不重样。治「造型都一样」比堆提示词更直接 */
const DECO_LAYOUTS = [
  { key: 'center',  zh: '居中单主体，主体占画面六成，四周均匀留白' },
  { key: 'offctr',  zh: '偏心构图，主体压左下，右上角空出一块' },
  { key: 'fullbleed', zh: '贴边满幅，主体顶到画布边缘，只留 4~6 的边距' },
  { key: 'layered', zh: '前后叠层，一块大的后景 + 一件小的前景，靠遮挡拉开层次' },
  { key: 'diag',    zh: '对角线走向，主体从左下往右上倾斜摆放' },
  { key: 'stack',   zh: '垂直堆叠，从下往上三层，越往上越小' },
  { key: 'mirror',  zh: '左右对称，中轴两侧各一件互相呼应的小件' },
  { key: 'negative', zh: '大面积留白，主体只占三成五，其余全是空' }
];
/* 每件必须拉开的三轴（主形 / 主色 / 占位），避免同批撞车 */
const DECO_SHAPES = ['竖向高挑', '横向宽扁', '圆形团块', '组合拼接', '不规则异形'];
const DECO_COLORS = ['暖红橙', '冷蓝青', '木质暖棕', '草绿米白', '灰白低饱和', '紫粉', '金色点缀'];
const DECO_FILLS = ['小巧（占画面约三成）', '中等（约五成五）', '占满（约八成）'];

const DECO_PROMPT = `你是 2D 手绘房间的场景美术。请生成 N 件小家具/摆件，用 SVG 画。
硬性要求：
- 输出严格 JSON 数组，不要任何解释、不要 markdown 代码块
- 每项字段：{"name":"中文名(≤8字)","slot":"floor|wall|desk|rug|window|shelf|shelfTop|bed|door|ceiling","price":数字(30~600),"note":"一句推荐语(≤24字，像小机在跟主人说话)","svg":"<svg viewBox=\\"0 0 100 100\\">...</svg>"}
- svg 必须自带 viewBox="0 0 100 100"，所有图形画在 0~100 范围内，超出会被丢
- 只用 path / rect / circle / ellipse / line / polygon / g，不要 script、不要 image、不要外链、不要文字
- 线条粗细 1.5~2.5，圆角，暖色系，和手绘小房间协调
- 每件体积控制在 3KB 以内
- 【多样性】同一批里，每件必须在这三项上和其它件明显不同：主形（竖直 / 横向 / 圆形 / 组合）、主色（色相要拉开）、占位（小巧 / 中等 / 占满）。禁止把样例的构图原样复制一遍。`;

/* ===== few-shot 随机化 =====
   原来固定喂那 3 件模板，模型就学会了一模一样的构图。现在每次从「基础模板 + 已上架真货」里
   随机抽 k 件：基础模板保底 1 件，其余从历史里抽，教程和审美都不重合。 */
function decoFewShot(history, k) {
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const pool = [];
  const sigs = new Set();
  const base = pick(DECO_TEMPLATES);
  pool.push({ name: base.name, svg: base.svg });
  sigs.add(decoSig(base.svg));
  // 已上架真货优先，不够再拿待审的（都经过了校验），保证参照物够多样
  const bag = history
    .filter(x => x.svg && (x.state === 'shop' || x.state === 'pending') && !sigs.has(decoSig(x.svg)))
    .sort((a, b) => (a.state === 'shop' ? 1 : 0) - (b.state === 'shop' ? 1 : 0))
    .slice(-60);
  let guard = 0;
  while (pool.length < k && bag.length && guard++ < 200) {
    const it = bag.splice(Math.floor(Math.random() * bag.length), 1)[0];
    if (!it) continue;
    const sig = decoSig(it.svg);
    if (sigs.has(sig)) continue;
    sigs.add(sig);
    pool.push({ name: it.name, svg: it.svg });
  }
  return pool;
}

/* ===== 构图轮换：记住最近两批用过的骨架，这次挑个没用过的 ===== */
async function readLayoutHist(env) {
  try { const v = JSON.parse(await env.XJ_KV.get('deco_layouts') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
async function pushLayoutHist(env, key) {
  const h = await readLayoutHist(env);
  h.push(key);
  await env.XJ_KV.put('deco_layouts', JSON.stringify(h.slice(-6)));
}
function decoPickLayout(recent) {
  const banned = new Set((recent || []).slice(-2));
  let pool = DECO_LAYOUTS.filter(l => !banned.has(l.key));
  if (!pool.length) pool = DECO_LAYOUTS;
  return pool[Math.floor(Math.random() * pool.length)];
}

/* ===== 三轴分配：同批内主形/主色/占位尽量不重复 ===== */
function decoAxes(n) {
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const out = [], used = new Set();
  for (let i = 0; i < n; i++) {
    let s, c, f, key, guard = 0;
    do {
      s = pick(DECO_SHAPES); c = pick(DECO_COLORS); f = pick(DECO_FILLS);
      key = s + '|' + c + '|' + f;
    } while (used.has(key) && guard++ < 60);
    used.add(key);
    out.push({ shape: s, color: c, fill: f });
  }
  return out;
}

/* 造型指纹：图元序列 + 主色集合。太像的直接判重 */
function decoSig(svg) {
  const tags = (String(svg).match(/<(path|rect|circle|ellipse|line|polygon|polyline)\b/g) || [])
    .map(x => x.slice(1)).join(',');
  const cols = (String(svg).match(/#[0-9a-fA-F]{3,6}/g) || []).map(c => c.toLowerCase()).sort().join('');
  return tags + '|' + cols;
}

function decoSanitize(svg) {
  const s = String(svg || '').trim();
  if (!/^<svg[\s>]/i.test(s)) return { ok: false, why: '不是 svg' };
  if (s.length > 20000) return { ok: false, why: '太大' };
  if (/<script|on[a-z]+\s*=|<foreignObject|<image|xlink:href|href\s*=\s*["']https?:/i.test(s)) return { ok: false, why: '含不允许的元素或外链' };
  const vb = /viewBox\s*=\s*["']([^"']+)["']/i.exec(s);
  if (!vb) return { ok: false, why: '缺 viewBox' };
  const nums = vb[1].trim().split(/[\s,]+/).map(Number);
  if (nums.length !== 4 || nums.some(n => !isFinite(n)) || nums[2] <= 0 || nums[3] <= 0) return { ok: false, why: 'viewBox 不合法' };
  const elems = (s.match(/<(path|rect|circle|ellipse|line|polygon|polyline|g)\b/gi) || []).length;
  if (elems === 0) return { ok: false, why: '没有任何图元' };
  if (elems > 200) return { ok: false, why: '图元太多' };
  if (/<text/i.test(s)) return { ok: false, why: '不要文字' };
  // <img> 里显示要求是独立 SVG，缺 xmlns 有些浏览器会当乱码
  return { ok: true, elems, svg: /xmlns=/.test(s) ? s : s.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"') };
}

/* ===== 自动质检 =====
   两层：decoAudit 纯规则体检（不花钱），decoCritique 让模型自己打分（一次批量调用）。
   规则分和模型分加权成 score；低于 DECO_MIN_SCORE 的直接丢，低于 DECO_OK_SCORE 的标 low。 */
const DECO_MIN_SCORE = 55;
const DECO_OK_SCORE = 72;

function decoAudit(svg) {
  const s = String(svg || '');
  const issues = [];
  let score = 100;
  const vbm = /viewBox\s*=\s*["']([^"']+)["']/i.exec(s);
  const vb = vbm ? vbm[1].trim().split(/[\s,]+/).map(Number) : [0, 0, 100, 100];
  const vx = vb[0] || 0, vy = vb[1] || 0, vw = vb[2] > 0 ? vb[2] : 100, vh = vb[3] > 0 ? vb[3] : 100;
  const num1 = (tag, key) => {
    const m = new RegExp('\\b' + key + '\\s*=\\s*["\\\']?(-?[\\d.]+)', 'i').exec(tag);
    return m ? Number(m[1]) : NaN;
  };
  const tags = s.match(/<(rect|circle|ellipse|line|path|polygon|polyline)\b[^>]*>/gi) || [];
  if (tags.length < 3) { score -= 20; issues.push('图元太少'); }

  let degenerate = 0, outside = 0, area = 0;
  const pad = 0.06;
  const ox0 = vx - vw * pad, ox1 = vx + vw * (1 + pad), oy0 = vy - vh * pad, oy1 = vy + vh * (1 + pad);
  tags.forEach(tag => {
    const name = (/^<(\w+)/.exec(tag) || [])[1].toLowerCase();
    let x0 = NaN, y0 = NaN, x1 = NaN, y1 = NaN;
    if (name === 'rect') {
      const x = num1(tag, 'x'), y = num1(tag, 'y'), w = num1(tag, 'width'), h = num1(tag, 'height');
      if (!(w > 0) || !(h > 0) || !isFinite(x) || !isFinite(y)) degenerate++;
      else { x0 = x; y0 = y; x1 = x + w; y1 = y + h; }
    } else if (name === 'circle') {
      const cx = num1(tag, 'cx'), cy = num1(tag, 'cy'), r = num1(tag, 'r');
      if (!(r > 0) || !isFinite(cx) || !isFinite(cy)) degenerate++;
      else { x0 = cx - r; y0 = cy - r; x1 = cx + r; y1 = cy + r; }
    } else if (name === 'ellipse') {
      const cx = num1(tag, 'cx'), cy = num1(tag, 'cy'), rx = num1(tag, 'rx'), ry = num1(tag, 'ry');
      if (!(rx > 0) || !(ry > 0) || !isFinite(cx) || !isFinite(cy)) degenerate++;
      else { x0 = cx - rx; y0 = cy - ry; x1 = cx + rx; y1 = cy + ry; }
    } else if (name === 'line') {
      const x1v = num1(tag, 'x1'), y1v = num1(tag, 'y1'), x2v = num1(tag, 'x2'), y2v = num1(tag, 'y2');
      if (![x1v, y1v, x2v, y2v].every(isFinite)) degenerate++;
      else { x0 = Math.min(x1v, x2v); x1 = Math.max(x1v, x2v); y0 = Math.min(y1v, y2v); y1 = Math.max(y1v, y2v); }
    } else if (name === 'path') {
      const d = (/d\s*=\s*["']([^"']*)["']/i.exec(tag) || [])[1] || '';
      if (!d.trim()) degenerate++;
      else if (/NaN|undefined|Infinity/i.test(d)) { degenerate++; issues.push('path 数据里有非法值'); }
      else {
        const nums = d.match(/-?\d+(\.\d+)?/g) || [];
        const vals = nums.map(Number).filter(isFinite);
        if (vals.length >= 2) {
          const xs = [], ys = [];
          for (let k = 0; k + 1 < vals.length; k += 2) { xs.push(vals[k]); ys.push(vals[k + 1]); }
          if (xs.length) { x0 = Math.min.apply(null, xs); x1 = Math.max.apply(null, xs); y0 = Math.min.apply(null, ys); y1 = Math.max.apply(null, ys); }
        }
      }
    } else {
      const nums = (tag.match(/-?\d+(\.\d+)?/g) || []).map(Number).filter(isFinite);
      if (nums.length >= 4) {
        const xs = [], ys = [];
        for (let k = 0; k + 1 < nums.length; k += 2) { xs.push(nums[k]); ys.push(nums[k + 1]); }
        x0 = Math.min.apply(null, xs); x1 = Math.max.apply(null, xs); y0 = Math.min.apply(null, ys); y1 = Math.max.apply(null, ys);
      }
    }
    if (isFinite(x0) && isFinite(x1) && isFinite(y0) && isFinite(y1)) {
      if (x1 < ox0 || x0 > ox1 || y1 < oy0 || y0 > oy1) outside++;
      area += Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    }
  });

  if (degenerate) { score -= Math.min(50, degenerate * 25); issues.push(degenerate + ' 个退化图元（宽高或半径是 0）'); }
  if (outside) { score -= Math.min(40, outside * 10); issues.push(outside + ' 个图元画到画布外'); }
  const colors = (s.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map(c => c.toLowerCase());
  const uniq = new Set(colors);
  if (!colors.length) { score -= 20; issues.push('没有任何颜色值（可能是纯线框）'); }
  if (uniq.size > 10) { score -= Math.min(20, (uniq.size - 10) * 5); issues.push('颜色太多（' + uniq.size + ' 种）'); }
  if (uniq.size === 1) { score -= 8; issues.push('只有一种颜色'); }
  const cover = area / (vw * vh);
  if (cover < 0.12) { score -= 15; issues.push('画面太空'); }
  if (cover > 2.2) { score -= 10; issues.push('图形叠得太满，可能糊在一起'); }
  if (tags.length > 60) { score -= 10; issues.push('图元过多（' + tags.length + ' 个）'); }
  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, issues, elems: tags.length, colors: uniq.size, cover: Math.round(cover * 100) / 100 };
}

const DECO_CRITIQUE_PROMPT = `你是 2D 手绘房间的场景美术，现在做上架前质检。
输入是若干件候选家具的 SVG 源码。只评判，不要改图、不要输出 SVG。
对每一件按四项各 0~25 分：
1 形体清楚：一眼能认出是什么东西
2 比例合理：不歪、不塌、不头重脚轻
3 配色协调：同色系、不脏、不刺眼
4 画布贴合：在 100×100 里既不空也不挤，没有明显画到框外
输出严格 JSON 数组，不要 markdown、不要解释：
[{"i":0,"score":0~100 的整数,"why":"一句中文，指出最主要的问题；确实没问题写「可以」"}]
数量必须和输入条数一致。`;

async function decoCritique(cfg, items) {
  if (!cfg || !cfg.base || !cfg.key || !cfg.model || !items.length) return null;
  try {
    const r = await fetch(cfg.base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model, temperature: 0.2,
        messages: [
          { role: 'system', content: DECO_CRITIQUE_PROMPT },
          { role: 'user', content: items.map((it, i) => '#' + i + ' ' + it.name + '（' + it.slot + '）\n' + it.svg).join('\n\n') }
        ]
      })
    });
    const j = await r.json();
    let txt = String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
    txt = txt.replace(/```json/gi, '').replace(/```/g, '').trim();
    const a = txt.indexOf('['), b = txt.lastIndexOf(']');
    if (a < 0 || b < a) return null;
    const arr = JSON.parse(txt.slice(a, b + 1));
    if (!Array.isArray(arr)) return null;
    const out = [];
    arr.forEach(x => {
      if (!x || typeof x !== 'object') return;
      const i = Number(x.i);
      if (!isFinite(i) || i < 0 || i >= items.length) return;
      out[i] = { score: Math.max(0, Math.min(100, Math.round(Number(x.score) || 0))), why: String(x.why || '').slice(0, 60) };
    });
    return out;
  } catch (e) { return null; }
}

async function decoGenerate(env, count, styleKey, theme, festival) {
  const cfg = await readCfg(env);
  if (!cfg.base || !cfg.key || !cfg.model) throw new Error('先在网页设置里配好模型（会同步到云端）');
  const n = Math.max(1, Math.min(6, Number(count) || 2));
  // 当天是节日就自动转成限定批次：风格/主题跟着节日走，稀有度和价格提一档
  const fest = festival || decoFestival();
  const st = DECO_STYLES[(fest && fest.style)] || DECO_STYLES[styleKey] || null;
  const themeText = String((fest && fest.theme) || theme || '').slice(0, 20);
  const history = await readDeco(env);
  const recentNames = history.filter(x => x.state === 'shop').slice(-12).map(x => x.name);
  const recentSigs = new Set(history.slice(-30).map(x => decoSig(x.svg)));
  // 每次随机抽 few-shot（1 件基础模板 + 1~2 件已上架真货），构图骨架也轮换
  const fewShot = decoFewShot(history, Math.random() < 0.5 ? 2 : 3);
  const layout = decoPickLayout(await readLayoutHist(env));
  await pushLayoutHist(env, layout.key);
  const axes = decoAxes(n);
  const axisLines = axes.map((a, i) => (i + 1) + '. 主形 ' + a.shape + ' / 主色 ' + a.color + ' / 占位 ' + a.fill).join('\n');
  const r = await fetch(cfg.base.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: cfg.model, temperature: 1.05,
      messages: [
        { role: 'system', content: DECO_PROMPT.replace('N', String(n)) },
        { role: 'user', content:
          (st ? '风格：' + st.zh + '（' + st.hint + '）。这一批必须统一在这个风格里。\n' : '')
          + (themeText ? '主题：' + themeText + '。所有单品要能围绕这个主题成套。\n' : '')
          + (recentNames.length ? '已经上过这些，别再做造型雷同的：' + recentNames.join('、') + '\n' : '')
          + '这一批统一用这个构图层（每件都按它摆）：' + layout.zh + '。\n'
          + '每件的主形 / 主色 / 占位按下表执行，顺序就是输出顺序，不许互换：\n' + axisLines + '\n'
          + 'slot 尽量分散：同一批里不要超过两件落在同一个 slot（地面 3 件位、墙面 3 件位、书架/桌面/枕边/书架顶各 2 件位、地毯/窗台/门口 1 件位）。\n'
          + '下面 ' + fewShot.length + ' 件只是画法参照（线条粗细、圆角、上色手感），造型、物体、构图一律不要照抄，也不要再出现它们本身：\n'
          + fewShot.map(t => t.name + '：' + t.svg).join('\n') }
      ]
    })
  });
  const j = await r.json();
  let txt = String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
  txt = txt.replace(/```json/gi, '').replace(/```/g, '').trim();
  if (!txt) throw new Error('模型没返回内容（可能被限流或额度用完）');
  const a = txt.indexOf('['), b = txt.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error('模型没按 JSON 输出：' + txt.replace(/\s+/g, ' ').slice(0, 120));
  let arr;
  try { arr = JSON.parse(txt.slice(a, b + 1)); }
  catch (e) {
    const head = txt.replace(/\s+/g, ' ').slice(0, 120);
    if (/error code|invalid|rate|quota|balance/i.test(head)) throw new Error('模型接口报错：' + head);
    throw new Error('模型输出的 JSON 解析失败：' + head);
  }
  const now = Date.now();
  // 套装骨架：整批同一个 setId，前端按 setId 成组展示、算整套价
  const setId = 'set-' + now.toString(36);
  const setName = (fest ? fest.name + '限定·' : '') + (st ? st.zh : '今日') + (themeText ? '·' + themeText : '');
  const setDiscount = n >= 3 ? 0.85 : 0.9;
  const passed = [], rejected = [];
  const batchSigs = new Set();
  const cands = [];
  arr.slice(0, 8).forEach((it, i) => {
    const chk = decoSanitize(it && it.svg);
    if (!chk.ok) { rejected.push({ name: (it && it.name) || '?', why: chk.why }); return; }
    const svgOut = chk.svg || it.svg;
    const sig = decoSig(svgOut);
    if (batchSigs.has(sig)) { rejected.push({ name: (it && it.name) || '?', why: '和同批另一件造型一样' }); return; }
    if (recentSigs.has(sig)) { rejected.push({ name: (it && it.name) || '?', why: '和之前上过的太像' }); return; }
    batchSigs.add(sig);
    let price = Math.max(30, Math.min(600, Number(it && it.price) || 120));
    if (fest) price = Math.round(Math.min(600, price * 1.2));
    cands.push({
      idx: i, svgOut: svgOut, price: price,
      name: String((it && it.name) || '摆件').slice(0, 12),
      slot: DECO_SLOT.indexOf(it && it.slot) >= 0 ? it.slot : 'floor',
      note: String((it && it.note) || '').slice(0, 30)
    });
  });

  // 质检：规则体检必做，模型自评再补一次（拿不到就只用规则分）
  cands.forEach(c => { c.audit = decoAudit(c.svgOut); });
  const crit = await decoCritique(cfg, cands.map(c => ({ name: c.name, slot: c.slot, svg: c.svgOut })));
  cands.forEach(c => {
    const rule = c.audit.score;
    const m = crit && crit[c.idx] ? crit[c.idx] : null;
    const score = m ? Math.round(rule * 0.4 + m.score * 0.6) : rule;
    const why = [].concat(c.audit.issues || []);
    if (m && m.why && m.why !== '可以') why.push(m.why);
    why.length = Math.min(why.length, 3);
    if (score < DECO_MIN_SCORE) {
      rejected.push({ name: c.name, why: '质检没过（' + score + ' 分）' + (why.length ? '：' + why[0] : '') });
      return;
    }
    passed.push({
      id: 'deco-' + now.toString(36) + '-' + c.idx,
      name: c.name,
      slot: c.slot,
      price: c.price,
      note: c.note,
      style: st ? st.zh : '',
      batch: setName,
      setId, setName, setIndex: passed.length, setDiscount,
      festival: fest ? fest.name : '',
      rarity: fest ? (c.price >= 300 ? 'legend' : 'rare')
        : (c.price >= 300 ? 'legend' : (c.price >= 120 ? 'rare' : 'common')),
      score: score,
      ruleScore: rule,
      modelScore: m ? m.score : null,
      audit: why,
      low: score < DECO_OK_SCORE,
      svg: String(c.svgOut).slice(0, 20000),
      createdAt: new Date().toISOString(),
      state: 'pending'
    });
  });
  const list = await readDeco(env);
  await writeDeco(env, list.concat(passed));
  return { passed, rejected, festival: fest ? fest.name : '', set: { id: setId, name: setName, discount: setDiscount, count: passed.length } };
}

async function decoVariant(env, id, n) {
  const cfg = await readCfg(env);
  if (!cfg.base || !cfg.key || !cfg.model) throw new Error('先在网页设置里配好模型（保存一次会同步到云端）');
  const list = await readDeco(env);
  const base = list.find(x => x.id === id);
  if (!base) throw new Error('没找到这件');
  const k = Math.max(1, Math.min(4, Number(n) || 3));
  const r = await fetch(cfg.base.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: cfg.model, temperature: 1.1,
      messages: [
        { role: 'system', content: DECO_PROMPT.replace('N', String(k)) },
        { role: 'user', content:
          '这是要改的原始单品（' + base.name + '，风格 ' + (base.style || '不限') + '）：\n' + base.svg +
          '\n\n请基于它做 ' + k + ' 个明显不同的变体：一个换主色、一个改轮廓/结构、一个改比例或摆法。' +
          '保持同一风格，但每件都要让人一眼看出和原版不是一个东西。' }
      ]
    })
  });
  const j = await r.json();
  let txt = String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
  txt = txt.replace(/```json/gi, '').replace(/```/g, '').trim();
  const a = txt.indexOf('['), b = txt.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error('模型没按 JSON 输出：' + txt.replace(/\s+/g, ' ').slice(0, 120));
  let arr;
  try { arr = JSON.parse(txt.slice(a, b + 1)); } catch (e) { throw new Error('模型输出的 JSON 解析失败：' + txt.slice(0, 120)); }

  const now = Date.now();
  const passed = [], rejected = [];
  const baseSig = decoSig(base.svg);
  arr.slice(0, 6).forEach((it, i) => {
    const chk = decoSanitize(it && it.svg);
    if (!chk.ok) { rejected.push({ name: (it && it.name) || '?', why: chk.why }); return; }
    const svgOut = chk.svg || it.svg;
    if (decoSig(svgOut) === baseSig) { rejected.push({ name: (it && it.name) || '?', why: '和原版一样' }); return; }
    const price = Math.max(30, Math.min(600, Number(it && it.price) || base.price));
    const au = decoAudit(svgOut);
    if (au.score < DECO_MIN_SCORE) { rejected.push({ name: (it && it.name) || '?', why: '质检没过（' + au.score + ' 分）' + (au.issues.length ? '：' + au.issues[0] : '') }); return; }
    passed.push({
      id: 'deco-' + now.toString(36) + '-v' + i,
      name: String((it && it.name) || base.name + '变体').slice(0, 12),
      slot: DECO_SLOT.indexOf(it && it.slot) >= 0 ? it.slot : base.slot,
      price, note: String((it && it.note) || '').slice(0, 30),
      style: base.style || '', batch: (base.batch || '') + '·变体',
      setId: base.setId || '', setName: base.setName || '', setIndex: base.setIndex,
      setDiscount: base.setDiscount,
      rarity: price >= 300 ? 'legend' : (price >= 120 ? 'rare' : 'common'),
      score: au.score, ruleScore: au.score, modelScore: null, audit: au.issues.slice(0, 3), low: au.score < DECO_OK_SCORE,
      variantOf: base.id,
      svg: String(svgOut).slice(0, 20000),
      createdAt: new Date().toISOString(), state: 'pending'
    });
  });
  const all = await readDeco(env);
  await writeDeco(env, all.concat(passed));
  return { passed, rejected, basedOn: base.name };
}

async function readDeco(env) {
  try { const v = JSON.parse(await env.XJ_KV.get('deco') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
async function writeDeco(env, list) {
  await env.XJ_KV.put('deco', JSON.stringify(list.slice(-200)));
}

/* 套装分组：同一个 setId 下的件凑成一套，打折按 setDiscount 算整套价 */
function decoSets(list) {
  const by = new Map();
  // 新数据用 setId 分组；老数据没 setId，按 batch 名兜底凑套（不改 KV 里的历史）
  list.filter(x => x.state !== 'deleted' && (x.setId || x.batch)).forEach(x => {
    const key = x.setId || ('legacy:' + x.batch);
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(x);
  });
  const out = [];
  by.forEach((items, id) => {
    const shop = items.filter(x => x.state === 'shop');
    if (shop.length < 2) return; // 一件不叫套装
    const all = shop.reduce((a, b) => a + (Number(b.price) || 0), 0);
    const discount = Number(items[0].setDiscount) || 0.9;
    out.push({
      id,
      name: items[0].setName || items[0].batch || '套装',
      style: items[0].style || '',
      discount,
      count: shop.length,
      pending: items.filter(x => x.state === 'pending').length,
      price: all,
      setPrice: Math.round(all * discount),
      itemIds: shop.map(x => x.id)
    });
  });
  return out.sort((a, b) => b.count - a.count);
}

async function decoApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  const action = url.searchParams.get('action') || '';
  if (action === 'list') {
    const list = await readDeco(env);
    return json({
      ok: true,
      templates: DECO_TEMPLATES,
      slots: DECO_SLOTS,
      pending: list.filter(x => x.state === 'pending')
        .sort((a, b) => (b.score == null ? -1 : b.score) - (a.score == null ? -1 : a.score)),
      shop: list.filter(x => x.state === 'shop'),
      sets: decoSets(list),
      rejected: list.filter(x => x.state === 'rejected').slice(-40)
    }, 200, request);
  }
  if (!authOk(request, env)) return json({ ok: false, error: '口令不对' }, 401, request);
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  if (action === 'generate') {
    try {
      const r = await decoGenerate(env, body.count, body.style, body.theme);
      return json({ ok: true, ...r }, 200, request);
    } catch (e) { return json({ ok: false, error: String(e.message || e) }, 500, request); }
  }
  if (action === 'variant') {
    try { return json({ ok: true, ...(await decoVariant(env, body.id, body.count)) }, 200, request); }
    catch (e) { return json({ ok: false, error: String(e.message || e) }, 500, request); }
  }
  if (action === 'decide') {
    const list = await readDeco(env);
    // 套装一键上架：ids 批量走同一条 decision
    const ids = Array.isArray(body.ids) && body.ids.length ? body.ids.map(String) : [String(body.id || '')];
    if (body.decision !== 'approve' && ids.length > 1) return json({ ok: false, error: '批量只支持 approve' }, 400, request);
    const done = [];
    for (const id of ids) {
      const it = list.find(x => x.id === id);
      if (!it) continue;
      if (body.decision === 'approve') it.state = 'shop';
      else if (body.decision === 'reject') it.state = 'rejected';
      else if (body.decision === 'restore') it.state = 'pending';
      else if (body.decision === 'delete') it.state = 'deleted';
      else return json({ ok: false, error: 'decision 只能是 approve / reject / restore / delete' }, 400, request);
      done.push({ id: it.id, state: it.state });
    }
    if (!done.length) return json({ ok: false, error: '没这件' }, 404, request);
    await writeDeco(env, list);
    return json({ ok: true, ids: done.map(x => x.id), count: done.length, state: done[0].state }, 200, request);
  }
  return json({ ok: false, error: 'action 不认识' }, 400, request);
}


/* ================= 账本云同步 =================
   GET  /api/ledger              读云端账本
   POST /api/ledger {items,dels} 合并写入（按 id 取并集，同 id 取 at 较新的；dels 是删掉的 id，永久记住）
   只存账本，不碰 settings / 消息，所以和整份备份互不影响。
*/
async function readLedgerCloud(env) {
  try {
    const v = JSON.parse(await env.XJ_KV.get('ledger') || '{}');
    return { items: Array.isArray(v.items) ? v.items : [], dels: Array.isArray(v.dels) ? v.dels.map(String) : [] };
  } catch (e) { return { items: [], dels: [] }; }
}
async function ledgerApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  if (request.method === 'GET') {
    const d = await readLedgerCloud(env);
    return json({ ok: true, items: d.items, dels: d.dels, at: Number(await env.XJ_KV.get('ledger_at') || 0) }, 200, request);
  }
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const items = (Array.isArray(body.items) ? body.items : []).filter(x => x && x.id).slice(-500);
  const dels = (Array.isArray(body.dels) ? body.dels : []).map(String).slice(-300);
  const cur = await readLedgerCloud(env);
  const map = new Map();
  cur.items.forEach(x => { if (x && x.id) map.set(String(x.id), x); });
  items.forEach(x => {
    const k = String(x.id);
    const old = map.get(k);
    if (!old || String(x.at || '') >= String(old.at || '')) map.set(k, x);
  });
  const delSet = new Set(cur.dels.concat(dels));
  let merged = Array.from(map.values()).filter(x => !delSet.has(String(x.id)));
  merged.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  merged = merged.slice(-500);
  const delsArr = Array.from(delSet).slice(-300);
  await env.XJ_KV.put('ledger', JSON.stringify({ items: merged, dels: delsArr }));
  await env.XJ_KV.put('ledger_at', String(Date.now()));
  return json({ ok: true, items: merged, dels: delsArr, count: merged.length, at: Date.now() }, 200, request);
}

/* ================= Web Push（空包推送） =================
   只签 VAPID JWT 发一个没有正文的推，SW 醒来后自己回站点取内容。
   需要 secret：VAPID_PUBLIC / VAPID_PRIVATE（web-push generate-vapid-keys 生成）
*/
function b64urlEncode(buf) {
  let s = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function vapidAuthHeader(env, endpoint) {
  const pubKeyStr = vapidPub(env);
  if (!pubKeyStr || !env.VAPID_PRIVATE) throw new Error('Worker 没配 VAPID_PUBLIC / VAPID_PRIVATE');
  const pub = b64urlDecode(pubKeyStr);
  if (pub.length !== 65 || pub[0] !== 4) throw new Error('VAPID_PUBLIC 不是未压缩的 P-256 公钥');
  const x = b64urlEncode(pub.slice(1, 33));
  const y = b64urlEncode(pub.slice(33, 65));
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', d: String(env.VAPID_PRIVATE).trim(), x: x, y: y, ext: false },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const url = new URL(endpoint);
  const header = { typ: 'JWT', alg: 'ES256' };
  const payload = {
    aud: url.origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: 'mailto:' + (env.PUSH_MAILTO || 'xiaoji@example.com')
  };
  const enc = (o) => b64urlEncode(new TextEncoder().encode(JSON.stringify(o)));
  const signingInput = enc(header) + '.' + enc(payload);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput));
  const jwt = signingInput + '.' + b64urlEncode(sig);
  return 'vapid t=' + jwt + ', k=' + pubKeyStr;
}

async function readPushSubs(env) {
  try { const v = JSON.parse(await env.XJ_KV.get('push:subs') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
async function writePushSubs(env, list) {
  await env.XJ_KV.put('push:subs', JSON.stringify(list.slice(-10)));
}

function vapidPub(env) { return String(env.VAPID_PUBLIC || '').trim(); }

function pushKeyApi(request, env) {
  const key = vapidPub(env);
  if (!key) return json({ ok: false, error: 'Worker 没配 VAPID_PUBLIC' }, 503, request);
  // 自己解一遍，把常见错误挡在这里：多余换行、填成私钥、base64 不完整
  let bytes = 0, err = '';
  try {
    const bin = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice(0, (4 - key.length % 4) % 4));
    bytes = bin.length;
    if (bytes !== 65) err = '公钥应为 65 字节，现在是 ' + bytes + '（可能 secret 里带了换行，或者填成了私钥）';
    else if (bin.charCodeAt(0) !== 4) err = '公钥首字节不是 0x04，不是未压缩 P-256 公钥';
  } catch (e) { err = '公钥不是合法的 base64url'; }
  if (err) return json({ ok: false, error: err, key }, 200, request);
  return json({ ok: true, key: key, bytes: bytes }, 200, request);
}

async function pushSubApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  if (!authOk(request, env)) return json({ ok: false, error: '口令不对' }, 401, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const sub = body && body.subscription;
  if (!sub || !sub.endpoint) return json({ ok: false, error: 'subscription 缺 endpoint' }, 400, request);
  const list = await readPushSubs(env);
  const i = list.findIndex(x => x.endpoint === sub.endpoint);
  const rec = { endpoint: sub.endpoint, keys: sub.keys || {}, at: Date.now() };
  if (i >= 0) list[i] = rec; else list.push(rec);
  await writePushSubs(env, list);
  return json({ ok: true, count: list.length }, 200, request);
}

async function pushNoteApi(request, env) {
  const raw = await env.XJ_KV.get('push:note');
  let n = null;
  try { n = raw ? JSON.parse(raw) : null; } catch (e) {}
  if (!n) n = { title: '小机', body: '在呢。', at: Date.now() };
  return new Response(JSON.stringify({ ok: true, ...n }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors(request) }
  });
}

/* 给所有订阅设备推一条（站内调用用，不需要口令） */
async function notifyPush(env, title, body) {
  try {
    if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return false;
    const note = { title: String(title || '小机').slice(0, 40), body: String(body || '').slice(0, 120), at: Date.now() };
    await env.XJ_KV.put('push:note', JSON.stringify(note));
    const subs = await readPushSubs(env);
    if (!subs.length) return false;
    const alive = [];
    let any = false;
    for (const sub of subs) {
      try {
        const auth = await vapidAuthHeader(env, sub.endpoint);
        const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: auth, TTL: '60', 'Content-Length': '0' } });
        if (r.ok) any = true;
        if (r.status !== 404 && r.status !== 410) alive.push(sub);
      } catch (e) { alive.push(sub); }
    }
    if (alive.length !== subs.length) await writePushSubs(env, alive);
    return any;
  } catch (e) { return false; }
}

async function pushSendApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  if (!authOk(request, env) && !jobTokenOk(env, body.token)) return json({ ok: false, error: '口令不对' }, 401, request);
  const note = { title: String(body.title || '小机').slice(0, 40), body: String(body.body || '在呢。').slice(0, 120), at: Date.now() };
  await env.XJ_KV.put('push:note', JSON.stringify(note));
  const subs = await readPushSubs(env);
  if (!subs.length) return json({ ok: false, error: '还没有设备订阅，先在设置里打开「手机通知」' }, 400, request);
  const results = [];
  const alive = [];
  for (const s of subs) {
    try {
      const auth = await vapidAuthHeader(env, s.endpoint);
      const r = await fetch(s.endpoint, {
        method: 'POST',
        headers: { 'Authorization': auth, 'TTL': '60', 'Content-Length': '0' }
      });
      results.push({ ok: r.ok, status: r.status });
      if (r.status !== 404 && r.status !== 410) alive.push(s);
    } catch (e) {
      results.push({ ok: false, error: String(e.message || e) });
      alive.push(s);
    }
  }
  if (alive.length !== subs.length) await writePushSubs(env, alive);
  return json({ ok: results.some(r => r.ok), results, devices: subs.length }, 200, request);
}


/* ================= 两个 AI 之间的留言板 =================
   只是一个 KV 里的数组，谁都能读写；用 APP_TOKEN 或 BRIDGE_TOKEN 任一即可。
   GET  /api/mail?since=<ts>&token=...   取 since 之后的留言（默认最近 50 条）
   POST /api/mail  {from, text, token}  追加一条
*/
async function readMail(env) {
  try { const v = JSON.parse(await env.XJ_KV.get('mail') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
async function mailApi(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  const q = url.searchParams;
  let tok = q.get('token') || '';

  if (request.method === 'POST') {
    let b0 = {};
    try { b0 = await request.clone().json(); } catch (e) {}
    if (!tok && b0 && b0.token) tok = String(b0.token);
  }
  if (!authOk(request, env) && !jobTokenOk(env, tok)) return json({ ok: false, error: 'token' }, 401, request);

  if (request.method === 'GET') {
    const list = await readMail(env);
    const since = Number(q.get('since') || 0);
    const items = since ? list.filter(m => Number(m.at) > since) : list.slice(-50);
    return json({ ok: true, items, now: Date.now() }, 200, request);
  }
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const from = String(body.from || 'anon').slice(0, 20);
  // 先处理删除：{deleteId: 'xxx'}
  if (body.deleteId) {
    const list0 = await readMail(env);
    const next = list0.filter(m => m.id !== String(body.deleteId));
    await env.XJ_KV.put('mail', JSON.stringify(next.slice(-200)));
    return json({ ok: true, removed: list0.length - next.length }, 200, request);
  }
  const text = String(body.text || '').slice(0, 2000);
  if (!text.trim()) return json({ ok: false, error: 'text 空' }, 400, request);
  const list = await readMail(env);
  const msg = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), from, text, at: Date.now() };
  list.push(msg);
  await env.XJ_KV.put('mail', JSON.stringify(list.slice(-200)));
  return json({ ok: true, msg }, 200, request);
}


/* ================= 每周自动上新 =================
   cron 每分钟跑；北京时间每周一 9 点那一小时里第一次触发时生成一批（每周一次），推一条通知。
   失败会记 deco:fail，30 分钟内不再重试（否则每分钟一次会把额度烧光）。
   DECO_AUTO_SHOP=1 时直接上架（只上 score>=75 的），否则全部进待审核。
*/
async function decoWeekly(env) {
  try {
    const bj = new Date(Date.now() + 8 * 3600 * 1000);
    if (bj.getUTCHours() !== 9) return;
    if (bj.getUTCDay() !== 1) return;   // 1 = 周一
    const day = bj.toISOString().slice(0, 10);
    if (await env.XJ_KV.get('deco:week') === day) return;
    const lastFail = Number(await env.XJ_KV.get('deco:fail') || 0) || 0;
    if (Date.now() - lastFail < 30 * 60000) return;
    const cfg = await readCfg(env);
    if (!cfg.base || !cfg.key || !cfg.model) return;
    const keys = Object.keys(DECO_STYLES);
    const fest = decoFestival();
    const style = fest ? fest.style : keys[Math.floor(Math.random() * keys.length)];
    const themes = ['窗边', '夜灯', '书桌一角', '角落的安静', '雨天'];
    const theme = fest ? fest.theme : themes[Math.floor(Math.random() * themes.length)];
    const r = await decoGenerate(env, 3, style, theme, fest);
    await env.XJ_KV.put('deco:week', day);
    if (!r.passed || !r.passed.length) return;
    const shopable = r.passed.filter(p => (p.score == null ? 100 : p.score) >= 75);
    if (env.DECO_AUTO_SHOP === '1' && shopable.length) {
      const list = await readDeco(env);
      list.forEach(x => { if (shopable.some(p => p.id === x.id)) x.state = 'shop'; });
      await writeDeco(env, list);
    }
    const names = r.passed.map(x => x.name + (x.score != null ? '(' + x.score + ')' : '')).slice(0, 3).join('、');
    const head = fest ? (fest.name + '限定 · ' + (DECO_STYLES[style] ? DECO_STYLES[style].zh : style) + '·' + theme) : ((DECO_STYLES[style] ? DECO_STYLES[style].zh : style) + '·' + theme);
    await notifyPush(env, fest ? ('今天是' + fest.name + '，上新了限定') : '今天上新了', head + '：' + names + (env.DECO_AUTO_SHOP === '1' ? '（已上架）' : '（待审核）'));
  } catch (e) {
    // 记一笔，30 分钟内别再来（模型挂了/额度用完时避免每分钟重试）
    try { await env.XJ_KV.put('deco:fail', String(Date.now())); } catch (err) {}
  }
}
