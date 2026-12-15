// Doubao desktop bridge for OCS.
// HTTP 127.0.0.1:8790/answer
// Drives the running Doubao app through its Chromium DevTools port (9222),
// asks the question in a chat, waits for the answer to finish streaming,
// extracts the text, and returns an OCS-compatible answer.
import http from 'node:http'

const CDP = process.env.DOUBAO_CDP || 'http://127.0.0.1:9222'
const PORT = Number(process.env.DOUBAO_BRIDGE_PORT || 8790)
const FALLBACK = process.env.DOUBAO_FALLBACK || ''
const MAX_WAIT = Number(process.env.DOUBAO_MAX_WAIT_MS || 110000)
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
  return [
    '你是答题助手。',
    `题型：${typeName}`,
    `题目：${q.title}`,
    q.options ? `选项：\n${q.options}` : '',
    rule,
  ].filter(Boolean).join('\n')
}

function parseAnswer(text, type) {
  const t = String(text || '').trim()
  if (!t) return ''
  if (type === 'multiple') {
    const marked = t.match(/(?:答案|正确答案|选项)\s*[:：]?\s*([A-Ha-h][A-Ha-h\s,，、]*)/)
    const pick = (s) => [...new Set((s.match(/[A-Ha-h]/g) || []).map((c) => c.toUpperCase()))].sort().join('')
    if (marked) {
      const letters = pick(marked[1])
      if (letters) return letters
    }
    // 优先取“整行只有字母”的那一行，避免把解释里的 A/B/C/D 也算进去
    for (const line of t.split(/\n+/).map((x) => x.trim()).filter(Boolean)) {
      if (/^[A-Ha-h][A-Ha-h\s,，、]*$/.test(line)) return pick(line)
    }
    const runs = t.match(/[A-Ha-h]{2,}/g) || []
    if (runs.length) return pick(runs[0])
    const letters = [...new Set((t.match(/[A-Ha-h]/g) || []).map((c) => c.toUpperCase()))]
    return letters.sort().join('')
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
  constructor() {
    this.ws = null
    this.id = 0
    this.pending = new Map()
  }

  async connect() {
    const list = await (await fetch(CDP + '/json/list', { signal: AbortSignal.timeout(5000) })).json()
    const pages = list.filter((t) => t.type === 'page' && String(t.url).includes('doubao-chat'))
    const page = pages[pages.length - 1] || list.find((t) => t.type === 'page' && t.title === '豆包')
    if (!page) throw new Error('找不到豆包聊天页面，请确认豆包已打开')
    this.ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      this.ws.onopen = res
      this.ws.onerror = () => rej(new Error('连接豆包调试端口失败'))
    })
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.id && this.pending.has(m.id)) {
        this.pending.get(m.id)(m)
        this.pending.delete(m.id)
      }
    }
    this.ws.onclose = () => { this.ws = null }
  }

  async send(method, params = {}) {
    if (!this.ws) await this.connect()
    return new Promise((resolve, reject) => {
      const id = ++this.id
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP timeout: ${method}`))
      }, 15000)
      this.pending.set(id, (m) => {
        clearTimeout(timer)
        if (m.error) reject(new Error(m.error.message || JSON.stringify(m.error)))
        else resolve(m.result)
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'page evaluate failed')
    return r.result?.value
  }

  close() {
    try { this.ws?.close() } catch {}
    this.ws = null
  }
}

const cdp = new CDPClient()
let chain = Promise.resolve()
const cache = new Map()
let lastAskedAt = 0

// Rate limit: avoid rapid-fire questions that can trigger account risk control.
async function pacedAnswer(q) {
  const gap = 8000 + Math.floor(Math.random() * 4000)
  const wait = Math.max(0, lastAskedAt + gap - Date.now())
  if (wait > 0) await sleep(wait)
  lastAskedAt = Date.now()
  return handleAnswer(q)
}

async function lastAssistant() {
  const raw = await cdp.eval(`(() => {
    const nodes = [...document.querySelectorAll('[data-testid="receive_message"][data-message-role="assistant"]')]
    const last = nodes[nodes.length - 1]
    if (!last) return JSON.stringify({ id: '', text: '', streaming: false, none: true })
    const content = last.closest('[data-testid="message_content"]')
    const textEl = last.querySelector('[data-testid="message_text_content"]')
    return JSON.stringify({
      id: content?.getAttribute('data-message-id') || '',
      text: textEl?.innerText || '',
      streaming: textEl?.getAttribute('data-streaming') === 'true'
    })
  })()`)
  return JSON.parse(raw || '{}')
}

async function clearComposer() {
  await cdp.eval(`(() => { const el = document.querySelector('[contenteditable="true"]'); if (el) el.focus(); return !!el; })()`)
  // Ctrl+A then Backspace, only if there is text.
  const has = await cdp.eval(`(() => { const el = document.querySelector('[contenteditable="true"]'); return !!(el && (el.innerText || '').trim()); })()`)
  if (!has) return
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await sleep(200)
}

async function askDoubao(q) {
  const type = normType(q.type)
  const prompt = buildPrompt(q, type)

  await cdp.connect().catch(() => {})
  const before = await lastAssistant()

  await clearComposer()
  const focused = await cdp.eval(`(() => { const el = document.querySelector('[contenteditable="true"]'); if (!el) return false; el.focus(); return true; })()`)
  if (!focused) throw new Error('豆包输入框不可用（可能没登录或窗口未加载）')

  await cdp.send('Input.insertText', { text: prompt })
  await sleep(400)

  const sent = await cdp.eval(`(() => {
    const b = document.querySelector('button[aria-label="发送"]')
    if (!b) return false
    b.click()
    return true
  })()`)
  if (!sent) throw new Error('豆包发送按钮不可用')

  const started = Date.now()
  let stableSince = 0
  let lastText = ''
  while (Date.now() - started < MAX_WAIT) {
    await sleep(700)
    const cur = await lastAssistant()
    if (!cur || cur.none) continue
    if (before.id && cur.id === before.id) continue
    if (!cur.text) continue
    if (cur.text !== lastText) {
      lastText = cur.text
      stableSince = Date.now()
      continue
    }
    if (!cur.streaming && stableSince && Date.now() - stableSince > 1500) {
      return { text: cur.text, ms: Date.now() - started }
    }
  }
  if (lastText) return { text: lastText, ms: Date.now() - started, timeout: true }
  throw new Error('等待豆包回答超时')
}

async function askFallback(q) {
  if (!FALLBACK) throw new Error('no fallback configured')
  const res = await fetch(FALLBACK, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(q),
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) throw new Error('fallback HTTP ' + res.status)
  const data = await res.json()
  if (!data.answer) throw new Error(data.error || 'fallback empty')
  return data.answer
}

async function handleAnswer(q) {
  const key = `${q.type || ''}\n${q.title || ''}\n${q.options || ''}`
  if (cache.has(key)) return { ...cache.get(key), cached: true }
  const type = normType(q.type)
  const started = Date.now()
  try {
    const r = await askDoubao(q)
    const answer = parseAnswer(r.text, type)
    if (!answer) throw new Error('豆包返回空答案')
    const out = {
      question: q.title,
      answer,
      model: 'doubao',
      raw: r.text.slice(0, 500),
      ms: Date.now() - started,
      timeout: r.timeout || false,
    }
    cache.set(key, out)
    return out
  } catch (e) {
    if (!FALLBACK) throw e
    console.error('[doubao] failed:', e.message, '-> fallback')
    const answer = await askFallback(q)
    const out = {
      question: q.title,
      answer,
      model: 'fallback',
      error: `doubao: ${e.message}`,
      ms: Date.now() - started,
    }
    cache.set(key, out)
    return out
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    try {
      await cdp.connect()
      const info = await lastAssistant()
      return json(res, 200, { ok: true, service: 'doubao-bridge', cdp: true, messages: info.id ? 1 : 0, cached: cache.size })
    } catch (e) {
      return json(res, 200, { ok: false, service: 'doubao-bridge', error: String(e.message) })
    }
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })

  let raw = ''
  for await (const chunk of req) raw += chunk
  let q
  try { q = JSON.parse(raw || '{}') } catch { return json(res, 400, { error: 'invalid json' }) }
  if (!q.title) return json(res, 400, { error: 'title required' })

  const job = chain.then(() => pacedAnswer(q))
  chain = job.catch(() => {})
  try {
    const out = await job
    return json(res, 200, out)
  } catch (e) {
    return json(res, 500, { question: q.title, answer: '', error: String(e.message || e) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`doubao-bridge listening on http://127.0.0.1:${PORT} (CDP ${CDP})`)
})
