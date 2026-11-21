/**
 * stress4.mjs —— 定向微基准（2026-09-15，v1.1 评审补测）
 *
 * 为什么单开一组：前三组压的是"系统能扛多少"，但暴露了两个**归因未坐实**的问题——
 *   ① 写入 p50 100ms 里到底多少是 load()？如果是 load 主导，那优化锁毫无意义。
 *   ② 单进程组 0 次 LOCK_BUSY ⇒ 锁重试**一次都没被触发**，
 *      "有界重试吸收瞬时冲突"这句话本轮无证据。
 *
 * 本组只回答这两个问题，不测吞吐：
 *   ① load() 随规模的 O(n) 曲线 + 写入延迟拆解（load / 事务 / 落盘）
 *   ② 双进程真实擦肩：进程 B 持锁 96ms，进程 A 同时发起写入——
 *      重试能否吸住？吸住几次？吸不住时如实报 LOCK_BUSY？
 *
 * 所有操作在容器副本上执行。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
const libDir = path.join(here, '..', 'lib')
const { MemoryContainer } = await import(path.join(libDir, 'container.js'))
const { MemoryWriter } = await import(path.join(libDir, 'writer.js'))
const { searchLongterm } = await import(path.join(libDir, 'search.js'))
const locks = await import(path.join(libDir, 'lock.js'))

const SRC = process.env.CONTAINER_COPY
if (!SRC) {
  console.error('❌ 必须走 scripts/with-container-copy.sh 运行（拒绝在生产容器上压测）')
  process.exit(2)
}

const results = []
const report = (title, data) => {
  results.push({ title, ...data })
  console.log(`   ${JSON.stringify(data, null, 2).replace(/\n/g, '\n   ')}`)
}
const pct = (arr) => {
  const s = [...arr].sort((a, b) => a - b)
  const at = (p) => +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(2)
  return { n: s.length, min: +s[0].toFixed(2), p50: at(0.5), p90: at(0.9), p99: at(0.99), max: +s[s.length - 1].toFixed(2) }
}
const rssMb = () => Math.round(process.memoryUsage().rss / 1048576 * 10) / 10

// ── 语料生成 ─────────────────────────────────────────────────
const PHRASES = ['桥接原则', '过程正义', '经营结果', '细胞分裂', '四层穿透', '同频共振', '溯源纪律', '锚点校验']
function makeContainer(root, n) {
  const longterm = path.join(root, 'longterm')
  fs.mkdirSync(longterm, { recursive: true })
  const entries = []
  for (let i = 0; i < n; i++) {
    const id = `l${String(i + 1).padStart(4, '0')}`
    const file = `longterm/${id}_条目-${i + 1}.md`
    const tags = [PHRASES[i % PHRASES.length], PHRASES[(i * 3) % PHRASES.length]]
    const body = `# ${id}\n\n${PHRASES[i % PHRASES.length]} 的第 ${i} 条压测语料，用于撑起容器规模。\n`
      + `本条目不含真实记忆，仅用于测量 load/检索/写入的规模曲线。\n`
    fs.writeFileSync(path.join(root, file),
      `---\nid: ${id}\nlayer: longterm\ntitle: 压测条目 ${i + 1}\ntags: [${tags.join(', ')}]\npriority: 50\n`
      + `updated: 2026-09-15\nsummary: 压测语料 ${i + 1}\nstatus: active\n---\n\n${body}`)
    entries.push({ id, layer: 'longterm', file, title: `压测条目 ${i + 1}`, tags, priority: 50, updated: '2026-09-15', summary: `压测语料 ${i + 1}`, status: 'active' })
  }
  // 容器校验要求 hot_order 非空（要有 persona 锚点），补一条
  fs.mkdirSync(path.join(root, 'hot'), { recursive: true })
  fs.writeFileSync(path.join(root, 'hot', 'h01.md'),
    `---\nid: h01\nlayer: hot\ntitle: 基准锚点\ntags: [基准]\npriority: 90\n`
    + `updated: 2026-09-15\nsummary: 微基准常驻锚点\nstatus: active\n---\n\n微基准用的常驻基准条目。\n`)
  const hotEntry = { id: 'h01', layer: 'hot', file: 'hot/h01.md', title: '基准锚点', tags: ['基准'], priority: 90, updated: '2026-09-15', summary: '微基准常驻锚点', status: 'active' }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', entry_count: entries.length + 1,
    hot_order: ['h01'],
    layers: { hot: ['h01'], longterm: entries.map((e) => e.id), archive: [] },
    entries: [hotEntry, ...entries],
  }, null, 2) + '\n')
  fs.writeFileSync(path.join(root, 'voice.md'), '# 声音层\n\n压测占位。\n')
}

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mc-mb-'))
const clean = (d) => fs.rmSync(d, { recursive: true, force: true })

console.log('\n════════ V1.0 定向微基准 ════════')
console.log(`源容器: ${SRC}`)
console.log(`起始 RSS: ${rssMb()} MB`)

// ══════════════════════════════════════════════════════════════
// ① load() 规模曲线 + 写入延迟拆解
// ══════════════════════════════════════════════════════════════
console.log('\n── ① load() 规模曲线 + 写入延迟拆解 ──')
{
  const scales = [200, 500, 1000, 2000, 3000]
  const curve = []
  let breakdown = null

  for (const n of scales) {
    const root = tmpRoot()
    try {
      makeContainer(root, n)
      // 冷 load：新建实例首次加载
      const t0 = performance.now()
      const c = new MemoryContainer(root)
      c.load()
      const coldLoad = +(performance.now() - t0).toFixed(2)

      // 热 load · 全档（逐条读文件交叉校验）——启动期走这档
      const hotLoads = []
      for (let i = 0; i < 5; i++) {
        const t = performance.now()
        c.load()
        hotLoads.push(performance.now() - t)
      }
      // 热 load · 快档（只校验索引自身）——写事务热路径走这档
      const fastLoads = []
      for (let i = 0; i < 5; i++) {
        const t = performance.now()
        c.load({ verify: false })
        fastLoads.push(performance.now() - t)
      }

      // 首次检索（触发 corpus 构建，一次性）
      const t1 = performance.now()
      searchLongterm(c, '桥接原则', { topK: 5 })
      const firstSearch = +(performance.now() - t1).toFixed(2)

      const hl = pct(hotLoads).p50, fl = pct(fastLoads).p50
      curve.push({
        条目数: n, 冷load: coldLoad,
        全档load_p50: hl, 快档load_p50: fl,
        提速: +(hl / fl).toFixed(1) + '×',
        首次检索: firstSearch,
      })

      // 只在 2000 条上做写入拆解（有代表性的规模）
      if (n === 2000) {
        const writer = new MemoryWriter(c)
        const wLat = []
        for (let i = 0; i < 10; i++) {
          const t = performance.now()
          writer.remember({
            title: `拆解写入 ${i}`,
            content: `写入延迟拆解用条目 ${i}，内容长度适中以避免极端。`,
            memory_type: 'world',
            source_session: 'mb',
            source_message: `mb-${i}`,
          })
          wLat.push(performance.now() - t)
        }
        // 纯 load 计时（快档，即写事务实际付的代价）
        const pureLoad = []
        for (let i = 0; i < 10; i++) {
          const t = performance.now()
          c.load({ verify: false })
          pureLoad.push(performance.now() - t)
        }
        const w = pct(wLat), l = pct(pureLoad)
        breakdown = {
          写入_p50: w.p50,
          写事务load_快档_p50: l.p50,
          load占写入比: +(l.p50 / w.p50 * 100).toFixed(1) + '%',
          非load部分: +(w.p50 - l.p50).toFixed(2),
        }
      }
    } finally {
      clean(root)
    }
  }
  console.log('   规模曲线:')
  for (const r of curve) console.log('     ', JSON.stringify(r))
  console.log('   写入拆解 @2000:')
  console.log('     ', JSON.stringify(breakdown))
  report('① load 规模曲线 + 写入拆解', { 曲线: curve, 拆解2000: breakdown })
}

// ══════════════════════════════════════════════════════════════
// ② 双进程真实擦肩：重试到底吸不吸得住
// ══════════════════════════════════════════════════════════════
console.log('\n── ② 锁重试 · 双进程擦肩（重试的真实效果） ──')
{
  const root = tmpRoot()
  const worker = path.join(here, 'stress-lock-worker.mjs')
  try {
    makeContainer(root, 300)
    const c = new MemoryContainer(root)
    c.load()

    // 场景 A：单进程自持锁（模拟"另一个实例正持有"），测重试预算
    const lockPath = path.join(root, locks.LOCK_FILE)
    const tA0 = performance.now()
    let aCode = null
    try {
      locks.acquireWriteLock(root, { holder: 'self', retry: { attempts: 3, budgetMs: 200 } })
      aCode = 'ok'
    } catch (e) { aCode = e.code }
    const aMs = +(performance.now() - tA0).toFixed(1)

    // 场景 B：真双进程擦肩——B 持锁 96ms，A 在 t=0 同时发起
    //   B 先起 20ms，确保 B 已持锁；A 随后进入重试窗口
    const spawnWriter = (tag, delayMs) => new Promise((resolve) => {
      const child = spawn(process.execPath, [worker, '--root', root, '--id', tag, '--writes', '4'], { stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      child.stdout.on('data', (d) => (out += d))
      child.stderr.on('data', (d) => (out += d))
      child.on('close', (code) => setTimeout(() => resolve({ code, out }), delayMs))
    })

    // 先确认能拿到锁 -> 模拟 A 的竞争
    // B：直接抢锁并持有一小段（用 worker 的 4 次写入 ≈ 400ms，把窗口拉大到可观测）
    const bPromise = spawnWriter('B', 0)
    await new Promise((r) => setTimeout(r, 60)) // 让 B 先进临界区

    const tB0 = performance.now()
    let bCode = null
    try {
      const h = locks.acquireWriteLock(root, { holder: 'A', retry: { attempts: 3, budgetMs: 200 } })
      h.release()
      bCode = 'ok'
    } catch (e) { bCode = e.code }
    const bMs = +(performance.now() - tB0).toFixed(1)
    const bRes = await bPromise

    console.log(`   A(自持锁) → ${aCode} @${aMs}ms`)
    console.log(`   B(真擦肩) → ${bCode} @${bMs}ms  [对端 exit=${bRes.code}]`)
    console.log(`   落盘锁文件: ${fs.existsSync(lockPath) ? '⚠️ 残留' : '✅ 已清'}`)

    report('② 锁重试擦肩', {
      '自持锁_结果': aCode, '自持锁_耗时ms': aMs,
      '真擦肩_结果': bCode, '真擦肩_耗时ms': bMs,
      '对端退出码': bRes.code,
      '锁文件残留': fs.existsSync(lockPath),
      '解读': bCode === 'ok'
        ? '重试吸收了真实竞争（对方持锁期间重试成功）'
        : bCode === 'LOCK_BUSY'
          ? '重试未被吸收——对方持有超过重试预算(200ms)，如实报 LOCK_BUSY（边界①按设计生效）'
          : '结果异常，需排查',
    })
  } finally {
    clean(root)
  }
}

console.log(`\n结束 RSS: ${rssMb()} MB`)
const outPath = path.join(here, 'stress4-report.json')
fs.writeFileSync(outPath, JSON.stringify({ generated_at: new Date().toISOString(), results }, null, 2) + '\n')
console.log(`报告: ${outPath}`)
