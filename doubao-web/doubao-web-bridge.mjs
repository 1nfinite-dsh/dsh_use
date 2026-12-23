// Browser Doubao bridge for OCS: http://127.0.0.1:8792/answer
// Drives the Doubao web chat in the dedicated Edge profile (CDP 9333).
import http from 'node:http'

const CDP = process.env.DOUBAO_WEB_CDP || 'http://127.0.0.1:9333'
const PORT = Number(process.env.DOUBAO_WEB_BRIDGE_PORT || 8792)
const MAX_WAIT = Number(process.env.DOUBAO_WEB_MAX_WAIT_MS || 110000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function json(res, code, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function normType(t) {
  const s = String(t || '').toLowerCase()
  if (s.includes('multiple') || s.includes('多选')) return 'multiple'
  if (s.includes('judgement') || s.includes('judge') || s.includes('判断')) return 'judgement'
  if (s.includes('completion') || s.includes('fill') || s.includes('填空')) return 'completion'
  return 'single'
}

function buildPrompt(q, type) {
  const typeName = { single: '单选题', multiple: '多选题', judgement: '判断题', completion: '填空题' }[type]
  const rule = {
    single: '只输出一个选项字母（A/B/C/D），不要解释。',
    multiple: '只输出选项字母，连写，例如 ABD，不要分隔符、不要解释。',
    judgement: '只输出“对”或“错”一个字，不要解释。',
    completion: '只输出要填的内容；多个空用竖线 | 分隔，不要解释。',
  }[type]
  return ['你是答题助手。', `题型：${typeName}`, `题目：${q.title}`, q.options ? `选项：\n${q.options}` : '', rule].filter(Boolean).join('\n')
}

function parseAnswer(text, type) {
  const t = String(text || '').trim()
  if (!t) return ''
  if (type === 'multiple') {
    const marked = t.match(/(?:答案|正确答案|选项)\s*[:：]?\s*([A-Ha-h][A-Ha-h\s,，、]*)/)
    const pick = (s) => [...new Set((s.match(/[A-Ha-h]/g) || []).map((c) => c.toUpperCase()))].sort().join('')
    if (marked) { const l = pick(marked[1]); if (l) return l }
    for (const line of t.split(/\n+/).map((x) => x.trim()).filter(Boolean)) {
      if (/^[A-Ha-h][A-Ha-h\s,，、]*$/.test(line)) return pick(line)
    }
    const runs = t.match(/[A-Ha-h]{2,}/g) || []
    if (runs.length) return pick(runs[0])
    return pick(t)
  }
  if (type === 'judgement') {
    if (/[对正确√]/.test(t)) return '对'
    if (/[错错误×]/.test(t)) return '错'
    if (/^\s*A\s*$/.test(t)) return '对'
    if (/^\s*B\s*$/.test(t)) return '错'
    return t.slice(0, 2)
  }
  if (type === 'completion') {
    return t.replace(/^(答案|答)[:：]\s*/, '').replace(/\s*\|\s*/g, '|')
  }
  const letters = t.match(/[A-Ha-h]/g) || []
  if (letters.length) return letters[0].toUpperCase()
  return t.slice(0, 30)
}

class CDPClient {
  constructor() { this.ws = null; this.id = 0; this.pending = new Map() }
  async connect() {
    const list = await (await fetch(CDP + '/json/list', { signal: AbortSignal.timeout(5000) })).json()
    const pages = list.filter((t) => t.type === 'page' && String(t.url).includes('doubao.com'))
    const page = pages[pages.length - 1]
    if (!page) throw new Error('找不到豆包网页，请确认浏览器里的豆包已打开')
    this.ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      this.ws.onopen = res
      this.ws.onerror = () => rej(new Error('连接浏览器调试端口失败'))
    })
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id) }
    }
    this.ws.onclose = () => { this.ws = null }
  }
  async send(method, params = {}) {
    if (!this.ws) await this.connect()
    return new Promise((resolve, reject) => {
      const id = ++this.id
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)) }, 15000)
      this.pending.set(id, (m) => {
        clearTimeout(timer)
        if (m.error) reject(new Error(m.error.message || JSON.stringify(m.error)))
        else resolve(m.result)
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'page evaluate failed')
    return r.result?.value
  }
  close() { try { this.ws?.close() } catch {}; this.ws = null }
}

const cdp = new CDPClient()
const cache = new Map()
let chain = Promise.resolve()
let lastAskedAt = 0

async function state() {
  const raw = await cdp.eval(`(() => {
    const regs = [...document.querySelectorAll('[data-testid="message_action_regenerate"]')]
    const last = regs[regs.length - 1]
    let text = ''
    if (last) { const c = last.closest('div[class*="my-0 w-full mx-auto"]'); text = (c && c.innerText) || '' }
    const wraps = [...document.querySelectorAll('div[class*="my-0 w-full mx-auto"]')].map(e => (e.innerText || '').trim()).filter(Boolean)
    return JSON.stringify({ count: regs.length, text, lastWrap: wraps[wraps.length - 1] || '', wraps: wraps.slice(-4) })
  })()`)
  return JSON.parse(raw || '{}')
}

async function clearComposer() {
  await cdp.eval(`(() => { const el = document.querySelector('[contenteditable="true"]'); if (el) el.focus(); return !!el; })()`)
  const has = await cdp.eval(`(() => { const el = document.querySelector('[contenteditable="true"]'); return !!(el && (el.innerText || '').trim()); })()`)
  if (!has) return
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await sleep(200)
}

async function askDoubaoWeb(q) {
  const type = normType(q.type)
  const prompt = buildPrompt(q, type)

  await cdp.connect().catch(() => {})
  const before = await state()
  await clearComposer()
  const focused = await cdp.eval(`(() => { const el = document.querySelector('[contenteditable="true"]'); if (!el) return false; el.focus(); return true; })()`)
  if (!focused) throw new Error('豆包网页输入框不可用（可能没登录）')

  await cdp.send('Input.insertText', { text: prompt })
  await sleep(500)
  const sent = await cdp.eval(`(() => { const b = document.querySelector('button[aria-label="发送"]'); if (!b) return false; b.click(); return true; })()`)
  if (!sent) throw new Error('豆包网页发送按钮不可用')

  const started = Date.now()
  let stableSince = 0
  let lastText = ''
  while (Date.now() - started < MAX_WAIT) {
    await sleep(700)
    const cur = await state()
    let candidate = ''
    if (cur.count > before.count && cur.text) candidate = cur.text
    else if (cur.lastWrap && cur.lastWrap !== before.lastWrap && !cur.lastWrap.includes(prompt.slice(0, 24))) candidate = cur.lastWrap
    if (!candidate) continue
    if (candidate !== lastText) { lastText = candidate; stableSince = Date.now(); continue }
    if (stableSince && Date.now() - stableSince > 2500) return { text: lastText, ms: Date.now() - started }
  }
  if (lastText) return { text: lastText, ms: Date.now() - started, timeout: true }
  throw new Error('等待豆包网页回答超时')
}

async function handleAnswer(q) {
  const key = `${q.type || ''}\n${q.title || ''}\n${q.options || ''}`
  if (cache.has(key)) return { ...cache.get(key), cached: true }
  const type = normType(q.type)
  const started = Date.now()
  const r = await askDoubaoWeb(q)
  const answer = parseAnswer(r.text, type)
  if (!answer) throw new Error('豆包网页返回空答案')
  const out = { question: q.title, answer, model: 'doubao-web', raw: r.text.slice(0, 500), ms: Date.now() - started, timeout: r.timeout || false }
  cache.set(key, out)
  return out
}

async function paced(q) {
  const gap = 8000 + Math.floor(Math.random() * 4000)
  const wait = Math.max(0, lastAskedAt + gap - Date.now())
  if (wait > 0) await sleep(wait)
  lastAskedAt = Date.now()
  return handleAnswer(q)
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    try {
      await cdp.connect()
      const s = await state()
      return json(res, 200, { ok: true, service: 'doubao-web-bridge', cdp: true, messages: s.count, cached: cache.size })
    } catch (e) {
      return json(res, 200, { ok: false, service: 'doubao-web-bridge', error: String(e.message) })
    }
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
  let raw = ''
  for await (const chunk of req) raw += chunk
  let q
  try { q = JSON.parse(raw || '{}') } catch { return json(res, 400, { error: 'invalid json' }) }
  if (!q.title) return json(res, 400, { error: 'title required' })

  const job = chain.then(() => paced(q))
  chain = job.catch(() => {})
  try {
    const out = await job
    return json(res, 200, out)
  } catch (e) {
    return json(res, 500, { question: q.title, answer: '', error: String(e.message || e) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`doubao-web-bridge listening on http://127.0.0.1:${PORT} (CDP ${CDP})`)
})
