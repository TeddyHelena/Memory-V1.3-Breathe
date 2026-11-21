/**
 * load 两档校验的回归测试（2026-09-15，microbench 后新增）
 *
 * 为什么必须有这条测试：
 *   微基准实测「写入 p50 116ms 里 load 占 109ms（94.2%），而其中 103ms
 *   是逐条读条目文件做交叉校验」。拆成两档后收益是 12.6×——
 *   但收益越大，越容易被后来的改动无声吃掉（比如有人为了"更安全"把快档又改回读文件，
 *   测试全绿、性能回退，没人发现）。
 *
 * 所以本测试锁两件事：
 *   ① 契约：快档**不做文件 I/O**，但仍完整校验索引自身（悬空 hot_order / id 重复照抓）
 *   ② 性能：快档与全档的耗时必须有数量级差异（用比值断言，不用绝对毫秒——CI 机器快慢不定）
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

/** 造一个 n 条规模的容器（含 hot 锚点），返回 root */
function makeContainer(n) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-lv-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.mkdirSync(path.join(root, 'hot'), { recursive: true })
  fs.writeFileSync(path.join(root, 'hot', 'h01.md'),
    '---\nid: h01\nlayer: hot\ntitle: 锚点\ntags: [基准]\npriority: 90\nupdated: 2026-09-15\nsummary: 锚点\nstatus: active\n---\n\n正文\n')
  const entries = [{
    id: 'h01', layer: 'hot', file: 'hot/h01.md', title: '锚点', tags: ['基准'],
    priority: 90, updated: '2026-09-15', summary: '锚点', status: 'active',
  }]
  for (let i = 0; i < n; i++) {
    const id = `l${String(i + 1).padStart(4, '0')}`
    const file = `longterm/${id}_条目-${i + 1}.md`
    fs.writeFileSync(path.join(root, file),
      `---\nid: ${id}\nlayer: longterm\ntitle: 条目 ${i + 1}\ntags: [甲, 乙]\npriority: 50\n`
      + `updated: 2026-09-15\nsummary: 摘要 ${i + 1}\nstatus: active\n---\n\n第 ${i} 条正文。\n`)
    entries.push({
      id, layer: 'longterm', file, title: `条目 ${i + 1}`, tags: ['甲', '乙'],
      priority: 50, updated: '2026-09-15', summary: `摘要 ${i + 1}`, status: 'active',
    })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', entry_count: entries.length,
    hot_order: ['h01'], layers: { hot: ['h01'], longterm: entries.slice(1).map((e) => e.id), archive: [] },
    entries,
  }, null, 2) + '\n')
  return { root, entries }
}

const median = (arr) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)]

test('load 两档：快档不做文件 I/O；全档抓缺失 —— 能按 id 找回则自愈（Ledger · L-1 改判）', () => {
  const { root, entries } = makeContainer(5)
  try {
    // 把一条指向不存在的文件（**但文件本身还在原处**——这正是崩溃留下的形态）
    const broken = entries[1]
    const idx = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    idx.entries.find((e) => e.id === broken.id).file = 'longterm/根本不存在.md'
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx))

    // ── 【2026-10-08 · Ledger L-1 改判】────────────────────────────────
    // 旧判据：全档一律抛「条目文件缺失」。
    // 改判依据：真 SIGKILL 实测（`scripts/crash-recovery.mjs`）——写事务在"文件已移动、
    //   索引未提交"处被中断时，索引指向旧路径、文件已在新位置 ⇒ 旧行为是**插件直接起不来**（3/3 轮复现）。
    // 新口径（Teddy 拍板）：**能自愈就自愈 + 必须留痕**；找不回才抛（⛔ 不许把数据丢失粉饰成已修复）。
    const healed = new MemoryContainer(root)
    healed.load()   // 不再抛
    assert.equal(healed.repairEvents.length, 1, '自愈必须留痕（⛔ 不许静默修）')
    assert.notEqual(healed.entryMeta(broken.id).file, 'longterm/根本不存在.md', '投影必须被回正')

    // 真丢了才抛：把回正后的文件也删掉
    fs.unlinkSync(path.join(root, healed.entryMeta(broken.id).file))
    assert.throws(() => new MemoryContainer(root).load(), /条目文件缺失/, '文件真没了必须抛')

    const c = new MemoryContainer(root)
    c.load({ verify: false }) // 快档：不读文件，因此不抛——这正是它的定义
    assert.equal(c.getIndex().entry_count, idx.entry_count, '快档仍应建立索引')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('load 两档：快档仍完整校验索引自身（悬空 hot_order 必须抛）', () => {
  const { root } = makeContainer(3)
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    idx.hot_order = ['h01', '并不存在的id']
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx))
    assert.throws(() => new MemoryContainer(root).load({ verify: false }), /hot_order 引用了不存在的条目/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('load 两档：快档仍完整校验索引自身（id 重复必须抛）', () => {
  const { root } = makeContainer(3)
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    idx.entries.push({ ...idx.entries[1] })
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx))
    assert.throws(() => new MemoryContainer(root).load({ verify: false }), /条目 id 重复/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('load 两档：快档与全档耗时有数量级差异（防性能回退）', () => {
  const N = 400
  const { root } = makeContainer(N)
  try {
    const c = new MemoryContainer(root)
    c.load()
    const full = []
    const fast = []
    for (let i = 0; i < 7; i++) {
      let t = performance.now(); c.load(); full.push(performance.now() - t)
      t = performance.now(); c.load({ verify: false }); fast.push(performance.now() - t)
    }
    const mf = median(full), ms = median(fast)
    // 比值断言，不用绝对毫秒：CI 机器快慢不定，但"读 400 个文件 vs 读 1 个 JSON"的比例稳定
    assert.ok(mf / ms >= 5,
      `快档应有量级优势（全档 ${mf.toFixed(2)}ms / 快档 ${ms.toFixed(2)}ms = ${(mf / ms).toFixed(1)}×，期望 ≥5×）`)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('load 两档：快档在写事务路径上等效（writer 写入后索引可被全档加载）', () => {
  const { root } = makeContainer(5)
  try {
    const c = new MemoryContainer(root)
    c.load()
    const writer = new MemoryWriter(c)
    writer.remember({
      title: '两档校验写入验证',
      content: '这条由快档事务写入，随后必须能被全档校验通过。',
      memory_type: 'world',
      source_session: 'twotier',
      source_message: 'twotier-1',
    })
    // 关键：写事务走的是快档；写完之后用全档（verify 默认）加载必须通过——
    // 否则说明快档写入产生了"全档认为不合法"的容器
    const fresh = new MemoryContainer(root)
    const idx = fresh.load()
    assert.ok(idx.entries.some((e) => e.title === '两档校验写入验证'), '写入的条目应在索引中')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
