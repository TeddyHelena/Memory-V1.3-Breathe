/**
 * ledger.test.mjs —— MemoryV1.2-Ledger 验收判据
 *
 * 判据来源：`00_记忆系统/docs/Memory-Ledger-施工单_20261008.md`
 * 纪律：
 *   · **判据写在实现之前**，第一版必须红（否则说明判据没咬住东西）
 *   · 每条判据配**反证**：只钉"该拒绝的拒绝了"，会把修法做成另一头的过度
 *   · 全部跑在**临时容器副本**上，绝不触碰生产容器
 *   · 崩溃与并发类的判据**不在本文件**（它们要真 kill / 真多进程）：
 *     锁 → `scripts/lock-race.mjs`；崩溃 → `scripts/crash-inject.mjs`
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

const SRC = { source_session: 'sess-ledger', source_message: 'msg-1' }

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ledger-'))
  for (const dir of ['hot', 'longterm', 'archive', 'pending']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }
  const entries = []
  const writeEntry = (id, layer, title, body, extra = {}) => {
    const file = `${layer}/${id}_${title}.md`
    fs.writeFileSync(
      path.join(root, file),
      ['---', `id: ${id}`, `layer: ${layer}`, `title: ${title}`, 'source: fixture',
        'tags: [fixture]', 'priority: 90', 'updated: 2026-10-01', 'checksum: ""',
        `summary: ${title}`, 'status: active',
        ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`),
        '---', '', body, ''].join('\n'),
      'utf-8',
    )
    entries.push({ id, layer, title, file, tags: ['fixture'], priority: 90, updated: '2026-10-01', summary: title, status: 'active', ...extra })
  }
  writeEntry('h01', 'hot', '偏好-先结论', '回答先给结论。')
  writeEntry('l01', 'longterm', '长期记忆-甲', '甲项目相关背景。')

  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(),
    source_root: root, entry_count: entries.length, entries,
    hot_order: ['h01'], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n', 'utf-8')

  const container = new MemoryContainer(root)
  container.load()
  const writer = new MemoryWriter(container)
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true })
  return { root, container, writer, cleanup }
}

/**
 * 把"另一个写入通道"精确塞进**事务建立快照的那一刻**：
 * 包一次 `container.load`（`transaction()` → `runTransaction()` 里必然调用它）。
 * 这样复现的是真实时序：**我们读完 → 别人改 → 我们提交**。
 */
function injectExternalEditAtSnapshot(container, root, file, from, to) {
  const origLoad = container.load.bind(container)
  let fired = false
  container.load = (opts) => {
    if (!fired) {
      fired = true
      const abs = path.join(root, file)
      const raw = fs.readFileSync(abs, 'utf-8')
      const patched = raw.replaceAll(from, to)
      if (patched === raw) throw new Error(`测试自身：外部改写没命中（${from}）`)
      fs.writeFileSync(abs, patched, 'utf-8')
      const future = new Date(Date.now() + 2000)
      fs.utimesSync(abs, future, future)
    }
    return origLoad(opts)
  }
  return () => { container.load = origLoad }
}

// ════════════════════════════════════════════════════════════════════════
// L-3 · 锁前读旧 / 正文回退（P1-4）
// 判据：另一通道先改正文、本次只改标题 → **正文不回退**
// ════════════════════════════════════════════════════════════════════════

test('L-3① 判据：另一通道在快照处改了正文，本次只改标题 → 新版必须带**外部那份正文**', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '第一版正文。', title: '原题', memory_type: 'world', ...SRC })
    const file = container.entryMeta(a.id).file
    const restore = injectExternalEditAtSnapshot(container, root, file, '第一版正文。', '外部通道改过的第二版正文。')
    let upd
    try {
      upd = writer.update(a.id, { title: '新题', reason: 'L-3 判据', ...SRC })
    } finally {
      restore()
    }
    const fresh = container.readEntry(upd.new_id)
    assert.match(fresh.content, /外部通道改过的第二版正文/,
      '⚠️ 正文被回退成锁外快照那一版 —— 别人在这期间的改动被静默抹掉了')
    assert.equal(fresh.frontmatter.title, '新题', '本次改的标题仍要生效')
  } finally {
    cleanup()
  }
})

test('L-3② 反证：没有外部改动时，update 的正文照常继承（不许为了修①把正文搞丢）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '没别人动过的正文。', title: '反证-题', memory_type: 'world', ...SRC })
    const upd = writer.update(a.id, { title: '反证-新题', reason: 'L-3 反证', ...SRC })
    assert.equal(container.readEntry(upd.new_id).content.trim(), '没别人动过的正文。', '正文必须完整继承')
  } finally {
    cleanup()
  }
})

test('L-3③ 只读标题的 update 不许改动正文（同一条链的另一半）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '正文不该因为改标题而变。', title: '只改题-原', memory_type: 'world', ...SRC })
    const upd = writer.update(a.id, { title: '只改题-新', reason: 'L-3③', ...SRC })
    assert.equal(container.readEntry(upd.new_id).content.trim(), '正文不该因为改标题而变。')
    assert.equal(container.readEntry(a.id).content.trim(), '正文不该因为改标题而变。', '旧版正文也不许被动')
  } finally {
    cleanup()
  }
})

test('L-3④ 同族回归：转正（confirm）也必须带**外部那份正文**（不修就是"改一半"）', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const cand = writer.propose({ content: '候选第一版正文。', title: '候选-题', memory_type: 'opinion', ...SRC })
    assert.equal(cand.layer, 'pending', '前置：确实落在候选区')
    const file = container.entryMeta(cand.id).file
    const restore = injectExternalEditAtSnapshot(container, root, file, '候选第一版正文。', '外部通道改过的候选正文。')
    const out = (() => { try { return writer.confirm(cand.id, { operator: 'teddy' }) } finally { restore() } })()
    const fresh = container.readEntry(out.id)
    assert.match(fresh.content, /外部通道改过的候选正文/,
      '⚠️ 转正把锁外快照那版正文写回去了 —— 另一通道的改动被抹掉')
    assert.equal(fresh.frontmatter.status, 'active', '转正本身要生效')
    assert.equal(container.entryMeta(out.id).layer, 'longterm', '层要迁移')
  } finally {
    cleanup()
  }
})

// ⚠️ 关于 `discard`：它同步改成了"事务内读"，但**没有可观测判据**——
//    墓碑会同时抹掉正文与标题（隐私删除口径），锁外快照写进去看不出差别。
//    如实标注：这一处只做了机制统一，**不假装有测试覆盖**。

// ════════════════════════════════════════════════════════════════════════
// L-1 · 崩溃自愈（单测那半边）
// 真崩溃那半边在 `scripts/crash-recovery.mjs`（要真 SIGKILL，单测验不了）。
// 这里钉两条**边界**：找得回要自愈并留痕；⛔ 找不回必须照旧 fail-fast。
// ════════════════════════════════════════════════════════════════════════

test('L-1① 索引指向缺失文件、但文件在别层 ⇒ 自愈 + 留痕（不阻断加载）', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '崩溃自愈用条目。', title: '自愈-甲', memory_type: 'world', ...SRC })
    // 手工制造"文件已移走、索引没跟上"（就是真崩溃留下的那个状态）
    const from = container.entryMeta(a.id).file
    const to = `archive/${path.basename(from)}`
    fs.renameSync(path.join(root, from), path.join(root, to))

    const c2 = new MemoryContainer(root)
    c2.load({ verify: true })   // 修复前这里会抛"条目文件缺失"
    assert.equal(c2.entryMeta(a.id).file, to, '索引必须被回正到实际位置')
    assert.equal(c2.repairEvents.length, 1, '⛔ 自愈必须留痕（不许静默修）')
    assert.match(c2.repairEvents[0], /崩溃自愈/)
  } finally {
    cleanup()
  }
})

test('L-1② 负控：文件**真的没了** ⇒ 必须照旧 fail-fast，不许粉饰成"已修复"', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '这条的文件会被彻底删掉。', title: '负控-乙', memory_type: 'world', ...SRC })
    fs.unlinkSync(path.join(root, container.entryMeta(a.id).file))

    const c2 = new MemoryContainer(root)
    assert.throws(() => c2.load({ verify: true }), /条目文件缺失/,
      '⚠️ 真丢文件却装成没事 —— 那会把数据丢失藏起来')
    assert.equal(c2.repairEvents.length, 0, '没修成就⛔不许报"已修"')
  } finally {
    cleanup()
  }
})

test('L-1③ 优先级：同 id 有多个候选时，必须认「名字没变的那个」（不许按层序瞎挑）', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '被搬层的条目正文。', title: '搬运-甲', memory_type: 'world', ...SRC })
    const from = container.entryMeta(a.id).file                 // longterm/<名>
    const base = path.basename(from)
    // 崩溃形态：文件被搬到 archive/，**名字没变**
    fs.renameSync(path.join(root, from), path.join(root, 'archive', base))
    // 诱饵：另一个同 id 前缀的文件，放在**层序更靠前**的 longterm/ 里
    fs.writeFileSync(path.join(root, 'longterm', `${a.id}_诱饵.md`),
      fs.readFileSync(path.join(root, 'archive', base), 'utf-8'), 'utf-8')

    const c2 = new MemoryContainer(root)
    c2.load({ verify: true })
    assert.equal(c2.entryMeta(a.id).file, `archive/${base}`,
      '⚠️ 挑中了诱饵 —— 自愈修错地方比不修更糟')
    assert.equal(c2.repairEvents.length, 1)
  } finally {
    cleanup()
  }
})

// ════════════════════════════════════════════════════════════════════════
// L-2/L-3 家族第三入口 · 路由 touch 落盘必须持锁
// 背景：修复前 `router.flushTouch()`（每 ≥30s 一次，注入装配时调）末尾直接
//       `container.saveIndex()`，**从不拿写锁** —— 插件里唯一一条这样的落盘路径。
//       靠 10-07 的三路合并兜底才没出事，但救不了 check-then-act 竞态。
// ════════════════════════════════════════════════════════════════════════

test('L-2⑤ 写事务包裹器：work 期间必须**持锁**，结束后必须释放', async () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const { acquireWriteLock } = await import('../lib/lock.js')
    let lockedInside = false
    let busyForOthers = false
    writer.withWriteTransaction(() => {
      lockedInside = fs.existsSync(path.join(root, '.memory-write.lock'))
      try { const h = acquireWriteLock(root); h.release() } catch { busyForOthers = true }
      return { ok: true }
    })
    assert.equal(lockedInside, true, '事务内的容器级改动必须持锁')
    assert.equal(busyForOthers, true, '持锁期间别的实例必须拿不到')
    assert.equal(fs.existsSync(path.join(root, '.memory-write.lock')), false, '事务结束必须释放锁')

    // 反证（就是修复前的形态）：不包事务地跑一段容器级改动，锁自始至终不在
    assert.equal(fs.existsSync(path.join(root, '.memory-write.lock')), false,
      '不包事务时锁本就不在 —— 这正是"从不拿锁的落盘路径"的形态')
  } finally {
    cleanup()
  }
})

test('L-2⑥ 接线守卫：index.ts 的 touch 落盘必须仍走写事务（⛔ 别把它拆回去）', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf-8')
  // 【2026-10-09 · C 段】守卫从"匹配一整行字面量"改成"**在同一段事务体里**找两个调用"：
  //   账本（injection-ledger）与 touch 现在**共用同一个写事务**落盘，字面量形态必然变。
  //   ⛔ 判据没有放宽：事务必须存在，且 `flushTouch` 必须**在事务体内部**，
  //     否则又回到"从不拿锁的落盘路径"（L-2 修的正是它）。
  const m = src.match(/writer\.withWriteTransaction\(\(\)\s*=>\s*\{([\s\S]*?)\}\)/)
  assert.ok(m, 'touch 落盘被拆出了写事务 —— 那就又变成"从不拿锁的落盘路径"了')
  assert.match(m[1], /router\.flushTouch\(\)/, 'flushTouch 必须在写事务体内部调用')
  assert.match(m[1], /injectionLedger\.flush\(\)/, '账本落盘也必须在这个事务里（⛔ 不许新开一条独立写路径）')
})
