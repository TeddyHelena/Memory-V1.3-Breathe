/**
 * stress3.mjs —— 压测第三组：跨进程锁竞争 + 长时压测（2026-09-15）
 *
 * 补前两组的盲区：
 *   ① 跨进程锁竞争：8 个独立 node 进程同时写同一容器
 *      —— 同进程并发撞不到 `O_EXCL`，锁的原子性只有跨进程才压得到
 *   ② 陈旧锁接管：伪造一个超时心跳的锁，验另一个进程能否接管（进程崩溃不该永久锁死）
 *   ③ 长时压测：默认 30 分钟持续读写，看 RSS 与延迟是否漂移（100 轮说明不了小时级）
 *
 * 用法：
 *   node test/stress3.mjs --lock                     # 只跑锁（约 2 分钟）
 *   node test/stress3.mjs --soak 30                  # 只跑 30 分钟长时压测
 *   node test/stress3.mjs --lock --soak 30           # 全跑
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libDir = path.join(here, '..', 'lib')
const argv = process.argv.slice(2)
const flag = (n, d) => {
  const at = argv.indexOf(`--${n}`)
  return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] : d
}
const DO_LOCK = argv.includes('--lock') || argv.length === 0
const SOAK_MIN = Number(flag('soak', '0'))
const WORKERS = Number(flag('workers', '8'))
const WRITES = Number(flag('writes', '12'))

const load = async (n) => import(pathToFileURL(path.join(libDir, n)).href)
const { MemoryContainer } = await load('container.js')
const { MemoryWriter } = await load('writer.js')
const { searchLongterm } = await load('search.js')
const { renderHotBlockDetailed } = await load('persona.js')

const stats = (s) => {
  if (!s.length) return { n: 0 }
  const a = [...s].sort((x, y) => x - y)
  const at = (p) => a[Math.min(a.length - 1, Math.floor(a.length * p))]
  return { n: a.length, min: +a[0].toFixed(1), p50: +at(0.5).toFixed(1), p90: +at(0.9).toFixed(1), p99: +at(0.99).toFixed(1), max: +a[a.length - 1].toFixed(1), mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) }
}
const rssMb = () => +(process.memoryUsage().rss / 1024 / 1024).toFixed(1)
const results = []
const report = (t, d) => {
  results.push({ title: t, ...d })
  console.log(`\n── ${t} ──`)
  for (const [k, v] of Object.entries(d)) console.log(`   ${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`)
}

function buildCorpus(root, count) {
  fs.mkdirSync(root, { recursive: true })
  for (const d of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, d), { recursive: true })
  const entries = []
  const T = ['记忆容器', '写入闭环', '候选隔离', '检索增强', '一致性审计', '版本链', '写入锁', '原话比对']
  const hf = 'hot/h01_锚点.md'
  fs.writeFileSync(path.join(root, hf), `---\nid: h01\nlayer: hot\ntitle: 锚点\ntags: [基准]\npriority: 90\nupdated: 2026-09-15\nsummary: 基准\nstatus: active\n---\n\n基准。\n`)
  entries.push({ id: 'h01', layer: 'hot', title: '锚点', file: hf, tags: ['基准'], priority: 90, updated: '2026-09-15', summary: '基准', status: 'active' })
  for (let i = 1; i <= count; i++) {
    const id = `l${String(i).padStart(4, '0')}`, t = T[i % T.length]
    const body = Array.from({ length: 6 }, (_, k) => `段落 ${k + 1}：${t}涉及索引、事务、预算、召回。`).join('\n')
    const file = `longterm/${id}_${t}-${i}.md`
    fs.writeFileSync(path.join(root, file), `---\nid: ${id}\nlayer: longterm\ntitle: ${t}-${i}\ntags: [压测, ${t}]\npriority: 60\nupdated: 2026-09-15\nsummary: ${t}条目 ${i}\nstatus: active\nmemory_type: world\nversion: 1\n---\n\n${body}\n`)
    entries.push({ id, layer: 'longterm', title: `${t}-${i}`, file, tags: ['压测', t], priority: 60, updated: '2026-09-15', summary: `${t}条目 ${i}`, status: 'active', memory_type: 'world', version: 1 })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(), source_root: root,
    entry_count: entries.length, entries, hot_order: ['h01'], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n')
}
const fresh = (tag, scale) => { const r = fs.mkdtempSync(path.join(os.tmpdir(), `mc-s3-${tag}-`)); buildCorpus(r, scale); return r }

console.log('════════ 压测第三组：跨进程锁 + 长时压测 ════════')
console.log(`起始 RSS ${rssMb()} MB`)

// ══════════════════════════════════════════════════════════════
// ① 跨进程锁竞争
// ══════════════════════════════════════════════════════════════
if (DO_LOCK) {
  const SCALE = 800
  const root = fresh('xproc', SCALE)
  const base = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8')).entry_count
  const workerScript = path.join(here, 'stress-lock-worker.mjs')

  const runWorker = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [workerScript, '--root', root, '--id', `w${Math.random().toString(36).slice(2, 6)}`,
      '--writes', String(WRITES)], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => {
      try { resolve({ ...JSON.parse(out.trim().split('\n').pop()), exit: code }) }
      catch { resolve({ workerId: '?', ok: 0, busy: 0, other: 0, latencies: [], error: err.slice(0, 200), exit: code }) }
    })
  })

  const t0 = performance.now()
  const workerResults = await Promise.all(Array.from({ length: WORKERS }, runWorker))
  const elapsed = (performance.now() - t0) / 1000

  const ok = workerResults.reduce((a, w) => a + (w.ok ?? 0), 0)
  const busy = workerResults.reduce((a, w) => a + (w.busy ?? 0), 0)
  const other = workerResults.reduce((a, w) => a + (w.other ?? 0), 0)
  const allLat = workerResults.flatMap((w) => w.latencies ?? [])

  // 完整性校验：最终容器必须自洽，且条目数 = 基数 + 成功数（不丢不重）
  const final = new MemoryContainer(root)
  const idx = final.load()
  const filesOk = idx.entries.every((e) => fs.existsSync(path.join(root, e.file)))
  const expected = base + ok
  const ids = idx.entries.map((e) => e.id)
  const dupIds = ids.length !== new Set(ids).size

  report('① 跨进程锁竞争（8 独立进程同时写）', {
    '进程数': WORKERS, '每进程写入': WRITES, '总尝试': WORKERS * WRITES,
    '成功': ok, '被锁拒(LOCK_BUSY)': busy, '其他错误': other,
    '耗时(s)': +elapsed.toFixed(2),
    '吞吐(写/秒)': +(ok / elapsed).toFixed(1),
    '跨进程延迟(ms)': stats(allLat),
    '条目数': `${base} → ${idx.entry_count}（期望 ${expected}）`,
    '条目数吻合': idx.entry_count === expected ? '✅ 不丢不重' : `❌ 差 ${idx.entry_count - expected}`,
    '无重复 id': dupIds ? '❌ 有重复' : '✅',
    '索引↔文件一致': filesOk ? '✅' : '❌ 有脱节',
    '指针一致': final.hotOrderConsistency().ok ? '✅' : '❌',
    '退出码全 0': workerResults.every((w) => w.exit === 0) ? '✅' : '❌',
    '锁拒信息样例': busy > 0 ? workerResults.find((w) => w.busyMessages?.length)?.busyMessages?.[0] : '（未撞到锁，见备注）',
  })

  // ══ ② 陈旧锁接管（伪造超时锁，验另一进程能接管）══
  const lockPath = path.join(root, '.memory-write.lock')
  const ancient = new Date(Date.now() - 10 * 60 * 1000).toISOString()
  fs.writeFileSync(lockPath, JSON.stringify({
    token: 'crashed-proc', pid: 999999, host: 'crashed', holder: 'crashed',
    startedAt: ancient, heartbeatAt: ancient,
  }, null, 2) + '\n', 'utf-8')

  const takeover = await new Promise((resolve) => {
    const child = spawn(process.execPath, [workerScript, '--root', root, '--id', 'takeover', '--writes', '3'],
      { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.on('close', (code) => {
      try { resolve({ ...JSON.parse(out.trim().split('\n').pop()), exit: code }) }
      catch { resolve({ ok: 0, exit: code }) }
    })
  })
  report('② 陈旧锁接管（进程崩溃不应永久锁死）', {
    '伪造锁心跳': ancient,
    '接管后写入成功': takeover.ok ?? 0,
    '锁文件已释放': fs.existsSync(lockPath) ? '❌ 残留' : '✅ 已释放',
    '退出码': takeover.exit,
  })
  fs.rmSync(root, { recursive: true, force: true })
}

// ══════════════════════════════════════════════════════════════
// ③ 长时压测（默认不跑；--soak <分钟> 指定）
// ══════════════════════════════════════════════════════════════
if (SOAK_MIN > 0) {
  const SCALE = 800
  const root = fresh('soak', SCALE)
  const c = new MemoryContainer(root); c.load()
  const writer = new MemoryWriter(c, { operator: 'soak', useWriteLock: true })

  const deadline = Date.now() + SOAK_MIN * 60 * 1000
  const rssTrace = []
  const latTrace = []
  const roundLat = []
  let round = 0
  let errors = 0
  let searches = 0

  console.log(`\n[长时压测] 跑 ${SOAK_MIN} 分钟，每 60 秒采样一次…`)
  while (Date.now() < deadline) {
    const s0 = performance.now()
    try {
      writer.remember({ content: `长时压测轮次 ${round}。`, title: `soak-${round}`, memory_type: 'world', source_session: 'soak', source_message: `m${round}` })
      const ss = performance.now()
      searchLongterm(c, `长时 ${round} 索引`, { topK: 3, scopeContext: {}, enableLexicon: true })
      latTrace.push(performance.now() - ss)
      searches++
      renderHotBlockDetailed(c, { maxChars: 16000 })
    } catch {
      errors++
    }
    roundLat.push(performance.now() - s0)
    round++

    if (round % 50 === 0) {
      const rss = rssMb()
      const p50 = stats(roundLat.slice(-50)).p50
      rssTrace.push(rss)
      console.log(`   ${new Date().toISOString().slice(11, 19)}  轮次 ${round}  RSS ${rss}MB  最近50轮 p50 ${p50}ms`)
    }
  }
  const first = rssTrace[0] ?? rssMb()
  const last = rssTrace[rssTrace.length - 1] ?? rssMb()
  const firstLat = stats(roundLat.slice(0, 50)).p50
  const lastLat = stats(roundLat.slice(-50)).p50

  report(`③ 长时压测（${SOAK_MIN} 分钟）`, {
    '轮次': round, '错误': errors, '检索次数': searches,
    'RSS 起点/终点(MB)': `${first} → ${last}`,
    'RSS 漂移(MB)': +(last - first).toFixed(1),
    '首 50 轮 p50(ms)': firstLat,
    '末 50 轮 p50(ms)': lastLat,
    '延迟漂移': `${firstLat} → ${lastLat} ms`,
    '判定': (last - first) < 60 ? '✅ RSS 无显著漂移' : '⚠️ RSS 漂移偏大',
    '检索延迟(ms)': stats(latTrace),
  })
  fs.rmSync(root, { recursive: true, force: true })
}

console.log('\n════════ 汇总 ════════')
console.log(`结束 RSS: ${rssMb()} MB`)
const out = path.join(here, 'stress3-report.json')
fs.writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), workers: WORKERS, soakMin: SOAK_MIN, results }, null, 2) + '\n')
console.log(`报告: ${out}`)
