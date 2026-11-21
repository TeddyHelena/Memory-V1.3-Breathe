/**
 * stress2.mjs —— 压测第二组：真实使用模式 + 故障注入 + 长跑（2026-09-15）
 *
 * 与 stress.mjs 的分工：
 *   stress.mjs  = 单点能力曲线（吞吐 / 检索 / 装配 / HTTP / 一致性）
 *   stress2.mjs = **真实使用模式**（单会话链式操作、读写混合、故障注入、长跑泄漏）
 *
 * 设计立场：压测要能回答"用起来什么感觉"和"坏了会怎样"，不只是"能跑多快"。
 *
 * 用法：
 *   node test/stress2.mjs --quick
 *   node test/stress2.mjs --scale 2000 --sessions 40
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
const SESSIONS = Number(flag('sessions', quick ? '10' : '40'))

const load = async (n) => import(pathToFileURL(path.join(libDir, n)).href)
const { MemoryContainer } = await load('container.js')
const { MemoryWriter } = await load('writer.js')
const { searchLongterm } = await load('search.js')
const { renderHotBlockDetailed } = await load('persona.js')
const { createMemoryApi } = await load('api.js')
const { SessionBuffer } = await load('session-buffer.js')

const stats = (samples) => {
  if (!samples.length) return { n: 0 }
  const s = [...samples].sort((a, b) => a - b)
  const at = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))]
  return {
    n: s.length, min: +s[0].toFixed(2), p50: +at(0.5).toFixed(2), p90: +at(0.9).toFixed(2),
    p95: +at(0.95).toFixed(2), p99: +at(0.99).toFixed(2), max: +s[s.length - 1].toFixed(2),
    mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2),
  }
}
const rssMb = () => +(process.memoryUsage().rss / 1024 / 1024).toFixed(1)
const PROD = process.env.MEMORY_CONTAINER_ROOT || ''

function buildCorpus(root, count) {
  fs.mkdirSync(root, { recursive: true })
  for (const d of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, d), { recursive: true })
  const entries = []
  const T = ['记忆容器', '写入闭环', '候选隔离', '检索增强', '一致性审计', '版本链', '写入锁', '原话比对']
  const hotFile = 'hot/h01_锚点.md'
  fs.writeFileSync(path.join(root, hotFile), `---\nid: h01\nlayer: hot\ntitle: 锚点\ntags: [基准]\npriority: 90\nupdated: 2026-09-15\nsummary: 基准\nstatus: active\n---\n\n基准条目。\n`)
  entries.push({ id: 'h01', layer: 'hot', title: '锚点', file: hotFile, tags: ['基准'], priority: 90, updated: '2026-09-15', summary: '基准', status: 'active' })
  for (let i = 1; i <= count; i++) {
    const id = `l${String(i).padStart(4, '0')}`, t = T[i % T.length]
    const body = Array.from({ length: 6 }, (_, k) => `段落 ${k + 1}：${t}的说明，涉及索引、事务、预算、召回的处理。`).join('\n')
    const file = `longterm/${id}_${t}-${i}.md`
    fs.writeFileSync(path.join(root, file), `---\nid: ${id}\nlayer: longterm\ntitle: ${t}-${i}\ntags: [压测, ${t}]\npriority: 60\nupdated: 2026-09-15\nsummary: ${t}的条目 ${i}\nstatus: active\nmemory_type: world\nversion: 1\n---\n\n${body}\n`)
    entries.push({ id, layer: 'longterm', title: `${t}-${i}`, file, tags: ['压测', t], priority: 60, updated: '2026-09-15', summary: `${t}的条目 ${i}`, status: 'active', memory_type: 'world', version: 1 })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(), source_root: root,
    entry_count: entries.length, entries, hot_order: ['h01'], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n')
  return { root, entries }
}
const fresh = (tag, scale) => { const r = fs.mkdtempSync(path.join(os.tmpdir(), `mc-s2-${tag}-`)); buildCorpus(r, scale); return r }
const done = (r) => fs.rmSync(r, { recursive: true, force: true })

const results = []
const report = (title, data) => {
  results.push({ title, ...data })
  console.log(`\n── ${title} ──`)
  for (const [k, v] of Object.entries(data)) console.log(`   ${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`)
}

console.log('════════ 压测第二组：真实场景 + 故障注入 + 长跑 ════════')
console.log(`规模 ${SCALE} 条 | 会话数 ${SESSIONS} | 起始 RSS ${rssMb()} MB`)

// ══════════════════════════════════════════════════════════════
// ① 单会话链式操作（最真实的使用模式：串行、每步依赖上一步）
// ══════════════════════════════════════════════════════════════
{
  const root = fresh('chain', SCALE)
  const c = new MemoryContainer(root); c.load()
  const buf = new SessionBuffer()
  const writer = new MemoryWriter(c, { operator: 'tester', useWriteLock: true, sessionBuffer: buf, quoteMode: 'enforce' })

  const lat = { write: [], search: [], assemble: [] }
  const t0 = performance.now()
  let chainOk = 0
  for (let s = 0; s < SESSIONS; s++) {
    const sid = `sess-${s}`
    // 用户在会话里说的原话（原文比对的依据来源）
    buf.record(sid, 1, `记住：第 ${s} 号偏好是先给结论再给理由。`)

    // ① 写（有原话依据）
    const w0 = performance.now()
    const created = writer.remember({ content: `用户要求：第 ${s} 号偏好先给结论再给理由。`, title: `偏好-${s}`, memory_type: 'opinion', source_session: sid, source_message: 'm1' })
    lat.write.push(performance.now() - w0)

    // ② 检索（找刚写的）
    const q0 = performance.now()
    searchLongterm(c, `偏好 ${s} 先给结论`, { topK: 5, scopeContext: {}, enableLexicon: true })
    lat.search.push(performance.now() - q0)

    // ③ 装配（下一轮重算）
    const a0 = performance.now()
    renderHotBlockDetailed(c, { maxChars: 16000 })
    lat.assemble.push(performance.now() - a0)

    // ④ 纠正
    buf.record(sid, 2, `不对，改成第 ${s} 号偏好直接展开。`)
    writer.update(created.id, { content: `用户要求：第 ${s} 号偏好直接展开。`, reason: '用户改主意', source_session: sid, source_message: 'm2' })
    chainOk++
  }
  const el = (performance.now() - t0) / 1000
  report('① 单会话链式操作（串行·每步依赖上一步）', {
    '会话数': SESSIONS, '每会话步骤': '写→检索→装配→纠正',
    '完成会话': chainOk, '总耗时(s)': +el.toFixed(1),
    '每会话(ms)': +((el * 1000) / SESSIONS).toFixed(1),
    '写入(ms)': stats(lat.write), '检索(ms)': stats(lat.search), '装配(ms)': stats(lat.assemble),
    'RSS(MB)': rssMb(),
  })
  done(root)
}

// ══════════════════════════════════════════════════════════════
// ② 读写混合（读者与写者并发，看是否互相拖死）
// ══════════════════════════════════════════════════════════════
{
  const root = fresh('mixed', SCALE)
  const c = new MemoryContainer(root); c.load()
  const writer = new MemoryWriter(c, { operator: 'mix', useWriteLock: true })
  const readLat = [], writeLat = []
  let reads = 0, writes = 0

  const t0 = performance.now()
  const readers = Array.from({ length: 4 }, async () => {
    // 读者用自己的容器实例（每轮 reload 模拟"新会话读最新"）
    for (let i = 0; i < 15; i++) {
      const cc = new MemoryContainer(root)
      const s = performance.now()
      cc.load()
      searchLongterm(cc, '记忆容器 索引', { topK: 5, scopeContext: {}, enableLexicon: true })
      readLat.push(performance.now() - s)
      reads++
    }
  })
  const writers = Array.from({ length: 3 }, async (_, w) => {
    const cc = new MemoryContainer(root); cc.load()
    const wr = new MemoryWriter(cc, { operator: `mix${w}`, useWriteLock: true })
    for (let i = 0; i < 15; i++) {
      const s = performance.now()
      try {
        wr.remember({ content: `混合写 w${w}-${i}。`, title: `混合-${w}-${i}`, memory_type: 'world', source_session: `mix${w}`, source_message: `m${i}` })
        writes++
      } catch { /* LOCK_BUSY 计入未成功 */ }
      writeLat.push(performance.now() - s)
    }
  })
  await Promise.all([...readers, ...writers])
  const el = (performance.now() - t0) / 1000

  const final = new MemoryContainer(root); const idx = final.load()
  report('② 读写混合（4 读者 × 3 写者并发）', {
    '读完成': reads, '写完成': writes, '耗时(s)': +el.toFixed(1),
    '读延迟(ms)': stats(readLat), '写延迟(ms)': stats(writeLat),
    '脏容器检查': idx.entries.every((e) => fs.existsSync(path.join(root, e.file))) ? '一致' : '❌ 有脱节',
    '指针一致': final.hotOrderConsistency().ok,
    'RSS(MB)': rssMb(),
  })
  done(root)
}

// ══════════════════════════════════════════════════════════════
// ③ 故障注入（坏索引 / 只读目录 / 并发同 id）
// ══════════════════════════════════════════════════════════════
{
  const outcomes = {}

  // ③-1 index.json 损坏 → 应当 fail-fast，不静默
  {
    const root = fresh('f-corrupt', 50)
    fs.writeFileSync(path.join(root, 'index.json'), '{ 这不是合法 JSON')
    try { new MemoryContainer(root).load(); outcomes['坏索引'] = '❌ 竟然加载成功' }
    catch (e) { outcomes['坏索引'] = '✅ fail-fast: ' + String(e.message).slice(0, 40) }
    done(root)
  }
  // ③-2 条目文件被外部删掉 → 应当报错指名 id
  {
    const root = fresh('f-missing', 50)
    // 从索引里取真实路径再删——**不要手写 filename**（手写过一次，格式对不上，
    // 结果"删了个不存在的文件"→ 容器正常加载 → 误报成"容器不校验缺失文件"）
    const idxRaw = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    const nonHot = idxRaw.entries.find((e) => e.layer === 'longterm')
    const victim = nonHot.file
    const victimDeleted = fs.existsSync(path.join(root, victim))
    if (victimDeleted) fs.unlinkSync(path.join(root, victim))
    try { new MemoryContainer(root).load(); outcomes['条目缺失'] = victimDeleted ? '❌ 竟然加载成功' : '⚠️ 样本未删除，用例无效' }
    catch (e) { outcomes['条目缺失'] = (victimDeleted ? '✅ ' : '⚠️ ') + '指名报错: ' + String(e.message).slice(0, 50) }
    done(root)
  }
  // ③-3 目录只读 → 写入应失败且不留残迹
  {
    const root = fresh('f-readonly', 50)
    const c = new MemoryContainer(root); c.load()
    const before = c.getIndex().entry_count
    fs.chmodSync(path.join(root, 'longterm'), 0o500)
    const w = new MemoryWriter(c, { operator: 'ro', useWriteLock: false })
    try { w.remember({ content: 'x', title: 'ro', memory_type: 'world', source_session: 's', source_message: 'm' }) ; outcomes['只读目录'] = '⚠️ 未报错（需人工核对）' }
    catch (e) { outcomes['只读目录'] = '✅ 报错: ' + String(e.message).slice(0, 44) }
    fs.chmodSync(path.join(root, 'longterm'), 0o700)
    const after = new MemoryContainer(root)
    let cnt = -1
    try { cnt = after.load().entry_count } catch { cnt = -2 }
    outcomes['只读失败后容器可重载'] = cnt === before ? '✅ 未受影响' : `⚠️ 条目数 ${cnt} vs ${before}`
    done(root)
  }
  // ③-4 同一消息重复写（idem_key 相同）→ P1 口径允许重复（不拦），但必须都不脏
  {
    const root = fresh('f-dupe', 50)
    const c = new MemoryContainer(root); c.load()
    const w = new MemoryWriter(c, { operator: 'dupe', useWriteLock: false })
    const args = { content: '重复内容。', title: '重复', memory_type: 'world', source_session: 's', source_message: 'same' }
    const a = w.remember(args), b = w.remember(args)
    const meta_a = c.entryMeta(a.id), meta_b = c.entryMeta(b.id)
    outcomes['同 idem_key 重复写'] = meta_a.idem_key === meta_b.idem_key
      ? `✅ 按P1口径允许重复(${a.id}/${b.id})，锚点相同`
      : '❌ 锚点不一致'
    const fin = new MemoryContainer(root); const fi = fin.load()
    outcomes['重复写后可重载'] = fi.entries.every((e) => fs.existsSync(path.join(root, e.file))) ? '✅ 一致' : '❌ 脱节'
    done(root)
  }
  // ③-5 跨作用域写入（scope=project 缺 scope_id）→ 必须拒
  {
    const root = fresh('f-scope', 50)
    const c = new MemoryContainer(root); c.load()
    const w = new MemoryWriter(c, { operator: 'sc', useWriteLock: false })
    try {
      w.remember({ content: 'x', title: 'sc', memory_type: 'world', scope: 'project', source_session: 's', source_message: 'm' })
      outcomes['缺 scope_id'] = '❌ 竟然放行'
    } catch (e) { outcomes['缺 scope_id'] = '✅ 拒绝: ' + String(e.message).slice(0, 40) }
    done(root)
  }
  report('③ 故障注入（坏了会怎样）', outcomes)
}

// ══════════════════════════════════════════════════════════════
// ④ 长跑（RSS 泄漏检测）：连续 100 轮读+写
// ══════════════════════════════════════════════════════════════
{
  const root = fresh('soak', quick ? 200 : 800)
  const c = new MemoryContainer(root); c.load()
  const w = new MemoryWriter(c, { operator: 'soak', useWriteLock: false })
  const rss = [rssMb()]
  const ROUNDS = quick ? 30 : 100
  const t0 = performance.now()
  for (let i = 0; i < ROUNDS; i++) {
    w.remember({ content: `长跑轮次 ${i}。`, title: `长跑-${i}`, memory_type: 'world', source_session: 'soak', source_message: `m${i}` })
    searchLongterm(c, `长跑 ${i}`, { topK: 3, scopeContext: {}, enableLexicon: true })
    renderHotBlockDetailed(c, { maxChars: 16000 })
    if (i % 10 === 0) rss.push(rssMb())
  }
  const el = (performance.now() - t0) / 1000
  const growth = rss[rss.length - 1] - rss[0]
  report('④ 长跑（RSS 泄漏检测）', {
    '轮数': ROUNDS, '每轮': '写 + 检索 + 装配',
    '耗时(s)': +el.toFixed(1), '每轮(ms)': +((el * 1000) / ROUNDS).toFixed(1),
    'RSS 轨迹(MB)': rss,
    'RSS 增长(MB)': +growth.toFixed(1),
    '判定': growth < 50 ? '✅ 无明显泄漏' : '⚠️ 增长偏大，需查',
  })
  done(root)
}

// ══════════════════════════════════════════════════════════════
// ⑤ archive 层检索（默认关闭，开启后的开销）
// ══════════════════════════════════════════════════════════════
{
  const root = fresh('archive', Math.floor(SCALE / 2))
  // 再造一半 archive
  const idx = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
  for (let i = 1; i <= Math.floor(SCALE / 2); i++) {
    const id = `a${String(i).padStart(4, '0')}`
    const file = `archive/${id}_归档-${i}.md`
    fs.writeFileSync(path.join(root, file), `---\nid: ${id}\nlayer: archive\ntitle: 归档-${i}\ntags: [归档]\npriority: 40\nupdated: 2026-09-15\nsummary: 归档条目 ${i}\nstatus: active\n---\n\n归档内容 ${i}，涉及索引与检索。\n`)
    idx.entries.push({ id, layer: 'archive', title: `归档-${i}`, file, tags: ['归档'], priority: 40, updated: '2026-09-15', summary: `归档条目 ${i}`, status: 'active' })
  }
  idx.entry_count = idx.entries.length
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx, null, 2) + '\n')
  const c = new MemoryContainer(root); c.load()

  const lt = [], both = []
  for (let i = 0; i < 20; i++) {
    let s = performance.now()
    searchLongterm(c, '索引 检索', { topK: 5, scopeContext: {}, enableLexicon: true, layerFilter: ['longterm'] })
    lt.push(performance.now() - s)
    s = performance.now()
    searchLongterm(c, '索引 检索', { topK: 5, scopeContext: {}, enableLexicon: true, layerFilter: ['longterm', 'archive'] })
    both.push(performance.now() - s)
  }
  report('⑤ archive 层检索开销', {
    '条目规模': `${Math.floor(SCALE / 2)} longterm + ${Math.floor(SCALE / 2)} archive`,
    '仅 longterm(ms)': stats(lt), '含 archive(ms)': stats(both),
    'archive 开销倍数': +(stats(both).p50 / Math.max(0.01, stats(lt).p50)).toFixed(2),
  })
  done(root)
}

console.log('\n════════ 汇总 ════════')
console.log(`结束 RSS: ${rssMb()} MB`)
const out = path.join(here, 'stress2-report.json')
fs.writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), scale: SCALE, sessions: SESSIONS, results }, null, 2) + '\n')
console.log(`报告: ${out}`)
