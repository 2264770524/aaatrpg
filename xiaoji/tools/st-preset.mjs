#!/usr/bin/env node
/* 把 SillyTavern 的预设 JSON 压成本站能直接用的格式。
   用法：node tools/st-preset.mjs <输入.json> <输出.json> [--max=40000] [--keep-noise]
   规则：
   - 只取 prompt_order[0].order 里 enabled 的条目
   - 跳过空条目（分段标记）和超长噪声锚点（默认跳过 >20k 字的单条）
   - 按原顺序拼成一段，保留【】小标题
*/
import fs from 'node:fs'

const [input, output] = process.argv.slice(2)
if (!input || !output) { console.error('用法：node st-preset.mjs <in.json> <out.json>'); process.exit(1) }
const max = Number((process.argv.find(a => a.startsWith('--max=')) || '').split('=')[1]) || 40000
const keepNoise = process.argv.includes('--keep-noise')

const d = JSON.parse(fs.readFileSync(input, 'utf8'))
const byId = new Map((d.prompts || []).filter(p => p && p.identifier).map(p => [p.identifier, p]))
const order = (d.prompt_order?.[0]?.order || d.prompt_order?.[0]?.prompts || [])
  .filter(e => e && e.enabled)

// 酒馆宏：不展开的话模型看到满屏花括号；展开后为空的条目，就是纯变量/状态机器，直接丢
function expandMacros(text, userName = '主人', charName = '小机') {
  let t = String(text || '')
  const vars = {}
  // 这份预设把正文整段包在 {{setvar::key::<tag>正文</tag>}} 里：setvar 既存也当容器用。
  // 所以把值原样放出来（短值当开关，丢掉），后面的 getvar 再取一次就重复了，直接空。
  t = t.replace(/\{\{setvar::([^:}]+)::([\s\S]*?)\}\}/g, (m, k, v) => {
    vars[String(k).trim()] = v
    return String(v).trim().length >= 6 ? v : ''
  })
  t = t.replace(/\{\{getvar::([^:}]+)\}\}/g, (m, k) => (String(k).trim() in vars ? vars[String(k).trim()] : ''))
  t = t.replace(/\{\{random::([\s\S]*?)\}\}/g, (m, body) => {
    const arr = String(body).split('::').filter(x => x.length)
    return arr.length ? arr[0] : ''
  })
  t = t.replace(/\{\{user\}\}/gi, userName).replace(/\{\{char\}\}/gi, charName)
  t = t.replace(/\{\{[^{}]*\}\}/g, '')
  return t.replace(/\n{3,}/g, '\n\n').trim()
}

// 只给酒馆用的东西：工具/模式/存档/搬运标记/噪声稀释，网站上没有对应机制
const DENY = new Set([
  'wave-attention-dilution', 'wave-archive-memory', 'wave-summary-all', 'wave-chat-with-wave',
  'wave-tool-definitions', 'wave-context-begin', 'wave-context-creative', 'wave-context-end',
  'wave-noise-anchor'
])

const parts = []
const dropped = []
for (const e of order) {
  const p = byId.get(e.identifier)
  if (!p) continue
  const text = expandMacros(String(p.content || '').trim())
  if (!text) { dropped.push({ id: p.identifier, name: p.name, why: '展开后为空（变量/状态机）' }); continue }
  if (DENY.has(p.identifier)) { dropped.push({ id: p.identifier, name: p.name, len: text.length, why: '酒馆专用（工具/存档/搬运/稀释）' }); continue }
  if (!keepNoise && text.length > 20000) { dropped.push({ id: p.identifier, name: p.name, len: text.length, why: '太长（噪声锚点）' }); continue }
  parts.push(text)
}

let text = parts.join('\n\n')
if (text.length > max) {
  text = text.slice(0, max)
  dropped.push({ id: '(截断)', why: `超过 ${max} 字，尾部截断` })
}

const out = {
  format: 'xj-preset-v1',
  name: (d.name || input.split('/').pop().replace(/\.json$/, '')).slice(0, 40),
  source: 'sillytavern',
  depth: 4,
  prefill: String(d.assistant_prefill || '').trim(),
  samplers: {
    temperature: d.temperature, top_p: d.top_p,
    frequency_penalty: d.frequency_penalty, presence_penalty: d.presence_penalty,
    max_tokens: d.openai_max_tokens
  },
  chars: text.length,
  expanded: true,
  kept: parts.length,
  dropped,
  text
}
fs.writeFileSync(output, JSON.stringify(out, null, 1))
console.log(`写入 ${output}：${parts.length} 段、${text.length} 字，跳过 ${dropped.length} 项`)
