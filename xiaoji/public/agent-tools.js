/* 小机 · 工具库 v2
   把「小机能干的事」从 agent.js 里拆出来，变成一个可注册、可开关、可分级的工具表。
   - 每个工具声明：name / group / tier / desc / parameters / run
   - tier 0 只读、tier 1 本地写、tier 2 对外发送（要确认）、tier 3 高风险（默认关）
   - 别的脚本可以直接 XJTools.register({...}) 往里加工具，不用改 agent.js
   挂到 window.XJTools 上；加载顺序要在 agent.js 之前。 */
(function () {
  'use strict';

  var REG = Object.create(null);
  var ORDER = [];

  /* ---------------- 基础小工具 ---------------- */

  function tryGet(fn, dflt) { try { var v = fn(); return v === undefined ? dflt : v; } catch (e) { return dflt; } }
  function B() { return window.XJBridge || {}; }
  function S() { return tryGet(function () { return settings; }, null) || tryGet(function () { return JSON.parse(localStorage.getItem('xj_settings') || '{}'); }, {}); }
  function LSget(k, d) { try { var v = localStorage.getItem('xj_' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function LSset(k, v) { try { localStorage.setItem('xj_' + k, JSON.stringify(v)); return true; } catch (e) { return false; } }

  function clip(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s; }
  function todayStr(d) {
    var x = d || new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate());
  }
  function sumBy(list, key) {
    var o = {};
    list.forEach(function (x) { o[x[key]] = (o[x[key]] || 0) + Number(x.amount || 0); });
    return o;
  }
  function round2(n) { return Math.round(Number(n) * 100) / 100; }

  async function api(path, opt) {
    opt = opt || {};
    var r = await fetch(path, {
      method: opt.method || (opt.body ? 'POST' : 'GET'),
      headers: (function () {
        var h = { 'Content-Type': 'application/json' };
        try { var tok = String((S() || {}).appToken || '').trim(); if (tok) h['x-xj-key'] = tok; } catch (e) {}
        return h;
      })(),
      body: opt.body ? JSON.stringify(opt.body) : undefined
    });
    var j = {};
    try { j = await r.json(); } catch (e) {}
    if (!r.ok || j.ok === false) throw new Error((j && (j.error || j.err)) || ('HTTP ' + r.status));
    return j;
  }

  /* ---------------- 确认与开关 ---------------- */

  // 本页面里「这次会话一律允许」的临时放行，不落盘
  var sessionTrust = Object.create(null);

  function trustMap() {
    var s = S();
    if (!s.agentTrust || typeof s.agentTrust !== 'object') s.agentTrust = {};
    return s.agentTrust;
  }
  function persistTrust(name, on) {
    var s = S();
    s.agentTrust = trustMap();
    if (on) s.agentTrust[name] = true; else delete s.agentTrust[name];
    try { if (typeof saveAll === 'function') saveAll(); else localStorage.setItem('xj_settings', JSON.stringify(s)); } catch (e) {}
    try { localStorage.setItem('xj_settings', JSON.stringify(s)); } catch (e) {}
  }

  function confirmBox(text) {
    return new Promise(function (resolve) {
      var bridge = B();
      if (typeof bridge.confirmTool === 'function') {
        try { var r = bridge.confirmTool(text); if (r && typeof r.then === 'function') return r.then(resolve, function () { resolve(false); }); return resolve(!!r); } catch (e) {}
      }
      try { resolve(window.confirm(text)); } catch (e) { resolve(false); }
    });
  }

  function enabledMap() {
    var s = S();
    if (!s.agentTools || typeof s.agentTools !== 'object') s.agentTools = {};
    return s.agentTools;
  }
  function isOn(t) {
    var m = enabledMap();
    if (typeof m[t.name] === 'boolean') return m[t.name];
    return t.tier <= 2;              // tier 3 默认关，其余默认开
  }

  /* ---------------- 注册 ---------------- */

  function P(props, required) {
    return { type: 'object', properties: props || {}, required: required || [] };
  }
  function S_(desc, en) { return { type: 'string', description: desc, enum: en }; }

  function register(t) {
    if (!t || !t.name) throw new Error('工具必须有 name');
    if (REG[t.name]) throw new Error('工具重名：' + t.name);
    t.tier = Number(t.tier || 0);
    t.group = t.group || '其他';
    t.run = t.run || function () { return { ok: true }; };
    REG[t.name] = t;
    ORDER.push(t.name);
    return t;
  }

  function defs(opt) {
    opt = opt || {};
    var out = [];
    ORDER.forEach(function (n) {
      var t = REG[n];
      if (!t) return;
      if (opt.enabledOnly && !isOn(t)) return;
      if (opt.groups && opt.groups.indexOf(t.group) < 0) return;
      if (t.tier > (opt.maxTier == null ? 3 : opt.maxTier)) return;
      out.push({
        type: 'function',
        function: { name: t.name, description: t.desc, parameters: t.parameters || P({}, []) }
      });
    });
    return out;
  }

  async function run(name, args, ctx) {
    var t = REG[name];
    if (!t) return { ok: false, err: '没有这个工具：' + name };
    if (ctx && ctx.readOnly && t.tier > 0) return { ok: false, err: '现在是私密会话，不能改任何东西，这个动作没执行' };
    if (!isOn(t)) return { ok: false, err: '工具 ' + name + ' 被关掉了，别假装做过' };
    if (t.tier >= 2 && !trustMap()[name] && !sessionTrust[name]) {
      var text = typeof t.confirmText === 'function' ? t.confirmText(args || {}) : ('小机要用「' + (t.label || t.name) + '」：' + clip(JSON.stringify(args || {}), 160) + '\n\n允许这一次吗？');
      var ok = await confirmBox(text);
      if (!ok) return { ok: false, err: '主人没有确认，这个动作没执行。要如实说没做。' };
    }
    try {
      var out = await t.run(args || {}, ctx || {});
      if (out === undefined) return { ok: true };
      if (out && typeof out === 'object' && out.ok === undefined) out.ok = true;
      return out;
    } catch (e) {
      return { ok: false, err: String(e && e.message || e) };
    }
  }

  /* ================= 账本 ================= */

  register({
    name: 'query_ledger', group: '账本', tier: 0,
    label: '查账', desc: '查账。返回某段时间的总额、分类占比和最近几笔明细。用户问花销、花了多少、哪类花得多时用。',
    parameters: P({
      range: S_('时间范围', ['today', 'week', 'month', 'all']),
      cat: { type: 'string', description: '可选，只看某一分类：吃饭/零食饮料/娱乐/交通/购物/其他' }
    }, ['range']),
    run: function (a) {
      var range = a.range || 'week';
      var all = B().ledger() || [];
      var today = B().today ? B().today() : todayStr();
      var since = null;
      if (range === 'today') since = today;
      else if (range === 'week') { var d = new Date(); d.setDate(d.getDate() - 6); since = B().today ? B().today(d) : todayStr(d); }
      else if (range === 'month') since = today.slice(0, 7);
      var list = all.filter(function (l) {
        if (!since) return true;
        return range === 'month' ? String(l.date).startsWith(since) : String(l.date) >= since;
      });
      if (a.cat) list = list.filter(function (l) { return l.cat === a.cat; });
      if (!list.length) return { ok: false, err: '这段时间没有记账记录' };
      var total = list.reduce(function (x, y) { return x + Number(y.amount || 0); }, 0);
      var by = sumBy(list, 'cat');
      return {
        ok: true, range: range, count: list.length, total: round2(total),
        byCat: Object.keys(by).map(function (k) { return k + ' ' + round2(by[k]); }).join('、'),
        recent: list.slice(-8).map(function (l) {
          return String(l.date).slice(5) + ' ' + l.cat + ' ' + l.amount + ' 元' + (l.note ? '(' + l.note + ')' : '');
        }).join('；')
      };
    }
  });

  register({
    name: 'add_ledger', group: '账本', tier: 1,
    label: '记账',
    desc: '记一笔或多笔账。一句话里说了好几样东西、各自有价钱时，用 items 拆成多条一次记完，不要只记第一样；只给了一个总金额就记一条。金额单位是元："两块五"=2.5，"两分钱"=0.02，"三毛"=0.3。',
    parameters: P({
      amount: { type: 'number', description: '合计金额（元）。只有一笔时用它；多笔时填这几种的总额' },
      cat: S_('分类', ['吃饭', '零食饮料', '娱乐', '交通', '购物', '其他']),
      note: { type: 'string', description: '备注，20 字以内' },
      items: {
        type: 'array',
        description: '要拆成多笔时放这里，每样东西一条；只有一笔就不用填',
        items: P({
          amount: { type: 'number', description: '这一笔的金额，单位元' },
          cat: S_('分类', ['吃饭', '零食饮料', '娱乐', '交通', '购物', '其他']),
          note: { type: 'string', description: '这一笔买了什么，20 字以内' }
        }, ['amount'])
      }
    }, []),
    run: function (a) {
      var list = (Array.isArray(a.items) && a.items.length)
        ? a.items
        : (a.amount != null && a.amount !== '' ? [{ amount: a.amount, cat: a.cat, note: a.note }] : []);
      if (!list.length) return { ok: false, err: '没给金额' };
      if (!B().addLedger) return { ok: false, err: '页面没提供记账接口' };
      var done = [], bad = [];
      for (var i = 0; i < list.length; i++) {
        var it = list[i] || {};
        var amt = round2(it.amount);
        if (!(amt > 0)) { bad.push('第' + (i + 1) + '笔金额不对'); continue; }
        var cat = B().normCat ? B().normCat(it.cat || a.cat, it.note || a.note) : (it.cat || a.cat || '其他');
        var note = String(it.note || a.note || '').slice(0, 20);
        if (B().addLedger(amt, cat, note)) done.push({ amount: amt, cat: cat, note: note });
        else bad.push('第' + (i + 1) + '笔超出范围');
      }
      if (!done.length) return { ok: false, err: bad.join('；') || '没记上' };
      return { ok: true, count: done.length, items: done, bad: bad.length ? bad : undefined };
    }
  });

  register({
    name: 'fix_ledger', group: '账本', tier: 1,
    label: '改账', desc: '改某笔已经记过的账。先用 query_ledger 找到那条。',
    parameters: P({
      find: { type: 'string', description: '定位那笔：备注里的词，或原来的金额' },
      amount: { type: 'number', description: '改成多少钱，不变不填' },
      cat: { type: 'string', description: '改成什么分类，不变不填' },
      note: { type: 'string', description: '改成什么备注，不变不填' }
    }, ['find']),
    run: function (a) {
      var patch = {};
      if (a.amount !== undefined && a.amount !== null && a.amount !== '') {
        var na = round2(a.amount);
        if (!(na > 0)) return { ok: false, err: '新金额不对' };
        patch.amount = na;
      }
      if (a.cat) patch.cat = B().normCat ? B().normCat(a.cat, a.find) : a.cat;
      if (a.note) patch.note = String(a.note).slice(0, 20);
      if (!Object.keys(patch).length) return { ok: false, err: '没说要改成什么' };
      return B().fixLedger ? B().fixLedger(a.find, patch) : { ok: false, err: '页面没提供改账接口' };
    }
  });

  register({
    name: 'del_ledger', group: '账本', tier: 1,
    label: '删账', desc: '删掉某笔已经记过的账。',
    parameters: P({ find: { type: 'string', description: '定位那笔：备注里的词，或金额' } }, ['find']),
    run: function (a) { return B().delLedger ? B().delLedger(a.find) : { ok: false, err: '页面没提供删账接口' }; }
  });

  /* ================= 饮食 ================= */

  register({
    name: 'query_diet', group: '饮食', tier: 0,
    label: '查饮食', desc: '查最近吃了什么。用户问“今天吃了什么”“这几天吃得怎么样”时用。',
    parameters: P({ days: { type: 'number', description: '查最近几天，默认 7' } }, []),
    run: function (a) {
      var days = Math.max(1, Math.min(60, Number(a.days) || 7));
      var log = B().diet() || [];
      var d = new Date(); d.setDate(d.getDate() - (days - 1));
      var from = B().today ? B().today(d) : todayStr(d);
      var rows = log.filter(function (x) { return String(x.date) >= from; });
      if (!rows.length) return { ok: false, err: '这几天没有饮食记录' };
      return {
        ok: true, days: days, count: rows.length,
        list: rows.slice(-16).map(function (x) { return String(x.date).slice(5) + ' ' + x.meal + ' ' + x.text; }).join('；')
      };
    }
  });

  register({
    name: 'add_diet', group: '饮食', tier: 1,
    label: '记饮食', desc: '记一条饮食。用户让你记吃了什么时用。',
    parameters: P({
      meal: S_('哪一顿', ['早', '午饭', '晚饭', '加餐']),
      text: { type: 'string', description: '吃了什么，10 字左右' }
    }, ['meal', 'text']),
    run: function (a) {
      var txt = String(a.text || '').trim().slice(0, 40);
      if (!txt) return { ok: false, err: '没写吃了什么' };
      if (!B().addDiet) return { ok: false, err: '页面没提供记饮食接口' };
      B().addDiet(String(a.meal || '加餐'), txt);
      return { ok: true, meal: a.meal, text: txt };
    }
  });

  register({
    name: 'fix_diet', group: '饮食', tier: 1, label: '改饮食', desc: '改某条已经记过的饮食。',
    parameters: P({
      find: { type: 'string', description: '定位那条：吃的东西里的词' },
      text: { type: 'string', description: '改成吃了什么' },
      meal: { type: 'string', description: '改成哪一顿' }
    }, ['find']),
    run: function (a) {
      var dp = {};
      if (a.text) dp.text = String(a.text).trim().slice(0, 40);
      if (a.meal) dp.meal = String(a.meal).trim().slice(0, 6);
      if (!Object.keys(dp).length) return { ok: false, err: '没说要改成什么' };
      return B().fixDiet ? B().fixDiet(a.find, dp) : { ok: false, err: '页面没提供改饮食接口' };
    }
  });

  register({
    name: 'del_diet', group: '饮食', tier: 1, label: '删饮食', desc: '删掉某条已经记过的饮食。',
    parameters: P({ find: { type: 'string', description: '定位那条：吃的东西里的词' } }, ['find']),
    run: function (a) { return B().delDiet ? B().delDiet(a.find) : { ok: false, err: '页面没提供删饮食接口' }; }
  });

  /* ================= 记忆 ================= */

  function memList() { return B().memories() || []; }

  register({
    name: 'search_memory', group: '记忆', tier: 0, label: '查记忆',
    desc: '在长期记忆里搜。问“我以前说过什么”“我喜欢什么”这类时先用它，别靠猜。',
    parameters: P({ q: { type: 'string', description: '要搜的关键词或一句话' } }, ['q']),
    run: function (a) {
      var q = String(a.q || '').trim();
      if (!q) return { ok: false, err: '没给关键词' };
      var hits = memList().filter(function (m) {
        if (!m.text) return false;
        return B().overlap ? B().overlap(m.text + ' ' + (m.topic || ''), q) > 0 : String(m.text).indexOf(q) >= 0;
      }).slice(0, 8);
      if (!hits.length) return { ok: false, err: '记忆里没搜到相关的事' };
      return { ok: true, found: hits.map(function (m) { return '[' + (m.topic || '其他') + '] ' + m.text; }).join('；') };
    }
  });

  register({
    name: 'remember', group: '记忆', tier: 1, label: '记事',
    desc: '把主人说的一件值得记住的事写进长期记忆（喜好、约定、近况、重要日期）。',
    parameters: P({
      text: { type: 'string', description: '一条完整的话，第三人称记，别超过 60 字' },
      topic: S_('归类', ['偏好', '生活', '工作', '健康', '关系', '约定', '其他'])
    }, ['text']),
    run: function (a) {
      var txt = String(a.text || '').trim().slice(0, 120);
      if (!txt) return { ok: false, err: '没写要记什么' };
      var item = { id: 'm' + Date.now().toString(36), text: txt, topic: a.topic || '其他', at: new Date().toISOString(), origin: 'agent' };
      try {
        if (typeof memories !== 'undefined' && Array.isArray(memories)) {
          memories.push(item);
          if (typeof capMemories === 'function') capMemories();
          if (typeof saveAll === 'function') saveAll();
          if (typeof renderMemories === 'function') renderMemories();
          return { ok: true, added: txt };
        }
      } catch (e) {}
      var list = LSget('memories', []);
      if (!Array.isArray(list)) list = [];
      list.push(item);
      LSset('memories', list.slice(-80));
      return { ok: true, added: txt, saved: 'local' };
    }
  });

  register({
    name: 'fix_memory', group: '记忆', tier: 1, label: '改记忆',
    desc: '改一条记错的记忆。先把用户说的那条搜出来，再用这个改。',
    parameters: P({ find: { type: 'string', description: '要改的那条记忆里的原文片段' }, to: { type: 'string', description: '改成什么，完整一句话' } }, ['find', 'to']),
    run: function (a) { return B().memFix ? B().memFix(a.find, a.to) : { ok: false, err: '页面没提供改记忆的接口' }; }
  });

  register({
    name: 'forget_memory', group: '记忆', tier: 1, label: '忘掉',
    desc: '删掉一条不该记的记忆。',
    parameters: P({ find: { type: 'string', description: '要删的那条记忆里的原文片段' } }, ['find']),
    run: function (a) { return B().memForget ? B().memForget(a.find) : { ok: false, err: '页面没提供删记忆的接口' }; }
  });

  /* ================= 环境与状态 ================= */

  register({
    name: 'get_context', group: '环境', tier: 0, label: '看现场',
    desc: '一次拿到现在的完整现场：时间、天气、余额、情绪值、记忆条数、今天的账、书架书名。不确定现在什么情况时先调它。',
    parameters: P({}, []),
    run: function () {
      var b = B();
      var s = S();
      var now = new Date();
      var led = (b.ledger && b.ledger()) || [];
      var t = b.today ? b.today() : todayStr();
      var todayLed = led.filter(function (l) { return String(l.date) === t; });
      var books = tryGet(function () { return (window.BookStore ? window.BookStore.all() : []).map(function (x) { return x.title; }); }, []);
      return {
        ok: true,
        now: now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate() + ' ' + now.getHours() + ':' + ('0' + now.getMinutes()).slice(-2),
        weekday: ['日', '一', '二', '三', '四', '五', '六'][now.getDay()],
        weather: (b.weather && b.weather()) || '没取到',
        balance: tryGet(function () { return s.botBal; }, ''),
        wallet: LSget('wallet', 0),
        mood: tryGet(function () { return s.mood; }, {}),
        memories: memList().length,
        todaySpend: round2(todayLed.reduce(function (x, y) { return x + Number(y.amount || 0); }, 0)),
        todayCount: todayLed.length,
        books: books.slice(0, 8),
        agentMode: s.agentMode === true
      };
    }
  });

  register({
    name: 'get_weather', group: '环境', tier: 0, label: '查天气',
    desc: '拿今天当地的天气。用户问天气、出门、带不带伞、穿什么时用。',
    parameters: P({}, []),
    run: function () {
      var w = B().weather ? B().weather() : '';
      if (!w) return { ok: false, err: '天气没取到' };
      return { ok: true, weather: w, date: B().today ? B().today() : todayStr() };
    }
  });

  register({
    name: 'set_mood', group: '环境', tier: 1, label: '调情绪',
    desc: '调整小机自己的情绪值（暖度/精力，0~100）。心情被主人影响、聊了很久、被凶了或被哄了时用，改完照常说话。',
    parameters: P({
      warm: { type: 'number', description: '暖度 0~100' },
      energy: { type: 'number', description: '精力 0~100' }
    }, []),
    run: function (a) {
      var s = S();
      // 先按页面原来的规则衰减一遍，再在衰减后的基线上改，避免把「回落到中间值」重置掉
      var raw = Object.assign({ warm: 52, energy: 55, at: 0 }, s.mood || {});
      var hrs = raw.at ? Math.max(0, (Date.now() - raw.at) / 3600000) : 0;
      var k = Math.min(0.6, hrs / 24);
      var warm = raw.warm + (50 - raw.warm) * k;
      var energy = raw.energy + (50 - raw.energy) * k;
      if (typeof a.warm === 'number') warm = a.warm;
      if (typeof a.energy === 'number') energy = a.energy;
      var m = {
        warm: Math.max(25, Math.min(75, warm)),
        energy: Math.max(25, Math.min(75, energy)),
        at: Date.now()
      };
      s.mood = m;
      try { if (typeof saveAll === 'function') saveAll(); } catch (e) {}
      try { localStorage.setItem('xj_settings', JSON.stringify(s)); } catch (e) {}
      try { if (typeof renderMood === 'function') renderMood(); } catch (e) {}
      return { ok: true, mood: m };
    }
  });

  register({
    name: 'device_info', group: '环境', tier: 0, label: '看设备',
    desc: '看主人现在用什么设备、屏幕多大、网络怎么样、是不是在省电。写长回复或决定要不要发语音前可以看一眼。',
    parameters: P({}, []),
    run: async function () {
      var out = {
        ua: navigator.userAgent,
        screen: screen.width + 'x' + screen.height,
        dpr: window.devicePixelRatio,
        lang: navigator.language,
        online: navigator.onLine,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone
      };
      try {
        if (navigator.connection) out.net = { type: navigator.connection.effectiveType, down: navigator.connection.downlink };
      } catch (e) {}
      try {
        if (navigator.getBattery) { var b = await navigator.getBattery(); out.battery = Math.round(b.level * 100) + '%' + (b.charging ? '(充电中)' : ''); }
      } catch (e) {}
      return { ok: true, ...out };
    }
  });

  /* ================= 书架 ================= */

  register({
    name: 'list_books', group: '书架', tier: 0, label: '看书架',
    desc: '列出书架上的书和章数。',
    parameters: P({}, []),
    run: function () {
      var bs = tryGet(function () { return window.BookStore.all(); }, []);
      if (!bs.length) return { ok: false, err: '书架是空的' };
      return {
        ok: true,
        books: bs.map(function (b) { return b.title + '（' + (b.chapters ? b.chapters.length : b.n || 0) + ' 章，id=' + b.id + '）'; })
      };
    }
  });

  register({
    name: 'read_book', group: '书架', tier: 0, label: '读书',
    desc: '读书架上一本书的某一章（最多返回 1200 字）。用户问书里写了什么、要你念一段、要你接着讲时用。',
    parameters: P({
      id: { type: 'string', description: '书的 id 或书名里的几个字' },
      chapter: { type: 'number', description: '第几章，从 1 开始，默认 1' },
      len: { type: 'number', description: '最多返回多少字，默认 800，上限 1200' }
    }, ['id']),
    run: async function (a) {
      var bs = tryGet(function () { return window.BookStore.all(); }, []);
      var key = String(a.id || '');
      var b = bs.find(function (x) { return x.id === key; }) || bs.find(function (x) { return String(x.title || '').indexOf(key) >= 0; });
      if (!b) return { ok: false, err: '书架上没有这本书，先用 list_books 看一眼' };
      var full = await window.BookStore.get(b.id);
      if (!full || !full.chapters || !full.chapters.length) return { ok: false, err: '这本书没读到内容' };
      var n = Math.max(1, Math.min(full.chapters.length, Number(a.chapter) || 1));
      var ch = full.chapters[n - 1];
      var len = Math.max(100, Math.min(1200, Number(a.len) || 800));
      return { ok: true, title: full.title, chapter: n, of: full.chapters.length, name: ch.t, text: clip(String(ch.c || ch.text || '').replace(/\s+/g, ' '), len) };
    }
  });

  /* ================= 待办（本地） ================= */

  function todoList() { var l = LSget('todo', []); return Array.isArray(l) ? l : []; }
  function todoSave(l) { LSset('todo', l.slice(-200)); }

  register({
    name: 'todo_add', group: '待办', tier: 1, label: '加待办',
    desc: '记一条待办。用户说“提醒我做某事”“别忘了…”时用。',
    parameters: P({
      text: { type: 'string', description: '要做什么，20 字以内' },
      due: { type: 'string', description: '可选，什么时候做，比如 2026-12-01 或 明天' }
    }, ['text']),
    run: function (a) {
      var t = String(a.text || '').trim().slice(0, 40);
      if (!t) return { ok: false, err: '没写要做什么' };
      var l = todoList();
      l.push({ id: 't' + Date.now().toString(36), text: t, due: a.due || '', done: false, at: Date.now() });
      todoSave(l);
      return { ok: true, total: l.filter(function (x) { return !x.done; }).length };
    }
  });

  register({
    name: 'todo_list', group: '待办', tier: 0, label: '看待办',
    desc: '看待办清单。',
    parameters: P({ include_done: { type: 'boolean', description: '要不要连做完的一起看' } }, []),
    run: function (a) {
      var l = todoList().filter(function (x) { return a.include_done || !x.done; });
      if (!l.length) return { ok: true, list: '没有待办' };
      return { ok: true, list: l.map(function (x, i) { return (i + 1) + '. ' + x.text + (x.due ? '（' + x.due + '）' : '') + (x.done ? ' ✔' : ''); }).join('\n') };
    }
  });

  register({
    name: 'todo_done', group: '待办', tier: 1, label: '勾待办',
    desc: '把某条待办标记为做完。',
    parameters: P({ find: { type: 'string', description: '待办里的词' } }, ['find']),
    run: function (a) {
      var q = String(a.find || '');
      var l = todoList();
      var hit = l.filter(function (x) { return !x.done && String(x.text).indexOf(q) >= 0; })[0];
      if (!hit) return { ok: false, err: '没找到这条待办' };
      hit.done = true;
      todoSave(l);
      return { ok: true, done: hit.text };
    }
  });

  /* ================= 联网（走 Worker 代理，绕开跨域） ================= */

  register({
    name: 'web_search', group: '联网', tier: 1, label: '联网搜',
    desc: '真的上网搜一次，返回标题+链接+摘要。用户问新闻、价格、天气以外的事实、需要最新信息时用。',
    parameters: P({
      q: { type: 'string', description: '搜索词' },
      n: { type: 'number', description: '要几条，默认 5，最多 8' }
    }, ['q']),
    run: async function (a) {
      var j = await api('/api/search?q=' + encodeURIComponent(String(a.q || '').slice(0, 80)) + '&n=' + Math.max(1, Math.min(8, Number(a.n) || 5)));
      if (!j.results || !j.results.length) return { ok: false, err: '没搜到结果' };
      return { ok: true, results: j.results.map(function (r) { return '· ' + r.title + '\n  ' + r.url + '\n  ' + clip(r.snippet || '', 160); }).join('\n') };
    }
  });

  register({
    name: 'read_url', group: '联网', tier: 1, label: '读网页',
    desc: '打开一个网址，把正文抓回来（去掉标签，最多 4000 字）。搜到链接后要细看时用。',
    parameters: P({ url: { type: 'string', description: '完整 http(s) 网址' } }, ['url']),
    run: async function (a) {
      var j = await api('/api/proxy?url=' + encodeURIComponent(a.url) + '&type=text&max=4000');
      if (!j.text) return { ok: false, err: '页面没抓到内容' };
      return { ok: true, url: a.url, text: j.text };
    }
  });

  register({
    name: 'http_request', group: '联网', tier: 3, label: '发请求',
    desc: '发一个任意 HTTP 请求（GET/POST/PUT/DELETE），走服务器代理。要对接别的接口、上报数据、调 webhook 时用。',
    parameters: P({
      url: { type: 'string', description: '完整网址' },
      method: S_('方法', ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
      headers: { type: 'object', description: '请求头对象' },
      body: { type: 'string', description: '请求体，字符串' }
    }, ['url']),
    confirmText: function (a) {
      return '小机要发一个 ' + (a.method || 'GET') + ' 请求到：\n' + a.url + '\n\n允许吗？';
    },
    run: async function (a) {
      var j = await api('/api/proxy', { body: { url: a.url, method: a.method || 'GET', headers: a.headers || {}, body: a.body || '' } });
      return { ok: true, status: j.status, text: clip(String(j.text || ''), 2000) };
    }
  });

  /* ================= 发送（都要确认） ================= */

  register({
    name: 'send_mail', group: '发送', tier: 2, label: '发邮件',
    desc: '给主人发一封邮件。用户让你写总结、写清单、写提醒并发邮件时才用。系统会弹确认框。',
    parameters: P({
      subject: { type: 'string', description: '标题，10 字以内' },
      body: { type: 'string', description: '正文，纯文本' }
    }, ['subject', 'body']),
    confirmText: function (a) { return '小机想给你发一封邮件。\n\n标题：' + (a.subject || '小机') + '\n\n点确定就真的发出去。'; },
    run: async function (a) {
      if (!B().mail) return { ok: false, err: '页面没提供发信接口' };
      await B().mail(String(a.subject || '小机'), String(a.body || ''));
      return { ok: true, sent: true };
    }
  });

  register({
    name: 'schedule_reminder', group: '发送', tier: 2, label: '定时提醒',
    desc: '定一个到点发邮件提醒的任务（服务器定时器，关掉网页也会发）。',
    parameters: P({
      in_minutes: { type: 'number', description: '多少分钟后提醒' },
      at: { type: 'string', description: '也可以指定时间 2026-12-01 20:30' },
      subject: { type: 'string', description: '标题' },
      text: { type: 'string', description: '提醒内容' }
    }, ['subject', 'text']),
    confirmText: function (a) { return '要定一条提醒：\n' + (a.subject || '') + '\n' + clip(a.text, 160) + '\n\n' + (a.in_minutes ? a.in_minutes + ' 分钟后发邮件' : '时间 ' + (a.at || '?') ) + '\n\n允许吗？'; },
    run: async function (a) {
      var s = S();
      var to = s.mailTo || '';
      if (!to) return { ok: false, err: '设置里没填收信邮箱' };
      var at;
      if (a.at) at = new Date(String(a.at).replace(' ', 'T')).getTime();
      else at = Date.now() + Math.max(1, Number(a.in_minutes) || 10) * 60000;
      if (!at || isNaN(at)) return { ok: false, err: '时间看不懂' };
      await api('/api/schedule', { body: { at: at, to: to, subject: a.subject || '小机', text: a.text || '', auto: false } });
      return { ok: true, at: new Date(at).toLocaleString('zh-CN') };
    }
  });

  register({
    name: 'list_reminders', group: '发送', tier: 0, label: '看提醒',
    desc: '看还有哪些定时提醒排队。',
    parameters: P({}, []),
    run: async function () {
      var j = await api('/api/schedule');
      var items = j.items || [];
      if (!items.length) return { ok: true, list: '没有排队的提醒' };
      return { ok: true, list: items.map(function (x) { return new Date(x.at).toLocaleString('zh-CN') + ' · ' + (x.subject || '') ; }).join('\n') };
    }
  });

  /* ================= 设备权限（浏览器给的） ================= */

  register({
    name: 'notify', group: '设备', tier: 1, label: '弹通知',
    desc: '在手机上弹一条系统通知（网页关着也能弹，需要授权过）。',
    parameters: P({ title: { type: 'string', description: '标题' }, body: { type: 'string', description: '正文' } }, ['title', 'body']),
    run: async function (a) {
      if (!('Notification' in window)) return { ok: false, err: '这个浏览器不支持通知' };
      var perm = Notification.permission;
      if (perm === 'default') perm = await Notification.requestPermission();
      if (perm !== 'granted') return { ok: false, err: '没给通知权限' };
      new Notification(String(a.title || '小机'), { body: String(a.body || ''), tag: 'xj-' + Date.now() });
      return { ok: true };
    }
  });

  register({
    name: 'push_note', group: '设备', tier: 1, label: '推通知',
    desc: '给主人手机推一条系统通知（关掉网页也能收到，需要在设置里开过「手机通知」）。适合「到点了」「我想到一件事」这种一句话提醒。',
    parameters: P({
      title: { type: 'string', description: '标题，10 字以内' },
      body: { type: 'string', description: '正文，40 字以内' }
    }, ['title', 'body']),
    run: async function (a) {
      var j = await api('/api/push/send', { body: { title: String(a.title || '小机'), body: String(a.body || '') } });
      if (!j.ok) return { ok: false, err: '没推出去：' + (j.error || '未知原因') };
      return { ok: true, devices: j.devices || 0 };
    }
  });

  register({
    name: 'speak', group: '设备', tier: 1, label: '说话',
    desc: '用系统语音把一句话念出来（主人戴耳机、不方便看屏幕时用）。',
    parameters: P({ text: { type: 'string', description: '要念的话，80 字以内' } }, ['text']),
    run: function (a) {
      var t = String(a.text || '').slice(0, 200);
      if (!t) return { ok: false, err: '没有内容' };
      if (!('speechSynthesis' in window)) return { ok: false, err: '浏览器不支持朗读' };
      try { speechSynthesis.cancel(); } catch (e) {}
      var u = new SpeechSynthesisUtterance(t);
      u.lang = 'zh-CN'; u.rate = 1.02; u.pitch = 1.06;
      speechSynthesis.speak(u);
      return { ok: true, spoken: t };
    }
  });

  register({
    name: 'clipboard', group: '设备', tier: 2, label: '剪贴板',
    desc: '读或写系统剪贴板。action=get 读主人刚复制的东西，action=set 把内容放进剪贴板。',
    parameters: P({
      action: S_('动作', ['get', 'set']),
      text: { type: 'string', description: 'action=set 时写什么' }
    }, ['action']),
    confirmText: function (a) { return a.action === 'get' ? '小机想读一下你现在的剪贴板内容，允许吗？' : '小机想把这段放进你的剪贴板：\n' + clip(a.text, 120) + '\n\n允许吗？'; },
    run: async function (a) {
      if (a.action === 'set') {
        if (!navigator.clipboard || !navigator.clipboard.writeText) return { ok: false, err: '这个浏览器不让写剪贴板' };
        await navigator.clipboard.writeText(String(a.text || ''));
        return { ok: true };
      }
      // 1) 发送时借手势读到的缓存
      var c0 = window.__xjClip;
      if (c0 && c0.text && Date.now() - c0.at < 120000) {
        return { ok: true, text: clip(c0.text, 3000), length: String(c0.text).length, source: 'cache' };
      }
      // 2) 现场读
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        return { ok: false, err: '浏览器没有剪贴板 API（需要 https + 前台页面）' };
      }
      var t = '', errName = '';
      try { t = await navigator.clipboard.readText(); }
      catch (e) { errName = String((e && e.name) || e); }
      if (!t && !errName) {
        // 3) 有些 WebView 只能靠 execCommand 兜底
        try {
          var ta = document.createElement('textarea');
          ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.focus();
          document.execCommand('paste');
          t = ta.value || '';
          ta.remove();
        } catch (e) {}
      }
      var len = String(t || '').length;
      if (!t) {
        return {
          ok: false,
          err: (errName ? '读剪贴板被拒（' + errName + '）' : '读到的内容是空的'),
          length: 0,
          hint: '可能原因：剪贴板里是图片不是文字、内容来自别的 App 被系统挡了、或浏览器没给权限。让主人直接把文字粘到输入框发过来'
        };
      }
      return { ok: true, text: clip(t, 3000), length: len, source: 'live' };
    }
  });

  register({
    name: 'get_location', group: '设备', tier: 2, label: '定位',
    desc: '拿一次当前的粗略位置（城市/街区级别），用来算路程、找附近、配合天气。',
    parameters: P({}, []),
    confirmText: function () { return '小机想拿一次你的位置（大致到街区），允许吗？'; },
    run: function () {
      return new Promise(function (resolve) {
        if (!navigator.geolocation) return resolve({ ok: false, err: '浏览器不支持定位' });
        navigator.geolocation.getCurrentPosition(function (p) {
          resolve({ ok: true, lat: Number(p.coords.latitude.toFixed(4)), lng: Number(p.coords.longitude.toFixed(4)), acc: Math.round(p.coords.accuracy) + 'm' });
        }, function (e) { resolve({ ok: false, err: '定位失败：' + (e.message || e.code) }); }, { timeout: 8000, maximumAge: 600000 });
      });
    }
  });

  register({
    name: 'open_url', group: '设备', tier: 2, label: '开网页',
    desc: '在浏览器里打开一个网址给主人看。',
    parameters: P({ url: { type: 'string', description: '网址' } }, ['url']),
    confirmText: function (a) { return '要让浏览器打开这个地址吗？\n' + a.url; },
    run: function (a) {
      var u = String(a.url || '');
      if (!/^https?:\/\//i.test(u)) return { ok: false, err: '只支持 http(s)' };
      window.open(u, '_blank', 'noopener');
      return { ok: true };
    }
  });

  register({
    name: 'share', group: '设备', tier: 2, label: '分享',
    desc: '调系统分享面板，把一段文字发到别的 App。',
    parameters: P({ text: { type: 'string', description: '要分享的内容' } }, ['text']),
    confirmText: function (a) { return '要调系统分享，把这段发出去？\n' + clip(a.text, 120); },
    run: async function (a) {
      if (!navigator.share) return { ok: false, err: '这个浏览器没有分享面板' };
      await navigator.share({ text: String(a.text || '') });
      return { ok: true };
    }
  });

  register({
    name: 'export_data', group: '设备', tier: 1, label: '导出',
    desc: '把本机数据（账本/饮食/记忆/设置，不含 Key）打包成 JSON 下载一份。',
    parameters: P({ what: S_('导什么', ['all', 'ledger', 'diet', 'memory', 'settings']) }, []),
    run: function (a) {
      var what = a.what || 'all';
      var dump = {};
      if (what === 'all' || what === 'ledger') dump.ledger = B().ledger ? B().ledger() : LSget('ledger', []);
      if (what === 'all' || what === 'diet') dump.diet = B().diet ? B().diet() : LSget('diet', []);
      if (what === 'all' || what === 'memory') dump.memory = memList();
      if (what === 'all' || what === 'settings') { var s = Object.assign({}, S()); delete s.key; delete s.imgKey; delete s.agentTrust; dump.settings = s; }
      dump.exportedAt = new Date().toISOString();
      var blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
      var a2 = document.createElement('a');
      a2.href = URL.createObjectURL(blob);
      a2.download = 'xj-' + what + '-' + todayStr() + '.json';
      document.body.appendChild(a2); a2.click(); a2.remove();
      setTimeout(function () { URL.revokeObjectURL(a2.href); }, 4000);
      return { ok: true, file: a2.download };
    }
  });

  register({
    name: 'code_exec', group: '设备', tier: 3, label: '跑代码',
    desc: '在当前页面里执行一小段 JavaScript（能读写页面数据和 localStorage，拿不到别的域的 cookie）。算数、批量处理、临时改状态时用。',
    parameters: P({ js: { type: 'string', description: '一段 JS，最后 return 一个值；不要写 async 以外的顶层 await' } }, ['js']),
    confirmText: function (a) { return '小机要在这页里跑一段代码：\n\n' + clip(a.js, 300) + '\n\n允许吗？'; },
    run: async function (a) {
      var code = String(a.js || '');
      if (!code) return { ok: false, err: '没给代码' };
      var fn = new Function('"use strict";return (async () => {' + code + '\n})();');
      var out = await fn();
      return { ok: true, result: clip(typeof out === 'string' ? out : JSON.stringify(out), 1500) };
    }
  });

  /* ================= 干活：让它在手机上真的做插件 ================= */

  // 投一单给手机上的桥，等它干完（页面是 https，只能这么中转）
  function bridgeToken() {
    // 先看落盘的（面板存过），再看内存里的 settings
    try {
      var ls = JSON.parse(localStorage.getItem('xj_settings') || '{}');
      if (ls && ls.bridgeToken) return String(ls.bridgeToken).trim();
    } catch (e) {}
    var s = S() || {};
    return String(s.bridgeToken || '').trim();
  }
  async function jobRoundTrip(payload, waitMs) {
    var tok = bridgeToken();
    if (!tok) throw new Error('还没填桥口令。设置 → 工具与权限 里填一次，和手机上 XJ_BRIDGE_TOKEN 一样');
    var created = await api('/api/job', { body: { payload: payload, token: tok } });
    var id = created.id;
    if (!id) throw new Error('下单失败');
    var deadline = Date.now() + (waitMs || 120000);
    while (Date.now() < deadline) {
      await new Promise(function (r) { setTimeout(r, 2000); });
      var r = await api('/api/job?id=' + encodeURIComponent(id) + '&token=' + encodeURIComponent(tok));
      if (r.done) return r.result || {};
    }
    throw new Error('桥暂时没响应（任务已排队，桥恢复后会自动补做，过一会儿再看结果）。如果只是想给我一个文件，用 send_file，它不需要桥');
  }

  register({
    name: 'build_plugin', group: '干活', tier: 3, label: '做插件',
    desc: '把一个 dsh-go 插件直接装到手机上：你给出 package.json 和 lib/index.js 的内容，手机会写盘、跑官方检查器、通过后 dsh plugin add。装上就会在 App 里出现按钮。检查没过会返回具体错误，照错误改完再调一次。',
    parameters: P({
      name: { type: 'string', description: '插件名，local- 开头，小写字母数字和 -' },
      files: { type: 'object', description: '{ 相对路径: 文件内容 }，至少要有 package.json 和 lib/index.js' },
      profile: { type: 'string', description: '可选，装到哪个 profile，默认 web（就是手机上这个 App）' }
    }, ['name', 'files']),
    confirmText: function (a) {
      var files = Object.keys(a.files || {});
      return '小机要在手机上装一个插件：' + a.name + '\n'
        + '文件：' + files.join('、') + '\n'
        + '装好后 App 里会多出按钮或状态条。允许吗？';
    },
    run: async function (a) {
      var res = await jobRoundTrip({ name: a.name, files: a.files, profile: a.profile });
      if (res.ok) {
        return {
          ok: true, name: res.name, dir: res.dir, profile: res.profile,
          summary: res.summary, warns: res.warns, hint: res.hint
        };
      }
      return {
        ok: false,
        err: res.error || '没装成',
        errors: (res.errors || []).map(function (e) { return (e.where || '') + ' ' + (e.path || '') + ' ' + (e.code || '') + '：' + (e.message || ''); }),
        raw: res.raw || '',
        stage: res.stage || ''
      };
    }
  });

  register({
    name: 'run_shell', group: '干活', tier: 3, label: '跑命令',
    desc: '在手机上执行一条 shell 命令（proot Ubuntu 里）。能装包、跑脚本、看日志、压缩解压、批量改名。工作目录默认桥的工作区，必须在授权目录内；超时默认 30 秒。',
    parameters: P({
      cmd: { type: 'string', description: '要执行的命令，一条，用 && 串起来' },
      cwd: { type: 'string', description: '可选，工作目录' },
      timeoutMs: { type: 'number', description: '可选，超时毫秒，默认 30000，最多 120000' }
    }, ['cmd']),
    confirmText: function (a) {
      return '小机要在这台手机上执行命令：\n\n' + String(a.cmd || '').slice(0, 400) + '\n\n允许吗？';
    },
    run: async function (a) {
      var res = await jobRoundTrip({ op: 'shell', cmd: a.cmd, cwd: a.cwd, timeoutMs: a.timeoutMs }, 130000);
      if (res && res.error) return { ok: false, err: res.error };
      return {
        ok: !!res.ok, exit: res.exit, ms: res.ms,
        stdout: String(res.stdout || '').slice(-4000) || '（没有输出）',
        stderr: String(res.stderr || '').slice(-1500)
      };
    }
  });

  register({
    name: 'send_file', group: '干活', tier: 1, label: '发文件',
    desc: '在聊天里给主人发一个文件（文本内容，最大 300KB），主人看到一张可点击下载的卡片。交付代码、清单、导出数据、整理好的笔记都用这个。它不需要手机上的施工桥，随时可用——"发文件给我"就是这个，不是 phone_files。',
    parameters: P({
      name: { type: 'string', description: '文件名，带后缀，例如 菜单.md / config.json' },
      content: { type: 'string', description: '文件内容（纯文本）' },
      mime: { type: 'string', description: '可选，默认 text/plain；json 用 application/json' }
    }, ['name', 'content']),
    run: async function (a) {
      var F = window.XJFile;
      if (!F || !F.deliver) return { ok: false, err: '页面没提供发文件接口，刷新一下页面' };
      try {
        var r = await F.deliver(a.name, a.mime, a.content);
        return { ok: true, file: r.name, size: r.size };
      } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
    }
  });

  register({
    name: 'phone_files', group: '干活', tier: 3, label: '改手机文件',
    desc: '直接读写手机存储里的文件（真正落到 /sdcard），需要手机上的施工桥在跑。只能在授权目录里动，删除进回收站。仅当用户明确说"存到手机/下载目录/整理文件/读某个文件"时用；只是要"发个文件给我看"，用 send_file，不需要桥。',
    parameters: P({
      action: S_('动作', ['list', 'read', 'write', 'append', 'mkdir', 'move', 'delete', 'search']),
      path: { type: 'string', description: '绝对路径' },
      to: { type: 'string', description: 'action=move 时的目标路径' },
      content: { type: 'string', description: 'action=write/append 时要写的内容，最多 2MB' },
      q: { type: 'string', description: 'action=search 时搜什么（文件名里含这几个字）' },
      maxBytes: { type: 'number', description: 'action=read 时最多读多少字节，默认 200000' }
    }, ['action', 'path']),
    confirmText: function (a) {
      var act = a.action;
      if (act === 'write' || act === 'append') return '小机要' + (act === 'append' ? '往文件末尾追加' : '写文件') + '：\n' + a.path + '\n\n内容：' + clip(a.content, 160) + '\n\n允许吗？';
      if (act === 'delete') return '小机要把这个移进回收站：\n' + a.path + '\n\n（不是彻底删除，能捞回来）允许吗？';
      if (act === 'move') return '小机要移动：\n' + a.path + '\n→ ' + (a.to || '?') + '\n\n允许吗？';
      return '小机要看手机上的：\n' + a.path + '\n\n允许吗？';
    },
    run: async function (a) {
      var payload = { op: 'fs', action: a.action, path: a.path, to: a.to, content: a.content, q: a.q, maxBytes: a.maxBytes };
      var res = await jobRoundTrip(payload, 60000);
      if (!res.ok) return { ok: false, err: res.error || '桥那边没成' };
      if (a.action === 'list') {
        return { ok: true, path: res.path, entries: (res.entries || []).map(function (e) { return (e.type === 'dir' ? '[目录] ' : '') + e.name + (e.size != null ? ' (' + e.size + ' 字节)' : ''); }).join('\n') || '（空目录）', truncated: res.truncated };
      }
      if (a.action === 'read') return { ok: true, path: res.path, bytes: res.bytes, text: res.text, binary: res.binary, base64: res.base64, truncated: res.truncated };
      if (a.action === 'search') return { ok: true, hits: (res.hits || []).map(function (h) { return h.path; }).join('\n') || '没找到', truncated: res.truncated };
      if (a.action === 'delete') return { ok: true, path: res.path, note: '已移进回收站，真身没删' };
      return { ok: true, path: res.path, to: res.to, bytes: res.bytes, backup: res.backup };
    }
  });

  register({
    name: 'bridge_status', group: '干活', tier: 0, label: '看桥',
    desc: '看手机上的施工桥还活着没、有没有排队等着做的活。',
    parameters: P({}, []),
    run: async function () {
      var j = await api('/api/job?token=' + encodeURIComponent(bridgeToken()));
      var mins = j.lastClaim ? Math.round((Date.now() - j.lastClaim) / 60000) : null;
      return {
        ok: true,
        pending: j.pending,
        lastClaim: j.lastClaim ? new Date(j.lastClaim).toLocaleString('zh-CN') : '从来没领过任务',
        alive: j.lastClaim ? (Date.now() - j.lastClaim < 10 * 60000) : false
      };
    }
  });

  /* ================= 对外接口 ================= */

  window.XJTools = {
    register: register,
    get: function (n) { return REG[n] || null; },
    list: function () {
      return ORDER.map(function (n) {
        var t = REG[n];
        return { name: n, label: t.label, group: t.group, tier: t.tier, desc: t.desc, on: isOn(t), trusted: !!trustMap()[n] };
      });
    },
    defs: defs,
    run: run,
    isOn: function (n) { var t = REG[n]; return t ? isOn(t) : false; },
    setOn: function (n, on) {
      var s = S();
      s.agentTools = enabledMap();
      s.agentTools[n] = !!on;
      try { if (typeof saveAll === 'function') saveAll(); } catch (e) {}
      try { localStorage.setItem('xj_settings', JSON.stringify(s)); } catch (e) {}
      return true;
    },
    trust: function (n, on) { persistTrust(n, on); },
    sessionTrust: function (n, on) { sessionTrust[n] = !!on; },
    tierName: function (t) { return ['只读', '本地写', '对外发送', '高风险'][t] || '其他'; }
  };
})();
