// Fixed-port local answer server for OCS: http://127.0.0.1:8789/answer
// Uses the DSH LLM service (same account/model as this app), no API key needed.

import { createServer } from 'node:http'

export const inject = ['llm']

const HOST = '127.0.0.1'
const PORT = 8789
const PROVIDER = 'deepseek-account'
const MODEL = 'deepseek-flash'

const cache = new Map()
const CACHE_MAX = 800

function send(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 200_000) {
        reject(new Error('body too large'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch (e) { reject(e) }
    })
    req.on('error', reject)
  })
}

function systemPrompt(type) {
  const base = '你是答题助手，只输出答案本身。禁止解释、禁止标点、禁止“答案：”之类的前缀。\n'
  if (type === 'multiple') {
    return base + '多选题：逐项独立判断每个选项是否成立，只勾选确定正确的。最终只输出选项字母连写，例如 ABD，不要分隔符、不要空格。\n'
  }
  if (type === 'judgement') {
    return base + '判断题：只输出“对”或“错”一个字。\n'
  }
  if (type === 'completion') {
    return base + '填空题：只输出要填的内容；多个空用竖线 | 分隔，不要写序号。\n'
  }
  return base + '单选题：只输出一个选项字母，例如 A。\n'
}

function parseAnswer(text, type) {
  const t = String(text || '').trim()
  if (!t) return ''
  if (type === 'multiple') {
    const letters = [...new Set((t.match(/[A-Ha-h]/g) || []).map((c) => c.toUpperCase()))]
    return letters.sort().join('')
  }
  if (type === 'judgement') {
    if (/[对正确√]/.test(t)) return '对'
    if (/[错错误×]/.test(t)) return '错'
    if (/^[A]$/i.test(t)) return '对'
    if (/^[B]$/i.test(t)) return '错'
    return t.slice(0, 2)
  }
  if (type === 'completion') {
    return t.replace(/^(答案|答)[:：]\s*/, '').replace(/\s*\|\s*/g, '|')
  }
  const letters = t.match(/[A-Ha-h]/g) || []
  if (letters.length) return letters[0].toUpperCase()
  return t.slice(0, 20)
}

async function ask(ctx, payload) {
  const type = String(payload.type || 'single')
  const title = String(payload.title || '').trim()
  const options = String(payload.options || '').trim()
  if (!title) throw new Error('empty title')

  const user =
    `题型：${type}\n题干：${title}\n` +
    (options ? `选项：\n${options}\n` : '') +
    '只输出最终答案。'

  let out = ''
  let failure = ''
  for await (const chunk of ctx.llm.stream({
    provider: PROVIDER,
    model: MODEL,
    messages: [
      { role: 'system', content: [{ type: 'text', text: systemPrompt(type) }] },
      { role: 'user', content: [{ type: 'text', text: user }] },
    ],
  })) {
    if (chunk.type === 'text-delta') out += chunk.text
    if (chunk.type === 'finish' && chunk.kind === 'error') failure = JSON.stringify(chunk.failure || {})
    if (chunk.type === 'finish' && chunk.kind === 'aborted') failure = 'aborted'
  }
  if (failure) throw new Error(failure)
  return { raw: out, answer: parseAnswer(out, type) }
}

export function apply(ctx) {
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return send(res, 200, {
        ok: true,
        service: 'ocs-answer-server',
        provider: PROVIDER,
        model: MODEL,
        cached: cache.size,
      })
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'POST, GET, OPTIONS',
      })
      return res.end()
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' })

    let payload
    try { payload = await readBody(req) } catch (e) {
      return send(res, 400, { error: 'invalid json' })
    }

    const key = `${payload.type || ''}\n${payload.title || ''}\n${payload.options || ''}`
    if (cache.has(key)) return send(res, 200, { ...cache.get(key), cached: true })

    const started = Date.now()
    try {
      const { answer } = await ask(ctx, payload)
      const result = {
        question: payload.title || '',
        answer,
        model: MODEL,
        ms: Date.now() - started,
      }
      if (answer) {
        cache.set(key, result)
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
      }
      return send(res, 200, result)
    } catch (e) {
      return send(res, 500, {
        question: payload.title || '',
        answer: '',
        error: String(e && e.message ? e.message : e),
        ms: Date.now() - started,
      })
    }
  })

  ctx.effect(() => {
    const onError = (e) => ctx.logger?.warn?.(`ocs-answer-server: ${e.message}`)
    server.on('error', onError)
    server.listen(PORT, HOST)
    return () => new Promise((resolve) => server.close(resolve))
  })
}
