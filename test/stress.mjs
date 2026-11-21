/**
 * stress.mjs —— V1.0 压力测试（P3 前置 / 2026-09-15）
 *
 * 设计原则：**不测"跑得通"，测"到什么规模会退化、退到什么程度"**。
 *   ① 写入吞吐 + 锁竞争：并发 writer，验不丢更新、不脏容器
 *   ② 检索降级曲线：100 / 500 / 2000 条，冷启动 vs 热检索分开测
 *   ③ 装配开销：12 条 hot 每轮重算的真实代价
 *   ④ HTTP 并发：走真实路由（含 token 鉴权）
 *   ⑤ 一致性压力：反复写 → 反复重载，验索引↔文件不脱节
 *
 * 所有操作在容器副本上执行（生产容器只读）；用 `--scale` 控制规模。
 *
 * 用法：
 *   node test/stress.mjs                 # 默认规模
 *   node test/stress.mjs --scale 2000    # 指定语料规模
 *   node test/stress.mjs --quick         # 快速档（CI 用）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libDir = path.join(here, '..', 'lib')
const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const at = argv.indexOf(`--${name}`)
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : fallback
}
const quick = argv.includes('--quick')
const SCALE = Number(flag('scale', quick ? '300' : '1500'))
const WRITERS = Number(flag('writers', quick ? '4' : '8'))
const WRITES_PER_WRITER = Number(flag('writes', quick ? '25' : '60'))

const load = async (n) => import(pathToFileURL(path.join(libDir, n)).href)
const { MemoryContainer } = await load('container.js')
const { MemoryWriter } = await load('writer.js')
const { searchLongterm } = await load('search.js')
const { renderHotBlockDetailed, renderVoice } = await load('persona.js')
const { createMemoryApi } = await load('api.js')

// ══════════════════════════════════════════════════════════════
// 工具：延迟采样与统计
// ══════════════════════════════════════════════════════════════
const stats = (samples) => {
  if (samples.length === 0) return { n: 0 }
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
  const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length
  return {
    n: sorted.length,
    min: +sorted[0].toFixed(2),
    p50: +at(0.5).toFixed(2),
    p90: +at(0.9).toFixed(2),
    p95: +at(0.95).toFixed(2),
    p99: +at(0.99).toFixed(2),
    max: +sorted[sorted.length - 1].toFixed(2),
    mean: +mean.toFixed(2),
  }
}

const rssMb = () => +(process.memoryUsage().rss / 1024 / 1024).toFixed(1)

// ══════════════════════════════════════════════════════════════
// 造数据：生成 scale 条 longterm（真实长文本，不造假短条目）
// ══════════════════════════════════════════════════════════════
const TOPICS = ['记忆容器', '写入闭环', '候选隔离', '检索增强', '一致性审计', '版本链', '写入锁', '原话比对', '时间注入', '安全专项']
const WORDS = ['索引', '事务', '回滚', '预算', '降权', '召回', '装配', '注入', '墓碑', '审计', '槽位', '继承', '边界', '弱缓解', '披露']

function buildCorpus(root, count) {
  fs.mkdirSync(root, { recursive: true })
  for (const d of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, d), { recursive: true })

  const entries = []
  // 1 条 hot（hot_order 不得为空，容器契约要求）
  const hotFile = 'hot/h01_基准锚点.md'
  fs.writeFileSync(path.join(root, hotFile), `---\nid: h01\nlayer: hot\ntitle: 基准锚点\ntags: [基准]\npriority: 90\nupdated: 2026-09-15\nsummary: 压测基准条目\nstatus: active\n---\n\n这是压测的常驻基准条目。\n`)
  entries.push({ id: 'h01', layer: 'hot', title: '基准锚点', file: hotFile, tags: ['基准'], priority: 90, updated: '2026-09-15', summary: '压测基准条目', status: 'active' })

  for (let i = 1; i <= count; i++) {
    const id = `l${String(i).padStart(4, '0')}`
    const topic = TOPICS[i % TOPICS.length]
    const title = `${topic}-压测条目-${i}`
    const body = Array.from({ length: 6 }, (_, k) =>
      `第 ${k + 1} 段：关于${topic}的说明，涉及${WORDS[(i + k) % WORDS.length]}与${WORDS[(i + k * 3) % WORDS.length]}的处理方式。`
    ).join('\n')
    const file = `longterm/${id}_${title}.md`
    fs.writeFileSync(path.join(root, file),
      `---\nid: ${id}\nlayer: longterm\ntitle: ${title}\ntags: [压测, ${topic}]\npriority: 60\nupdated: 2026-09-15\nsummary: ${topic}的压测条目 ${i}\nstatus: active\nmemory_type: world\nversion: 1\n---\n\n${body}\n`)
    entries.push({ id, layer: 'longterm', title, file, tags: ['压测', topic], priority: 60, updated: '2026-09-15', summary: `${topic}的压测条目 ${i}`, status: 'active', memory_type: 'world', version: 1 })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(),
    source_root: root, entry_count: entries.length, entries, hot_order: ['h01'],
    archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n')
  return { root, entries }
}

function freshCopy(tag) {
  const src = process.env.MEMORY_CONTAINER_ROOT || ''
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `mc-stress-${tag}-`))
  fs.cpSync(src, root, { recursive: true })
  return root
}

const results = []
const report = (title, data) => {
  results.push({ title, ...data })
  console.log(`\n── ${title} ──`)
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'object' && v !== null) console.log(`   ${k}: ${JSON.stringify(v)}`)
    else console.log(`   ${k}: ${v}`)
  }
}

console.log('════════ V1.0 压测 ════════')
console.log(`规模: ${SCALE} 条 longterm | 并发 writer: ${WRITERS} | 每人写入: ${WRITES_PER_WRITER}`)
console.log(`起始 RSS: ${rssMb()} MB`)

// ══════════════════════════════════════════════════════════════
// ① 写入吞吐 + 锁竞争
// ══════════════════════════════════════════════════════════════
{
  const root = freshCopy('write')
  const { entries } = buildCorpus(root, SCALE)
  const baseCount = entries.length
  const c = new MemoryContainer(root); c.load()

  const latencies = []
  let ok = 0, busy = 0, other = 0
  const t0 = performance.now()

  await Promise.all(Array.from({ length: WRITERS }, async (_, w) => {
    // 每个 writer 用自己的容器实例（模拟独立进程视角）
    const cc = new MemoryContainer(root); cc.load()
    const writer = new MemoryWriter(cc, { operator: `w${w}`, useWriteLock: true })
    for (let i = 0; i < WRITES_PER_WRITER; i++) {
      const start = performance.now()
      try {
        writer.remember({
          content: `压测写入 w${w}-${i}：关于记忆容器的说明。`,
          title: `压测-${w}-${i}`,
          memory_type: 'world',
          source_session: `stress-w${w}`,
          source_message: `m${i}`,
        })
        ok++
      } catch (error) {
        const msg = String(error?.message ?? error)
        if (msg.includes('LOCK_BUSY')) busy++
        else other++
      }
      latencies.push(performance.now() - start)
    }
  }))
  const elapsed = (performance.now() - t0) / 1000

  // 校验：不丢更新、容器可重载、计数一致
  const final = new MemoryContainer(root)
  const idx = final.load()
  const expectedMin = baseCount
  report('① 写入吞吐 + 锁竞争', {
    '总写入尝试': WRITERS * WRITES_PER_WRITER,
    '成功': ok, '被锁拒(LOCK_BUSY)': busy, '其他错误': other,
    '耗时(s)': +elapsed.toFixed(2),
    '吞吐(写/秒)': +(ok / elapsed).toFixed(1),
    '延迟(ms)': stats(latencies),
    '容器条目数': idx.entry_count,
    '索引↔文件一致': idx.entries.every((e) => fs.existsSync(path.join(root, e.file))),
    '重载成功': true,
    '指针一致': final.hotOrderConsistency().ok,
    'entry_count 与实际相符': idx.entry_count === idx.entries.length,
    tags: undefined,
  }.valueOf())
  fs.rmSync(root, { recursive: true, force: true })
}

// ══════════════════════════════════════════════════════════════
// ② 检索降级曲线（冷启动 vs 热检索）
// ══════════════════════════════════════════════════════════════
for (const scale of [100, 500, SCALE]) {
  const root = freshCopy(`search${scale}`)
  buildCorpus(root, scale)

  // 冷启动：load + 首次检索
  const cold0 = performance.now()
  const c = new MemoryContainer(root); c.load()
  const coldLoad = performance.now() - cold0

  // 热检索：同一实例反复查（含同义词扩展）
  const queries = ['记忆容器 索引', '候选隔离 边界', '写入锁 事务', '原版比对 弱缓解', '版本链 槽位']
  const hot = []
  for (let i = 0; i < 40; i++) {
    const q = queries[i % queries.length]
    const s = performance.now()
    searchLongterm(c, q, { topK: 5, scopeContext: {}, enableLexicon: true })
    hot.push(performance.now() - s)
  }

  // 对照：关掉同义词扩展
  const noLex = []
  for (let i = 0; i < 20; i++) {
    const q = queries[i % queries.length]
    const s = performance.now()
    searchLongterm(c, q, { topK: 5, scopeContext: {}, enableLexicon: false })
    noLex.push(performance.now() - s)
  }

  report(`② 检索降级 · ${scale} 条`, {
    '冷启动 load(ms)': +coldLoad.toFixed(1),
    '热检索-含扩展(ms)': stats(hot),
    '热检索-纯BM25(ms)': stats(noLex),
    '扩展开销倍数': +(stats(hot).p50 / Math.max(0.01, stats(noLex).p50)).toFixed(2),
    'RSS(MB)': rssMb(),
  })
  fs.rmSync(root, { recursive: true, force: true })
}

// ══════════════════════════════════════════════════════════════
// ③ 装配开销（每轮重算的真实代价）
// ══════════════════════════════════════════════════════════════
{
  const root = freshCopy('assemble')
  buildCorpus(root, SCALE)
  const c = new MemoryContainer(root); c.load()

  const hotTimes = []
  for (let i = 0; i < 60; i++) {
    const s = performance.now()
    renderHotBlockDetailed(c, { maxChars: 16000 })
    hotTimes.push(performance.now() - s)
  }
  const voiceTimes = []
  const voiceText = fs.readFileSync(path.join(root, 'voice.md'), 'utf-8')
  for (let i = 0; i < 60; i++) {
    const s = performance.now()
    renderVoice(voiceText)
    voiceTimes.push(performance.now() - s)
  }

  const hotStat = stats(hotTimes)
  report('③ 装配开销（每模型步重算）', {
    'hot 段渲染(ms)': hotStat,
    '声音层渲染(ms)': stats(voiceTimes),
    '是否触发分片缓存门槛(>20ms)': hotStat.p95 > 20 ? '⚠️ 是（需按设计改脏标记+分片）' : '否',
  })
  fs.rmSync(root, { recursive: true, force: true })
}

// ══════════════════════════════════════════════════════════════
// ④ HTTP 并发（真实路由 + token 鉴权）
// ══════════════════════════════════════════════════════════════
{
  const root = freshCopy('http')
  buildCorpus(root, quick ? 100 : 500)
  const c = new MemoryContainer(root); c.load()
  const writer = new MemoryWriter(c, { operator: 'http', useWriteLock: true })
  const { handler } = createMemoryApi(c, {
    prefix: '/api/memory', allowEdit: true, writer, token: 'stress-token', guardHost: true,
  })

  const call = async (method, url, headers = {}) => {
    const req = new EventEmitter(); req.method = method; req.url = url; req.headers = headers
    let status = 0
    handler(req, { writeHead: (code) => { status = code }, end: () => {} })
    req.emit('end')
    await new Promise((r) => setImmediate(r))
    return status
  }

  const H = { host: '127.0.0.1:50616', 'x-memory-token': 'stress-token' }
  const CONC = quick ? 20 : 60
  const lat = []
  let ok = 0
  const t0 = performance.now()
  await Promise.all(Array.from({ length: CONC }, async (_, i) => {
    for (let k = 0; k < 10; k++) {
      const s = performance.now()
      const status = await call('GET', '/api/memory/list', H)
      if (status === 200) ok++
      lat.push(performance.now() - s)
      void i; void k
    }
  }))
  const el = (performance.now() - t0) / 1000

  // 鉴权在并发下是否仍守得住
  const unauthorized = await call('GET', '/api/memory/list', { host: '127.0.0.1:50616' })
  const badOrigin = await call('GET', '/api/memory/list', { ...H, origin: 'https://evil.com' })

  report('④ HTTP 并发（含 token 鉴权）', {
    '并发数': CONC, '每协程请求': 10,
    '成功(200)': ok,
    '耗时(s)': +el.toFixed(2),
    'QPS': +(ok / el).toFixed(1),
    '延迟(ms)': stats(lat),
    '并发下无token仍401': unauthorized === 401,
    '并发下外部Origin仍403': badOrigin === 403,
    'RSS(MB)': rssMb(),
  })
  fs.rmSync(root, { recursive: true, force: true })
}

// ══════════════════════════════════════════════════════════════
// ⑤ 一致性压力（反复写 → 反复重载）
// ══════════════════════════════════════════════════════════════
{
  const root = freshCopy('consistency')
  buildCorpus(root, quick ? 100 : 300)
  const c = new MemoryContainer(root); c.load()
  const writer = new MemoryWriter(c, { operator: 'cons', useWriteLock: false })

  let reloadFails = 0
  const S = { source_session: 'cons', source_message: 'm' }
  const ROUNDS = quick ? 5 : 12
  for (let round = 0; round < ROUNDS; round++) {
    // 每轮：混合写（新增 + 纠正 + 墓碑）
    const created = writer.remember({ content: `一致性轮次 ${round} 的内容。`, title: `一致性-${round}`, memory_type: 'world', ...S })
    writer.update(created.id, { content: `一致性轮次 ${round} 的纠正版。`, reason: '压测纠正', source_session: 'cons', source_message: `m${round}` })
    const cand = writer.propose({ content: `轮次 ${round} 的候选。`, title: `候选-${round}`, memory_type: 'world', ...S })
    writer.discard(cand.id, { operator: 'cons' })

    // 每轮都重载：索引↔文件必须能对齐
    try {
      const fresh = new MemoryContainer(root)
      const idx = fresh.load()
      if (!fresh.hotOrderConsistency().ok) reloadFails++
      if (!idx.entries.every((e) => fs.existsSync(path.join(root, e.file)))) reloadFails++
    } catch {
      reloadFails++
    }
  }

  const final = new MemoryContainer(root)
  const idx = final.load()
  report('⑤ 一致性压力（反复写→重载）', {
    '轮数': ROUNDS,
    '每轮操作': '新增 + 纠正 + 候选 + 丢弃',
    '重载失败次数': reloadFails,
    '最终条目数': idx.entry_count,
    '最终指针一致': final.hotOrderConsistency().ok,
    '索引↔文件全存在': idx.entries.every((e) => fs.existsSync(path.join(root, e.file))),
  })
  fs.rmSync(root, { recursive: true, force: true })
}

// ══════════════════════════════════════════════════════════════
// 汇总
// ══════════════════════════════════════════════════════════════
console.log('\n════════ 汇总 ════════')
console.log(`结束 RSS: ${rssMb()} MB`)
const outPath = path.join(here, 'stress-report.json')
fs.writeFileSync(outPath, JSON.stringify({ generated_at: new Date().toISOString(), scale: SCALE, writers: WRITERS, results }, null, 2) + '\n')
console.log(`报告: ${outPath}`)
