#!/usr/bin/env node
/**
 * ocs-answer-mcp — MCP stdio server for OCS / 学习通 quiz answering.
 *
 * Backends:
 *   1. Local DSH bridge (default): http://127.0.0.1:8789/answer
 *   2. Any OpenAI-compatible API: set OCS_LLM_BASE_URL + OCS_LLM_API_KEY + OCS_LLM_MODEL
 */
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BRIDGE_URL = (process.env.OCS_BRIDGE_URL || 'http://127.0.0.1:8789/answer').replace(/\/+$/, '')
const LLM_BASE = (process.env.OCS_LLM_BASE_URL || '').replace(/\/+$/, '')
const LLM_KEY = process.env.OCS_LLM_API_KEY || ''
const LLM_MODEL = process.env.OCS_LLM_MODEL || 'deepseek-chat'
const VERSION = '1.0.0'

function log(...args) {
  process.stderr.write(`[ocs-answer-mcp] ${args.join(' ')}\n`)
}

function normType(type) {
  const t = String(type || '').trim().toLowerCase()
  if (['single', '单选', '单选题'].includes(t)) return 'single'
  if (['multiple', '多选', '多选题'].includes(t)) return 'multiple'
  if (['judgement', 'judge', '判断', '判断题', 'truefalse'].includes(t)) return 'judgement'
  if (['completion', 'fill', '填空', '填空题'].includes(t)) return 'completion'
  return 'single'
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

async function callBridge(q) {
  const res = await fetch(BRIDGE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: q.title, options: q.options || '', type: normType(q.type) }),
    signal: AbortSignal.timeout(120000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `bridge HTTP ${res.status}`)
  if (!data.answer) throw new Error(data.error || 'bridge returned an empty answer')
  return { answer: String(data.answer), backend: `dsh-bridge (${BRIDGE_URL})`, raw: data }
}

async function callOpenAI(q) {
  const type = normType(q.type)
  const user =
    `题型：${type}\n题干：${q.title}\n` +
    (q.options ? `选项：\n${q.options}\n` : '') +
    '只输出最终答案。'
  const res = await fetch(`${LLM_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(LLM_KEY ? { authorization: `Bearer ${LLM_KEY}` } : {}),
    },
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: 'system', content: systemPrompt(type) },
        { role: 'user', content: user },
      ],
      temperature: 0.1,
      max_tokens: 512,
      stream: false,
    }),
    signal: AbortSignal.timeout(120000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error?.message || `LLM HTTP ${res.status}`)
  const text = data?.choices?.[0]?.message?.content || ''
  const answer = parseAnswer(text, type)
  if (!answer) throw new Error('LLM returned an empty answer')
  return { answer, backend: `openai (${LLM_BASE} / ${LLM_MODEL})`, raw: data }
}

async function answer(q) {
  if (!q || !String(q.title || '').trim()) throw new Error('title is required')
  return LLM_BASE ? callOpenAI(q) : callBridge(q)
}

async function health() {
  if (LLM_BASE) {
    return {
      ok: true,
      backend: 'openai',
      baseUrl: LLM_BASE,
      model: LLM_MODEL,
      keyConfigured: Boolean(LLM_KEY),
    }
  }
  const url = BRIDGE_URL.replace(/\/answer$/, '/health')
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) })
    const data = await res.json()
    return { ok: Boolean(data.ok), backend: 'dsh-bridge', url, detail: data }
  } catch (e) {
    return { ok: false, backend: 'dsh-bridge', url, error: String(e?.message || e) }
  }
}

function bankConfig() {
  return [{
    name: 'DSH-AI',
    url: BRIDGE_URL,
    method: 'post',
    type: 'GM_xmlhttpRequest',
    contentType: 'json',
    responseType: 'json',
    headers: { 'Content-Type': 'application/json' },
    data: { title: '${title}', options: '${options}', type: '${type}' },
    handler: 'return (res)=> [[res.question, res.answer]]',
  }]
}

async function installPlugin(targetDir) {
  const src = path.join(PKG_ROOT, 'plugin')
  const dest = targetDir
    ? path.resolve(targetDir)
    : path.join(os.homedir(), '.dsh', 'ocs-toolkit', 'plugin')
  await fs.mkdir(path.dirname(dest), { recursive: true })
  await fs.rm(dest, { recursive: true, force: true })
  await fs.cp(src, dest, { recursive: true })
  return {
    path: dest,
    steps: [
      '打开 DSH → 设置 → 插件 → 添加插件（Add plugin）',
      `选择目录：${dest}`,
      '启用「OCS 答题服务」，然后重启 DSH（或等热加载完成）',
      `浏览器打开 http://127.0.0.1:8789/health 应看到 "ok": true`,
    ],
    bankConfig: bankConfig(),
  }
}

const TOOLS = [
  {
    name: 'answer_question',
    description: '回答一道 OCS/学习通题目。默认走本机 DSH 模型桥（127.0.0.1:8789），也可用 OpenAI 兼容接口。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '题干' },
        options: { type: 'string', description: '选项，每行一个，例如 "A. ...\\nB. ..."' },
        type: {
          type: 'string',
          enum: ['single', 'multiple', 'judgement', 'completion'],
          description: '题型：单选/多选/判断/填空',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'answer_batch',
    description: '批量回答多道题，按顺序返回。',
    inputSchema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              options: { type: 'string' },
              type: { type: 'string' },
            },
            required: ['title'],
          },
        },
      },
      required: ['questions'],
    },
  },
  {
    name: 'backend_health',
    description: '检查答题后端是否可用（DSH 桥或 OpenAI 接口）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_ocs_config',
    description: '返回可直接粘贴到 OCS「题库配置」里的 JSON。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'install_dsh_plugin',
    description: '把 DSH 答题插件复制到本机目录，并返回在 DSH 里安装的步骤。',
    inputSchema: {
      type: 'object',
      properties: {
        targetDir: { type: 'string', description: '可选，插件安装目录；默认 ~/.dsh/ocs-toolkit/plugin' },
      },
    },
  },
]

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError }
}

async function callTool(name, args) {
  if (name === 'answer_question') {
    const r = await answer(args || {})
    return textResult(JSON.stringify({ answer: r.answer, backend: r.backend }, null, 2))
  }
  if (name === 'answer_batch') {
    const list = Array.isArray(args?.questions) ? args.questions : []
    const out = []
    for (const q of list) {
      try {
        const r = await answer(q)
        out.push({ title: q.title, answer: r.answer, ok: true })
      } catch (e) {
        out.push({ title: q.title, answer: '', ok: false, error: String(e?.message || e) })
      }
    }
    return textResult(JSON.stringify(out, null, 2))
  }
  if (name === 'backend_health') {
    return textResult(JSON.stringify(await health(), null, 2))
  }
  if (name === 'get_ocs_config') {
    return textResult(JSON.stringify(bankConfig(), null, 2))
  }
  if (name === 'install_dsh_plugin') {
    const r = await installPlugin(args?.targetDir)
    return textResult(JSON.stringify(r, null, 2))
  }
  throw new Error(`unknown tool: ${name}`)
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

async function handle(msg) {
  const { id, method, params } = msg || {}
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ocs-answer-mcp', version: VERSION },
      },
    })
    return
  }
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} })
    return
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
    return
  }
  if (method === 'tools/call') {
    try {
      const result = await callTool(params?.name, params?.arguments || {})
      send({ jsonrpc: '2.0', id, result })
    } catch (e) {
      send({ jsonrpc: '2.0', id, result: textResult(String(e?.message || e), true) })
    }
    return
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } })
  }
}

let pending = 0
let closed = false
let exitTimer

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    log('ignoring non-JSON line')
    return
  }
  pending++
  handle(msg)
    .catch((e) => log('handler error:', String(e?.stack || e)))
    .finally(() => {
      pending--
      if (closed && pending === 0) process.exit(0)
    })
})
rl.on('close', () => {
  closed = true
  if (pending === 0) process.exit(0)
  // Safety valve if a backend call never settles.
  exitTimer = setTimeout(() => process.exit(0), 130000)
  exitTimer.unref?.()
})

log(`ready (backend: ${LLM_BASE ? 'openai ' + LLM_BASE : BRIDGE_URL})`)
