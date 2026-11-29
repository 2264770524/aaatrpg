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
  },
  async fetch(request, env, ctx) {
    pickKey(env);
    const url = new URL(request.url);
    if (url.pathname === '/api/notify') {
      if (request.method === 'OPTIONS') {
        return new Response(null, { headers: cors(request) });
      }
      if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
      let body = {};
      try { body = await request.json(); } catch (e) {}
      const to = body.to;
      if (!to) return json({ ok: false, error: 'no recipient' }, 400, request);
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
    if (url.pathname === '/api/schedule') return scheduleApi(request, env, url);
    if (url.pathname === '/api/seen') return seenApi(request, env);
    if (url.pathname === '/api/cfg') return cfgApi(request, env);
    if (url.pathname === '/api/snapshot') return snapshotApi(request, env);
    if (url.pathname === '/api/brief') return briefApi(request, env);
    if (url.pathname === '/api/ctx') return ctxApi(request);
    if (url.pathname === '/feishu') return feishuApi(request, env, ctx);
    if (url.pathname === '/api/fs') return fsCfgApi(request, env);
    if (url.pathname === '/api/fs-push') return fsPushApi(request, env);
    const res = await env.ASSETS.fetch(request);
    const ct = res.headers.get('content-type') || '';
    if (ct.indexOf('text/html') >= 0) {
      const h = new Headers(res.headers);
      h.set('cache-control', 'no-cache, must-revalidate');
      return new Response(res.body, { status: res.status, headers: h });
    }
    return res;
  },
};

function cors(request) {
  return {
    'access-control-allow-origin': new URL(request.url).origin,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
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
  await env.XJ_KV.put('diary', day);
}


/* ================= 飞书 ================= */
async function readFS(env) {
  try { return JSON.parse(await env.XJ_KV.get('fs') || '{}'); } catch (e) { return {}; }
}
async function readFsLog(env) {
  try { const v = JSON.parse(await env.XJ_KV.get('fslog') || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
async function writeFsLog(env, list) {
  await env.XJ_KV.put('fslog', JSON.stringify(list.slice(-20)));
}

async function fsConfigApi(request, env) {
  if (request.method === 'GET') {
    const fs = await readFS(env);
    return json({ ok: true, configured: !!(fs.appId && fs.appSecret), appId: fs.appId || '', hook: !!fs.webhook }, 200, request);
  }
  if (request.method === 'POST') {
    let body = {};
    try { body = await request.json(); } catch (e) {}
    const old = await readFS(env);
    const next = {
      appId: String(body.appId || old.appId || '').trim(),
      appSecret: String(body.appSecret || old.appSecret || '').trim(),
      verifyToken: String(body.verifyToken || old.verifyToken || '').trim(),
      encryptKey: String(body.encryptKey || old.encryptKey || '').trim(),
      webhook: String(body.webhook || old.webhook || '').trim(),
    };
    await env.XJ_KV.put('fs', JSON.stringify(next));
    if (next.appSecret !== old.appSecret) await env.XJ_KV.delete('fsToken');
    return json({ ok: true }, 200, request);
  }
  return json({ ok: false, error: 'method' }, 405, request);
}

/* 群机器人推送：只发不收，零权限 */
async function fsPushApi(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors(request) });
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405, request);
  const fs = await readFS(env);
  if (!fs.webhook) return json({ ok: false, error: '还没配群机器人 webhook' }, 400, request);
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const text = String(body.text || '').trim();
  if (!text) return json({ ok: false, error: 'empty' }, 400, request);
  try {
    const r = await fetch(fs.webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msg_type: 'text', content: { text } }),
    });
    const t = await r.text();
    return json({ ok: r.ok, resp: t.slice(0, 200) }, r.ok ? 200 : 502, request);
  } catch (e) {
    return json({ ok: false, error: String(e).slice(0, 120) }, 502, request);
  }
}

async function fsToken(env, fs) {
  const cached = await env.XJ_KV.get('fsToken');
  if (cached) return cached;
  if (!fs.appId || !fs.appSecret) return '';
  try {
    const r = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: fs.appId, app_secret: fs.appSecret }),
    });
    const j = await r.json();
    if (j.tenant_access_token) {
      const ttl = Math.max(60, (j.expire || 7200) - 300);
      await env.XJ_KV.put('fsToken', j.tenant_access_token, { expirationTtl: ttl });
      return j.tenant_access_token;
    }
  } catch (e) {}
  return '';
}

async function fsSendText(env, fs, chatId, text) {
  const tk = await fsToken(env, fs);
  if (!tk) return false;
  try {
    const r = await fetch('https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + tk, 'content-type': 'application/json' },
      body: JSON.stringify({ receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text: String(text).slice(0, 3000) }) }),
    });
    return r.ok;
  } catch (e) { return false; }
}

/* 飞书这一路单独一套上下文，不去覆盖网页上传的 snap */
async function composeFeishu(env, text) {
  const cfg = await readCfg(env);
  const snap = await readSnap(env);
  const log = await readFsLog(env);
  if (!cfg.base || !cfg.key || !cfg.model) return '';
  const mem = (snap.mem || []).slice(-12).map(m => '- ' + m).join('\n');
  const webRecent = (snap.recent || []).slice(-4).map(m => (m.role === 'user' ? '我：' : '小机：') + String(m.content || '').slice(0, 60)).join('\n');
  const fsRecent = log.slice(-10).map(m => (m.role === 'user' ? '我：' : '小机：') + String(m.content || '').slice(0, 60)).join('\n');
  const sys = '你是"小机"，一个陪主人聊天的小机器人。说话短、平、淡，不夸张、不说教、不用书面语，不要标题、不要分点、不要署名。'
    + '现在是在飞书里跟我说话，回复要像发微信一样自然，一条别太长。'
    + (cfg.persona ? '\n你的设定：' + cfg.persona : '')
    + (mem ? '\n你记得的事：\n' + mem : '')
    + (webRecent ? '\n刚才在网页那边聊过：\n' + webRecent : '')
    + (fsRecent ? '\n在飞书这边刚聊过：\n' + fsRecent : '')
    + (snap.bal ? '\n你手上还有 ' + Math.round(snap.bal) + ' 贝。' : '')
    + '\n现在是 ' + new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ') + '（北京时间，' + ['日','一','二','三','四','五','六'][new Date(Date.now() + 8 * 3600 * 1000).getUTCDay()] + '）。';
  try {
    const r = await fetch(cfg.base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + cfg.key, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.8,
        max_tokens: 400,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: text }],
      }),
    });
    const j = await r.json();
    let t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!t) return '';
    t = String(t).replace(/\[\[[^\]]+\]\]/g, '')
      .split(/\|\|\|/).map(x => x.trim()).filter(Boolean).slice(0, 2).join('\n');
    return t.slice(0, 400);
  } catch (e) { return ''; }
}

async function feishuHandle(env, ev) {
  const msg = ev.message || {};
  if (!msg.message_id || msg.message_type !== 'text') return;
  let content = {};
  try { content = JSON.parse(msg.content || '{}'); } catch (e) {}
  const raw = String(content.text || '');
  const hadAt = /@_user_\d+|@_all/.test(raw);
  const text = raw.replace(/@_user_\d+/g, '').replace(/@_all/g, '').trim();
  const isGroup = msg.chat_type === 'group';
  if (isGroup && !hadAt) return;          // 群里只有被 @ 才回
  const ask = text || '（只是点了你一下）';
  const reply = await composeFeishu(env, ask);
  if (!reply) return;
  const fs = await readFS(env);
  const okSent = await fsSendText(env, fs, msg.chat_id, reply);
  if (okSent) {
    const log = await readFsLog(env);
    log.push({ role: 'user', content: ask, at: Date.now() });
    log.push({ role: 'assistant', content: reply, at: Date.now() });
    await writeFsLog(env, log);
  }
}

async function feishuApi(request, env, ctx) {
  if (request.method !== 'POST') return new Response('ok');
  let body = {};
  try { body = await request.json(); } catch (e) { return new Response('bad', { status: 400 }); }

  // 1) 配置回调地址时的校验
  if (body.type === 'url_verification') {
    return new Response(JSON.stringify({ challenge: body.challenge }), {
      headers: { 'content-type': 'application/json' },
    });
  }

  const fs = await readFS(env);
  // 2) token 校验（没配就跳过，方便你第一次调通）
  if (fs.verifyToken && body.header && body.header.token && body.header.token !== fs.verifyToken) {
    return new Response('forbidden', { status: 403 });
  }
  // 3) 加密模式的包先不处理（需要在后台选「明文」）
  if (body.encrypt) return new Response('ok');

  // 4) 事件去重
  const eid = (body.header && body.header.event_id) || '';
  if (eid) {
    const seen = await env.XJ_KV.get('fse:' + eid);
    if (seen) return new Response('ok');
    await env.XJ_KV.put('fse:' + eid, '1', { expirationTtl: 600 });
  }

  // 5) 消息事件：立刻回 200，回复走后台
  if (body.header && body.header.event_type === 'im.message.receive_v1' && body.event) {
    ctx.waitUntil(feishuHandle(env, body.event));
  }
  return new Response('ok');
}
