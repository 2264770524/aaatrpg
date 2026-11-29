/* 小机 · 工具权限面板
   在设置抽屉「聊天行为」下面插一块工具清单：按组列出所有工具，能单独开关、能给对外工具打信任。
   另外给 XJBridge 补两个 agent 用的入口：confirmTool / toolCount。
   不依赖任何框架，样式沿用页面已有的 .field / .hint / .set-sec。 */
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  function bridge() { return window.XJBridge || (window.XJBridge = {}); }

  // 确认框：优先用页面自己的样式（如果有），否则退回系统 confirm
  bridge().confirmTool = function (text) {
    return Promise.resolve(window.confirm(String(text || '小机要动手，允许吗？')));
  };
  bridge().toolCount = function () {
    try { return window.XJTools.list().filter(function (t) { return t.on; }).length; } catch (e) { return 0; }
  };

  function build() {
    if (!window.XJTools) return;
    var anchor = document.getElementById('cfg-agentsteps');
    if (!anchor) return;
    var sec = anchor.closest('details');
    if (!sec || document.getElementById('xj-tool-sec')) return;

    var wrap = el('details', 'set-sec');
    wrap.id = 'xj-tool-sec';
    var head = el('summary', '', '工具与权限（智能体能用什么）');
    wrap.appendChild(head);

    var tip = el('p', 'hint', '只读=只查不改；本地写=改这台手机上的数据（都有撤销/可改回）；对外发送=发邮件、发请求，每次弹确认；高风险=默认关，开之前想清楚。');
    wrap.appendChild(tip);

    var bar = el('div', 'field');
    bar.style.display = 'flex';
    bar.style.gap = '8px';
    bar.style.flexWrap = 'wrap';
    var bSafe = el('button', '', '只开只读');
    var bAll = el('button', '', '全开');
    var bNone = el('button', '', '全关');
    [bSafe, bAll, bNone].forEach(function (b) { b.type = 'button'; b.style.flex = '1'; b.style.minWidth = '90px'; });
    bar.appendChild(bSafe); bar.appendChild(bAll); bar.appendChild(bNone);
    wrap.appendChild(bar);

    // 桥口令：只给「做插件 / 跑命令 / 改手机文件」下单用，存在本机，不上云
    var tokField = el('div', 'field');
    tokField.appendChild(el('div', '', '<b>桥口令</b> <span style="opacity:.55">和手机上 XJ_BRIDGE_TOKEN 一样，没装桥就留空</span>'));
    var tokIn = el('input');
    tokIn.type = 'password';
    tokIn.placeholder = '粘贴桥口令';
    tokIn.style.marginTop = '6px';
    tokIn.value = (function () { try { return JSON.parse(localStorage.getItem('xj_settings') || '{}').bridgeToken || ''; } catch (e) { return ''; } })();
    tokIn.onblur = function () {
      var s2 = {};
      try { s2 = JSON.parse(localStorage.getItem('xj_settings') || '{}'); } catch (e) { s2 = {}; }
      s2.bridgeToken = String(tokIn.value || '').trim();
      try { localStorage.setItem('xj_settings', JSON.stringify(s2)); } catch (e) {}
      try { if (typeof settings !== 'undefined' && settings) settings.bridgeToken = s2.bridgeToken; } catch (e) {}
      var b = window.XJBridge || {};
      if (typeof b.toast === 'function') { try { b.toast(s2.bridgeToken ? '桥口令已存' : '桥口令已清空'); } catch (e) {} }
    };
    tokField.appendChild(tokIn);
    wrap.appendChild(tokField);

    var listBox = el('div');
    wrap.appendChild(listBox);

    function render() {
      var list = window.XJTools.list();
      var groups = {};
      list.forEach(function (t) { (groups[t.group] = groups[t.group] || []).push(t); });
      listBox.innerHTML = '';
      var onCount = list.filter(function (t) { return t.on; }).length;
      var head2 = el('p', 'hint', '共 ' + list.length + ' 个工具，开了 ' + onCount + ' 个。');
      listBox.appendChild(head2);
      Object.keys(groups).forEach(function (g) {
        var box = el('div', 'field');
        var title = el('div', '', '<b>' + g + '</b>');
        title.style.marginBottom = '6px';
        box.appendChild(title);
        groups[g].forEach(function (t) {
          var row = el('label');
          row.style.display = 'flex';
          row.style.alignItems = 'center';
          row.style.gap = '8px';
          row.style.padding = '3px 0';
          var cb = el('input');
          cb.type = 'checkbox';
          cb.checked = t.on;
          cb.style.width = 'auto';
          cb.onchange = function () {
            window.XJTools.setOn(t.name, cb.checked);
            render();
          };
          row.appendChild(cb);
          var nm = el('span', '', t.label + ' <span style="opacity:.55">' + t.name + ' · ' + window.XJTools.tierName(t.tier) + '</span>');
          row.appendChild(nm);
          box.appendChild(row);
          if (t.tier >= 2) {
            var tr = el('label');
            tr.style.display = 'flex';
            tr.style.alignItems = 'center';
            tr.style.gap = '8px';
            tr.style.margin = '0 0 6px 22px';
            tr.style.opacity = '.85';
            var tc = el('input');
            tc.type = 'checkbox';
            tc.checked = t.trusted;
            tc.style.width = 'auto';
            tc.onchange = function () { window.XJTools.trust(t.name, tc.checked); };
            tr.appendChild(tc);
            tr.appendChild(el('span', '', '信任：以后不再逐次问我'));
            box.appendChild(tr);
          }
        });
        listBox.appendChild(box);
      });
    }

    bSafe.onclick = function () {
      window.XJTools.list().forEach(function (t) { window.XJTools.setOn(t.name, t.tier === 0); });
      render();
    };
    bAll.onclick = function () {
      window.XJTools.list().forEach(function (t) { window.XJTools.setOn(t.name, true); });
      render();
    };
    bNone.onclick = function () {
      window.XJTools.list().forEach(function (t) { window.XJTools.setOn(t.name, false); });
      render();
    };

    render();
    sec.parentNode.insertBefore(wrap, sec.nextSibling);
  }

  ready(function () { setTimeout(build, 300); });
})();
