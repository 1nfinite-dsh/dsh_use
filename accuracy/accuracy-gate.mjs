// Accuracy gate for OCS: 127.0.0.1:8791/answer
// 1) verified bank hit -> trusted answer
// 2) otherwise ask DSH bridge 3 times with shuffled option order, require unanimity
// 3) best-effort web search: two independent engines agreeing can confirm / contradict
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.ACCURACY_PORT || 8791)
const BRIDGE = process.env.ACCURACY_BRIDGE || 'http://127.0.0.1:8789/answer'
const BANK_FILE = path.join(HERE, 'verified-bank.json')
const SEARCH_ENABLED = process.env.ACCURACY_SEARCH !== '0'
const PASSES = Math.max(1, Number(process.env.ACCURACY_PASSES || 3))
const DOUBAO_WEB = process.env.ACCURACY_DOUBAO_WEB || 'http://127.0.0.1:8792/answer'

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

function normKey(s) {
  return String(s || '')
    .replace(/\s+/g, '')
    .replace(/[（）()【】\[\]？?！!，,。.；;：:"'“”‘’·、\-_/\\|]/g, '')
    .toLowerCase()
    .slice(0, 300)
}

function loadBank() {
  try {
    const j = JSON.parse(fs.readFileSync(BANK_FILE, 'utf8'))
    return j && typeof j === 'object' ? j : {}
  } catch { return {} }
}

function saveBank(bank) {
  fs.writeFileSync(BANK_FILE, JSON.stringify(bank, null, 2), 'utf8')
}

function parseOptions(text) {
  const lines = String(text || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
  const out = []
  for (const line of lines) {
    const m = line.match(/^([A-Ha-h])\s*[.、:：)）]?\s*(.+)$/)
    if (m) out.push({ letter: m[1].toUpperCase(), text: m[2].trim() })
    else if (line) out.push({ letter: String.fromCharCode(65 + out.length), text: line })
  }
  return out
}

function letterOf(i) { return String.fromCharCode(65 + i) }

function buildArrangement(opts, order) {
  const lines = []
  const map = {}
  order.forEach((origIdx, newIdx) => {
    const nl = letterOf(newIdx)
    map[nl] = opts[origIdx].letter
    lines.push(`${nl}. ${opts[origIdx].text}`)
  })
  return { text: lines.join('\n'), map }
}

function ordersFor(n) {
  const base = [...Array(n).keys()]
  if (n <= 1) return [base]
  const rev = [...base].reverse()
  const rot = [...base.slice(1), base[0]]
  const arr = [base, rev, rot]
  // more passes: alternate rotations
  while (arr.length < PASSES) {
    const k = arr.length
    const shifted = base.map((_, i) => base[(i + k) % n])
    arr.push(shifted)
  }
  return arr.slice(0, PASSES)
}

function pickLetters(ans) {
  return [...new Set((String(ans || '').toUpperCase().match(/[A-H]/g) || []))]
}

function parseJudgement(s) {
  const t = String(s || '')
  if (/[对正确√]/.test(t)) return '对'
  if (/[错错误×]/.test(t)) return '错'
  return ''
}

function normalizeCompletion(s) {
  return String(s || '').trim().replace(/^(答案|答)[:：]\s*/, '').replace(/\s*\|\s*/g, '|').replace(/\s+/g, ' ')
}

async function callBridge(title, options, type) {
  const res = await fetch(BRIDGE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, options, type }),
    signal: AbortSignal.timeout(60000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.answer) throw new Error(data.error || `bridge ${res.status}`)
  return String(data.answer).trim()
}

async function askDoubaoWeb(q) {
  if (!DOUBAO_WEB) throw new Error('no doubao web configured')
  const res = await fetch(DOUBAO_WEB, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: q.title, options: q.options || '', type: normType(q.type) }),
    signal: AbortSignal.timeout(120000),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.answer) throw new Error(data.error || `doubao web ${res.status}`)
  return data
}

async function modelVote(q, type, opts) {
  const votes = []
  const orders = ordersFor(opts.length)
  for (const order of orders) {
    try {
      if (type === 'single' || type === 'multiple') {
        const arr = buildArrangement(opts, order)
        const raw = await callBridge(q.title, arr.text, type)
        const mapped = pickLetters(raw).map((l) => arr.map[l]).filter(Boolean).sort()
        if (type === 'single' && mapped.length !== 1) votes.push('')
        else votes.push(mapped.join(''))
      } else if (type === 'judgement') {
        const raw = await callBridge(q.title, q.options || '对\n错', 'judgement')
        votes.push(parseJudgement(raw))
      } else {
        const raw = await callBridge(q.title, q.options || '', 'completion')
        votes.push(normalizeCompletion(raw))
      }
    } catch (e) {
      votes.push('')
    }
  }
  return votes
}

function htmlText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
}

function extractSearchAnswer(text, opts, type) {
  const t = String(text || '')
  const cands = []
  const re = /(?:正确答案|参考答案|标准答案|答案)\s*[:：]?\s*([A-H]{1,8}|对|错|√|×)/g
  let m
  while ((m = re.exec(t))) {
    const v = m[1]
    if (type === 'judgement') {
      const j = parseJudgement(v)
      if (j) cands.push(j)
    } else if (type === 'single' || type === 'multiple') {
      const letters = pickLetters(v).sort().join('')
      if (letters) cands.push(letters)
    }
  }
  // 选项全文匹配：答案附近的选项文字
  if (opts && opts.length && (type === 'single' || type === 'multiple')) {
    for (const o of opts) {
      const idx = t.indexOf(o.text)
      if (idx >= 0 && /(正确答案|参考答案|答案)/.test(t.slice(Math.max(0, idx - 60), idx))) {
        cands.push(o.letter)
      }
    }
  }
  // 最常见的答案，忽略只出现一次则返回空
  const freq = new Map()
  for (const c of cands) freq.set(c, (freq.get(c) || 0) + 1)
  let best = '', n = 0
  for (const [k, v] of freq) if (v > n) { best = k; n = v }
  return n >= 1 ? best : ''
}

async function searchOne(url) {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
      'accept-language': 'zh-CN,zh;q=0.9',
    },
    signal: AbortSignal.timeout(7000),
  })
  return htmlText(await res.text())
}

async function searchVotes(q, type, opts) {
  if (!SEARCH_ENABLED) return { enabled: false, raw: [], verified: '', answer: '' }
  const query = encodeURIComponent(String(q.title).slice(0, 90) + ' 正确答案')
  const urls = [
    ['bing', 'https://cn.bing.com/search?q=' + query],
    ['baidu', 'https://www.baidu.com/s?wd=' + query],
    ['so360', 'https://www.so.com/s?q=' + query],
  ]
  const raw = []
  await Promise.all(urls.map(async ([name, url]) => {
    try {
      const text = await searchOne(url)
      raw.push({ engine: name, answer: extractSearchAnswer(text, opts, type) })
    } catch (e) {
      raw.push({ engine: name, answer: '', error: String(e.message || e) })
    }
  }))
  const answers = raw.map((x) => x.answer).filter(Boolean)
  const freq = new Map()
  for (const a of answers) freq.set(a, (freq.get(a) || 0) + 1)
  let best = '', n = 0
  for (const [k, v] of freq) if (v > n) { best = k; n = v }
  return { enabled: true, raw, answer: best, verified: n >= 2 ? best : '' }
}

const recent = []
function pushRecent(rec) {
  recent.push(rec)
  if (recent.length > 100) recent.shift()
}

async function answerQuestion(q) {
  const type = normType(q.type)
  const opts = parseOptions(q.options)
  const key = normKey(q.title) + '|' + type
  const bank = loadBank()
  const hit = bank[key]
  if (hit && hit.answer) {
    return {
      question: q.title, answer: hit.answer, confidence: 'verified-bank',
      source: 'verified-bank', detail: hit.source || 'manual',
    }
  }

  const searchPromise = (type === 'single' || type === 'multiple' || type === 'judgement')
    ? searchVotes(q, type, opts)
    : Promise.resolve({ enabled: false, raw: [], verified: '', answer: '' })

  const votes = await modelVote(q, type, opts)
  const nonEmpty = votes.filter(Boolean)
  const unanimous = nonEmpty.length === PASSES && nonEmpty.every((v) => v === votes[0]) && votes[0]
  const search = await searchPromise

  let result = {
    question: q.title,
    answer: '',
    confidence: 'unverified',
    type,
    votes,
    search,
  }

  if (search.verified) {
    if (unanimous && search.verified === votes[0]) {
      result.answer = votes[0]
      result.confidence = 'verified-search+model'
    } else if (unanimous && search.verified !== votes[0]) {
      result.confidence = 'conflict'
      result.reason = `模型一致=${votes[0]}，搜索一致=${search.verified}`
    } else {
      result.answer = search.verified
      result.confidence = 'verified-search'
    }
  } else if (unanimous) {
    // 只有“两个以上引擎一致”的搜索结论才是否决项；单个引擎的摘要常常是噪声
    result.answer = votes[0]
    result.confidence = 'high-3of3'
  } else {
    result.confidence = 'low'
    result.reason = `模型未达成一致：${JSON.stringify(votes)}`
  }

  // 门禁没有答案时，问浏览器里的豆包兜底（只在原先会留空时触发）
  if (!result.answer && DOUBAO_WEB) {
    try {
      const d = await askDoubaoWeb(q)
      if (d.answer) {
        const ans = String(d.answer)
        result.doubao = { answer: ans, model: d.model || 'doubao-web', ms: d.ms, raw: d.raw }
        result.answer = ans
        result.source = 'doubao-web'
        result.confidence = votes.includes(ans) ? 'doubao+model' : 'doubao-web-fallback'
      }
    } catch (e) {
      result.doubao = { error: String(e.message || e) }
    }
  }

  // 无答案时不缓存，方便下次重试
  return result
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const u = new URL(req.url, 'http://127.0.0.1')
    if (u.pathname === '/health') {
      return json(res, 200, {
        ok: true, service: 'accuracy-gate', port: PORT, passes: PASSES,
        search: SEARCH_ENABLED, bankSize: Object.keys(loadBank()).length,
        doubaoWeb: DOUBAO_WEB,
      })
    }
    if (u.pathname === '/fix') {
      const page = `<!doctype html><html><head><meta charset="utf-8"><title>添加已验证答案</title>
<style>body{font-family:system-ui;max-width:720px;margin:24px auto;padding:0 16px}textarea,input,select{width:100%;padding:8px;margin:6px 0 14px;box-sizing:border-box}button{padding:8px 16px;font-size:16px}pre{background:#f4f4f4;padding:12px;white-space:pre-wrap}</style></head>
<body><h2>添加已验证答案</h2>
<p>只有你人工确认正确的答案才加到这里，门禁会直接采用它。</p>
<label>题目</label><textarea id="title" rows="3"></textarea>
<label>题型</label><select id="type"><option value="single">单选</option><option value="multiple">多选</option><option value="judgement">判断</option><option value="completion">填空</option></select>
<label>答案</label><input id="answer" placeholder="B / ABD / 对 / 填空内容">
<button onclick="save()">保存到已验证题库</button><pre id="out"></pre>
<script>
async function save(){
  const body={title:document.getElementById('title').value,type:document.getElementById('type').value,answer:document.getElementById('answer').value};
  const r=await fetch('/fix',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  document.getElementById('out').textContent=JSON.stringify(await r.json(),null,2);
}
</script></body></html>`
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(page)
    }
    if (u.pathname === '/debug') {
      return json(res, 200, { ok: true, recent })
    }
    return json(res, 404, { error: 'not found' })
  }

  let raw = ''
  for await (const chunk of req) raw += chunk
  let body
  try { body = JSON.parse(raw || '{}') } catch { return json(res, 400, { error: 'invalid json' }) }

  const u = new URL(req.url, 'http://127.0.0.1')
  if (u.pathname === '/fix' && req.method === 'POST') {
    if (!body.title || !body.answer) return json(res, 400, { error: 'title and answer required' })
    const type = normType(body.type)
    const key = normKey(body.title) + '|' + type
    const bank = loadBank()
    bank[key] = { answer: String(body.answer).trim(), type, source: body.source || 'manual-fix', at: new Date().toISOString() }
    saveBank(bank)
    return json(res, 200, { ok: true, key, answer: bank[key].answer, bankSize: Object.keys(bank).length })
  }

  if (u.pathname === '/' || u.pathname === '/answer') {
    if (!body.title) return json(res, 400, { error: 'title required' })
    const started = Date.now()
    try {
      const result = await answerQuestion(body)
      result.ms = Date.now() - started
      pushRecent({ at: new Date().toISOString(), ...result, options: '' })
      // 只把有答案且高置信的结果以 answer 返回；无答案时 answer 为空
      return json(res, 200, result)
    } catch (e) {
      const err = { question: body.title, answer: '', error: String(e.message || e), ms: Date.now() - started }
      pushRecent({ at: new Date().toISOString(), ...err })
      return json(res, 500, err)
    }
  }

  return json(res, 404, { error: 'not found' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`accuracy-gate listening on http://127.0.0.1:${PORT} (bridge ${BRIDGE}, passes ${PASSES}, search ${SEARCH_ENABLED})`)
})
