/* 小机 · 智能体引擎
   一次回复里可以自己查账、记账、查饮食、记饮食、查记忆、查天气、发邮件。
   用模型原生的 tool_calls，不是正则标记。开关一关，主页走老逻辑，这个文件完全不参与。 */
(function () {
  var SUPPORT = { ok: null, tried: 0 };

  var AGENT_RULES = [
    '',
    '【这一轮你可以动手，不只是说话】你能调用工具去查账、记账、查饮食、记饮食、查记忆、查天气、发邮件。',
    '规则：',
    '1. 我提到钱、花销、预算、"这周花了多少"这类，先调 query_ledger 查到再答，不许凭印象编数字。',
    '2. 我让你记一笔、或者明确说了金额并要你记，调 add_ledger；分类只能是 吃饭、零食饮料、娱乐、交通、购物、其他。',
    '3. 我让你记吃了什么，调 add_diet，meal 只能是 早/午饭/晚饭/加餐。',
    '4. 问我以前说过的事、我的喜好、我的近况，先调 search_memory，查到就照着说，没查到就说没记过。',
    '5. 问我天气、要不要带伞、穿什么，调 get_weather。',
    '6. 让我写东西发邮件，先调 send_mail；系统会弹确认框给我，我不点就不发。',
    '6b. 我说"你记错了""不是这样""改一下记忆""把那条删了"，先用 search_memory 找到那条，再用 fix_memory 改（或 forget_memory 删）。改完简短确认一句，不要长篇解释。',
    '6c. 我要改账或改饮食（"那笔不是 8 块是 10 块""早饭记错了""把奶茶删了"），先用 query_ledger / query_diet 找到那条，再用 fix_ledger / fix_diet 改，del_ledger / del_diet 删。金额不确定时不要瞎猜，先问一句。',
    '7. 只有在真的需要时才调工具。闲聊、情绪、你自己的想法，一句工具都别调，直接说话。',
    '8. 工具返回什么就说什么。工具说没查到，就照实说没有，绝对不许自己编数字、编日期、编我没说过的事。',
    '9. 记账用工具，不要在回复里写 [[LEDGER:…]] 或 [[DIET:…]]。',
    '10. 查完就直接用结果回答，不要复述"我调用了 xx 工具"，也不要说"根据查询结果"。像你本来就知道一样说。',
    '11. 一轮里最多用 1~3 个工具。查一件事就够，不要为了显得勤快把每个工具都试一遍。'
  ].join('\n');

  function toolDefs() {
    return [
      {
        type: 'function',
        function: {
          name: 'query_ledger',
          description: '查账。返回某段时间的总额、分类占比和最近几笔明细。用户问花销、花了多少、哪类花得多时用。',
          parameters: {
            type: 'object',
            properties: {
              range: { type: 'string', enum: ['today', 'week', 'month', 'all'], description: '时间范围' },
              cat: { type: 'string', description: '可选，只看某一分类：吃饭/零食饮料/娱乐/交通/购物/其他' }
            },
            required: ['range']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'add_ledger',
          description: '记一笔账。用户明确让你记账、或说了金额并要求记下时用。',
          parameters: {
            type: 'object',
            properties: {
              amount: { type: 'number', description: '金额，单位元，必须大于 0' },
              cat: { type: 'string', enum: ['吃饭', '零食饮料', '娱乐', '交通', '购物', '其他'] },
              note: { type: 'string', description: '备注，10 字以内，写清是什么' }
            },
            required: ['amount', 'cat']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'query_diet',
          description: '查最近吃了什么。用户问"今天吃了什么""这几天吃得怎么样"时用。',
          parameters: {
            type: 'object',
            properties: { days: { type: 'number', description: '查最近几天，默认 7' } },
            required: []
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'add_diet',
          description: '记一条饮食。用户让你记吃了什么时用。',
          parameters: {
            type: 'object',
            properties: {
              meal: { type: 'string', enum: ['早', '午饭', '晚饭', '加餐'] },
              text: { type: 'string', description: '吃了什么，10 字左右，具体一点' }
            },
            required: ['meal', 'text']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'fix_ledger',
          description: '改某笔已经记过的账（金额、分类、备注）。先用 query_ledger 找到那条。',
          parameters: {
            type: 'object',
            properties: {
              find: { type: 'string', description: '定位那笔：备注里的词，或原来的金额数字' },
              amount: { type: 'number', description: '改成多少钱，不变就不填' },
              cat: { type: 'string', description: '改成什么分类，不变就不填' },
              note: { type: 'string', description: '改成什么备注，不变就不填' }
            },
            required: ['find']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'del_ledger',
          description: '删掉某笔已经记过的账。',
          parameters: {
            type: 'object',
            properties: { find: { type: 'string', description: '定位那笔：备注里的词，或金额数字' } },
            required: ['find']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'fix_diet',
          description: '改某条已经记过的饮食（吃了什么、哪一顿）。',
          parameters: {
            type: 'object',
            properties: {
              find: { type: 'string', description: '定位那条：吃的东西里的词' },
              text: { type: 'string', description: '改成吃了什么，不变就不填' },
              meal: { type: 'string', description: '改成哪一顿，不变就不填' }
            },
            required: ['find']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'del_diet',
          description: '删掉某条已经记过的饮食。',
          parameters: {
            type: 'object',
            properties: { find: { type: 'string', description: '定位那条：吃的东西里的词' } },
            required: ['find']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'search_memory',
          description: '在长期记忆里搜。问"我以前说过什么""我喜欢什么"这类时先用它，别靠猜。',
          parameters: {
            type: 'object',
            properties: { q: { type: 'string', description: '要搜的关键词或一句话' } },
            required: ['q']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'fix_memory',
          description: '改一条记错的记忆。先把用户说的那条搜出来，再用这个改。',
          parameters: {
            type: 'object',
            properties: {
              find: { type: 'string', description: '要改的那条记忆里的原文片段，够定位就行' },
              to: { type: 'string', description: '改成什么，写成完整的一句话' }
            },
            required: ['find', 'to']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'forget_memory',
          description: '删掉一条不该记的记忆。',
          parameters: {
            type: 'object',
            properties: {
              find: { type: 'string', description: '要删的那条记忆里的原文片段' }
            },
            required: ['find']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: '拿今天当地的天气。用户问天气、出门、带不带伞、穿什么时用。',
          parameters: { type: 'object', properties: {}, required: [] }
        }
      },
      {
        type: 'function',
        function: {
          name: 'send_mail',
          description: '给自己发一封邮件。用户让你写总结、写清单、写提醒并发邮件时才用。系统会弹确认框。',
          parameters: {
            type: 'object',
            properties: {
              subject: { type: 'string', description: '邮件标题，10 字以内' },
              body: { type: 'string', description: '正文，纯文本，像写给人的话，不要 markdown 符号' }
            },
            required: ['subject', 'body']
          }
        }
      }
    ];
  }

  function clip(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function sumBy(list, key) {
    var o = {};
    list.forEach(function (x) { o[x[key]] = (o[x[key]] || 0) + Number(x.amount || 0); });
    return o;
  }

  function dayAgo(n) {
    var d = new Date();
    d.setDate(d.getDate() - n);
    return d;
  }

  function exec(name, args, ctx) {
    var B = window.XJBridge;
    if (!B) return { ok: false, err: '没有桥接，页面没加载好' };
    try {
      if (name === 'query_ledger') {
        var range = args.range || 'week';
        var all = B.ledger() || [];
        var since = null;
        if (range === 'today') since = B.today();
        else if (range === 'week') since = B.today(dayAgo(6));
        else if (range === 'month') since = B.today().slice(0, 7);
        var list = all.filter(function (l) {
          if (!since) return true;
          return range === 'month' ? String(l.date).startsWith(since) : String(l.date) >= since;
        });
        if (args.cat) list = list.filter(function (l) { return l.cat === args.cat; });
        if (!list.length) return { ok: false, err: '这段时间没有记账记录' };
        var total = list.reduce(function (a, b) { return a + Number(b.amount || 0); }, 0);
        var byCat = sumBy(list, 'cat');
        var detail = list.slice(-8).map(function (l) {
          return String(l.date).slice(5) + ' ' + l.cat + ' ' + l.amount + ' 元' + (l.note ? '(' + l.note + ')' : '');
        }).join('；');
        return {
          ok: true,
          range: range, count: list.length, total: Math.round(total * 100) / 100,
          byCat: Object.keys(byCat).map(function (k) { return k + ' ' + Math.round(byCat[k] * 100) / 100; }).join('、'),
          recent: detail
        };
      }
      if (name === 'add_ledger') {
        var amt = Math.round(Number(args.amount) * 100) / 100;
        if (!(amt > 0)) return { ok: false, err: '金额不对' };
        var cat = B.normCat(args.cat, args.note);
        var okAdd = B.addLedger(amt, cat, String(args.note || '').slice(0, 20));
        if (!okAdd) return { ok: false, err: '金额超出范围，没记' };
        return { ok: true, amount: amt, cat: cat, note: args.note || '' };
      }
      if (name === 'query_diet') {
        var days = Math.max(1, Math.min(30, Number(args.days) || 7));
        var log = B.diet() || [];
        var from = B.today(dayAgo(days - 1));
        var rows = log.filter(function (x) { return String(x.date) >= from; });
        if (!rows.length) return { ok: false, err: '这几天没有饮食记录' };
        return {
          ok: true, days: days, count: rows.length,
          list: rows.slice(-16).map(function (x) { return String(x.date).slice(5) + ' ' + x.meal + ' ' + x.text; }).join('；')
        };
      }
      if (name === 'add_diet') {
        var meal = String(args.meal || '').trim() || '加餐';
        var txt = String(args.text || '').trim().slice(0, 40);
        if (!txt) return { ok: false, err: '没写吃了什么' };
        B.addDiet(meal, txt);
        return { ok: true, meal: meal, text: txt };
      }
      if (name === 'fix_ledger') {
        var fl = String(args.find || '').trim();
        if (!fl) return { ok: false, err: '没给要找的那笔' };
        var patch = {};
        if (args.amount !== undefined && args.amount !== null && args.amount !== '') {
          var na = Math.round(Number(args.amount) * 100) / 100;
          if (!(na > 0)) return { ok: false, err: '新金额不对' };
          patch.amount = na;
        }
        if (args.cat) patch.cat = B.normCat(args.cat, args.find);
        if (args.note) patch.note = String(args.note).slice(0, 20);
        if (!Object.keys(patch).length) return { ok: false, err: '没说要改成什么' };
        return B.fixLedger ? B.fixLedger(fl, patch) : { ok: false, err: '页面没提供改账接口' };
      }
      if (name === 'del_ledger') {
        var dl = String(args.find || '').trim();
        if (!dl) return { ok: false, err: '没给要找的那笔' };
        return B.delLedger ? B.delLedger(dl) : { ok: false, err: '页面没提供删账接口' };
      }
      if (name === 'fix_diet') {
        var fd = String(args.find || '').trim();
        if (!fd) return { ok: false, err: '没给要找的那条' };
        var dp = {};
        if (args.text) dp.text = String(args.text).trim().slice(0, 40);
        if (args.meal) dp.meal = String(args.meal).trim().slice(0, 6);
        if (!Object.keys(dp).length) return { ok: false, err: '没说要改成什么' };
        return B.fixDiet ? B.fixDiet(fd, dp) : { ok: false, err: '页面没提供改饮食接口' };
      }
      if (name === 'del_diet') {
        var dd = String(args.find || '').trim();
        if (!dd) return { ok: false, err: '没给要找的那条' };
        return B.delDiet ? B.delDiet(dd) : { ok: false, err: '页面没提供删饮食接口' };
      }
      if (name === 'search_memory') {
        var q = String(args.q || '').trim();
        var mem = B.memories() || [];
        if (!q) return { ok: false, err: '没给关键词' };
        var hits = mem.filter(function (m) {
          return m.text && (B.overlap ? B.overlap(m.text + ' ' + (m.topic || ''), q) > 0 : String(m.text).indexOf(q) >= 0);
        }).slice(0, 8);
        if (!hits.length) return { ok: false, err: '记忆里没搜到相关的事' };
        return { ok: true, found: hits.map(function (m) { return '[' + (m.topic || '其他') + '] ' + m.text; }).join('；') };
      }
      if (name === 'fix_memory') {
        var fq = String(args.find || '').trim();
        var to = String(args.to || '').trim();
        if (!fq || !to) return { ok: false, err: '要给出旧内容和新内容' };
        return B.memFix ? B.memFix(fq, to) : { ok: false, err: '页面没提供改记忆的接口' };
      }
      if (name === 'forget_memory') {
        var dq = String(args.find || '').trim();
        if (!dq) return { ok: false, err: '要给出要删的内容' };
        return B.memForget ? B.memForget(dq) : { ok: false, err: '页面没提供删记忆的接口' };
      }
      if (name === 'get_weather') {
        var w = B.weather();
        if (!w) return { ok: false, err: '天气没取到' };
        return { ok: true, weather: w, date: B.today() };
      }
      if (name === 'send_mail') {
        return { ok: false, err: 'EMAIL_NEEDS_CONFIRM' };
      }
      return { ok: false, err: '不认识的工具：' + name };
    } catch (e) {
      return { ok: false, err: String(e && e.message || e) };
    }
  }

  function emit(ctx, step) {
    if (typeof ctx.onStep === 'function') {
      try { ctx.onStep(step); } catch (e) {}
    }
  }

  async function run(ctx) {
    var B = window.XJBridge;
    var maxSteps = Math.max(1, Math.min(8, Number(ctx.maxSteps) || 4));
    var base = String(ctx.base || '').replace(/\/$/, '');
    var msgs = [{ role: 'system', content: ctx.sys + AGENT_RULES }].concat(ctx.history || []);
    var steps = [];
    var used = [];
    var text = '';
    var tools = toolDefs();

    async function callModel(withTools, forceText) {
      var body = { model: ctx.model, messages: msgs, temperature: Number(ctx.temp) || 0.7 };
      if (withTools) { body.tools = tools; body.tool_choice = 'auto'; }
      if (forceText) { body.tool_choice = 'none'; }
      var r = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + ctx.key },
        body: JSON.stringify(body)
      });
      if (!r.ok) {
        var t = '';
        try { t = await r.text(); } catch (e) {}
        var err = new Error('HTTP ' + r.status + '：' + String(t).slice(0, 140));
        err.status = r.status;
        err.body = t;
        throw err;
      }
      var j = await r.json();
      if (j && j.error) {
        var e2 = new Error(j.error.message || '接口报错');
        e2.body = JSON.stringify(j.error);
        throw e2;
      }
      return j.choices && j.choices[0] && j.choices[0].message;
    }

    try {
      for (var i = 0; i < maxSteps; i++) {
        var m = await callModel(true);
        if (!m) throw new Error('模型没有返回内容');
        SUPPORT.ok = true;
        var calls = m.tool_calls || [];
        if (!calls.length) {
          text = String(m.content || '').trim();
          break;
        }
        msgs.push({ role: 'assistant', content: m.content || '', tool_calls: calls });
        for (var k = 0; k < calls.length; k++) {
          var c = calls[k];
          var nm = c.function && c.function.name;
          var rawArgs = c.function && c.function.arguments;
          var args = {};
          try { args = JSON.parse(rawArgs || '{}'); } catch (e) { args = {}; }
          var out;
          if (nm === 'send_mail') {
            var okSend = B.confirmSend ? await B.confirmSend(String(args.subject || '小机')) : false;
            if (okSend) {
              try {
                await B.mail(String(args.subject || '小机'), String(args.body || ''));
                out = { ok: true, sent: true };
              } catch (e) { out = { ok: false, err: '发送失败：' + String(e && e.message || e) }; }
            } else {
              out = { ok: false, err: '主人没确认，这封不发。你要如实说没发出去。' };
            }
          } else {
            out = exec(nm, args, ctx);
          }
          if (used.indexOf(nm) < 0) used.push(nm);
          var step = { tool: nm, args: args, out: out, at: Date.now() };
          steps.push(step);
          emit(ctx, step);
          msgs.push({
            role: 'tool',
            tool_call_id: c.id,
            content: clip(JSON.stringify(out), 700)
          });
        }
      }
      if (!text) {
        var m2 = await callModel(false, true);
        text = String((m2 && m2.content) || '').trim();
      }
      if (!text) text = steps.length ? '办好了。' : '';
      return { ok: true, text: text, steps: steps, tools: used };
    } catch (e) {
      var looksNoTool = e && e.body && /tool|function|tools/i.test(e.body);
      if (looksNoTool || (e && (e.status === 400 || e.status === 422))) {
        SUPPORT.ok = false;
        var err = new Error('这个模型不支持工具调用');
        err.noTool = true;
        throw err;
      }
      throw e;
    }
  }

  window.XJAgent = {
    run: run,
    support: function () { return SUPPORT.ok; },
    resetSupport: function () { SUPPORT.ok = null; },
    tools: toolDefs
  };
})();
