import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'
import { searchLongterm } from '../lib/search.js'

/**
 * 写事务回滚：**索引落盘失败时，被改写的条目文件必须一起还原**。
 *
 * 这条锁的是一个真实复现过的 FATAL（2026-09-28 复现，见 B1）：
 *   `update()` 先把旧条写成 `status: superseded`，再 `finishIndex()`；
 *   若索引落盘失败，回滚第①步要还原那个文件 —— 但它靠 `touchedFiles`，
 *   而当时**全代码没有一个调用点往 Map 里放东西** ⇒ 空转 ⇒
 *   索引 `active` / 文件 `superseded`，重启 `load({verify:true})` 不报错，
 *   该条记忆**从检索里静默消失**（实测命中 0 条）。
 *
 * 修法：快照紧贴写原语（`writeEntryFile` 里 `snapshotIfExists`），不靠"记得调用"。
 */

function makeContainer(dir) {
  fs.mkdirSync(path.join(dir, 'longterm'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'hot'), { recursive: true })
  const file = 'longterm/l01_测试条目.md'
  fs.writeFileSync(path.join(dir, file), [
    '---',
    'id: l01',
    'layer: longterm',
    'title: 测试条目',
    'tags: [测试]',
    'priority: 50',
    'updated: 2026-09-01',
    'summary: 原始摘要',
    'status: active',
    'memory_type: world',
    'version: 1',
    '---',
    '',
    '这是原始正文。',
    '',
  ].join('\n'))
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1',
    generated_at: new Date().toISOString(),
    source_root: dir,
    entry_count: 1,
    entries: [{ id: 'l01', layer: 'longterm', title: '测试条目', file, tags: ['测试'], priority: 50, updated: '2026-09-01', summary: '原始摘要', status: 'active', memory_type: 'world', version: 1 }],
    hot_order: [],
    archive_index: {},
    longterm_tags: {},
  }, null, 2) + '\n')
  const c = new MemoryContainer(dir)
  c.load({ verify: true })
  return { container: c, file, abs: path.join(dir, file) }
}

const fileStatus = (abs) => (/^status:\s*(.+)$/m.exec(fs.readFileSync(abs, 'utf-8')) ?? [])[1]?.trim()

test('🔴 回归：index 落盘失败 → 被改写的条目文件必须还原（不留 split-brain）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-rb-'))
  try {
    const { container, file, abs } = makeContainer(dir)
    const indexStatus = () => container.entryMeta('l01')?.status
    assert.equal(indexStatus(), 'active')
    assert.equal(fileStatus(abs), 'active')

    // 模拟「文件写成功、index.json 落盘失败」
    const orig = container.atomicWrite.bind(container)
    // 【L-5】两条持久化路径都要断：快照（mock）+ 增量日志（日志路径上放目录 ⇒ append 撞 EISDIR）。
    fs.mkdirSync(path.join(dir, 'index.delta.jsonl'), { recursive: true })
    container.atomicWrite = (p, c) => {
      if (String(p).endsWith('index.json')) throw new Error('【测试】index.json 落盘失败')
      return orig(p, c)
    }
    const writer = new MemoryWriter(container, { useWriteLock: false, operator: 'test' })
    assert.throws(() => writer.update('l01', {
      content: '这是纠正后的正文（新版本）。',
      title: '测试条目',
      reason: '用户要求更正',
      source_session: 'test-session',
      source_message: '把这条改一下',
    }), /回滚|写入失败/)
    container.atomicWrite = orig

    // 核心断言：两端必须一致（修前是 active vs superseded）
    assert.equal(indexStatus(), 'active', '索引应回滚到 active')
    assert.equal(fileStatus(abs), 'active', '⚠️ 被改写的文件没被还原 —— 回滚第①步空转（B1）')

    // 不能留下副本文件
    assert.deepEqual(fs.readdirSync(path.join(dir, 'longterm')), ['l01_测试条目.md'])

    // 重启不报错、且该条记忆仍能被检索到（修前：load 通过但命中 0 条 = 静默消失）
    const reloaded = new MemoryContainer(dir)
    reloaded.load({ verify: true })
    assert.equal(reloaded.entryMeta('l01')?.status, 'active')
    assert.equal(searchLongterm(reloaded, '原始正文', { topK: 5 }).length, 1, '记忆不应从检索里消失')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('正常路径不受影响：update 成功时新旧版本与索引一致', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-rb2-'))
  try {
    const { container } = makeContainer(dir)
    const writer = new MemoryWriter(container, { useWriteLock: false, operator: 'test' })
    const out = writer.update('l01', {
      content: '这是纠正后的正文（新版本）。',
      title: '测试条目',
      reason: '用户要求更正',
      source_session: 'test-session',
      source_message: '把这条改一下',
    })
    assert.equal(out.ok, true)
    assert.equal(container.entryMeta('l01')?.status, 'superseded')
    assert.equal(container.entryMeta(out.new_id)?.status, 'active')
    const reloaded = new MemoryContainer(dir)
    reloaded.load({ verify: true })
    assert.equal(reloaded.entryMeta('l01')?.status, 'superseded')
    assert.equal(reloaded.entryMeta(out.new_id)?.status, 'active')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ════════════════════════════════════════════════════════════
// B2：转正（rename）的回滚必须"搬回去"，不能当成新增文件删掉
// ════════════════════════════════════════════════════════════

/**
 * 这条锁的是一个**同源继承**的 FATAL（V1.0 就有，V1.2 未修，2026-09-30 修）。
 *
 * 机制：回滚第②步按「文件不在事务前集合里」判新增 —— 而 `moveEntryFile` 走 `renameSync`，
 * **移动也满足该判据**。于是回滚会把刚转正的文件 `unlink` 掉；
 * 而索引已还原成事务前快照（指向 `pending/xxx.md`）⇒ 文件没了、索引还在
 * ⇒ 下次启动 `load({verify:true})` 撞 fail-fast。
 *
 * 触发条件只需「finishIndex() 抛错」——这次用 index.json 落盘失败模拟。
 */
function makePendingContainer(dir) {
  fs.mkdirSync(path.join(dir, 'pending'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'longterm'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'hot'), { recursive: true })
  const file = 'pending/p01_待转正候选.md'
  fs.writeFileSync(path.join(dir, file), [
    '---',
    'id: p01',
    'layer: pending',
    'title: 待转正候选',
    'tags: [候选]',
    'priority: 60',
    'updated: 2026-09-01',
    'summary: 候选摘要',
    'status: pending',
    'memory_type: world',
    'version: 1',
    '---',
    '',
    '这是候选正文，转正后应当进 longterm。',
    '',
  ].join('\n'))
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1',
    generated_at: new Date().toISOString(),
    source_root: dir,
    entry_count: 1,
    entries: [{ id: 'p01', layer: 'pending', title: '待转正候选', file, tags: ['候选'], priority: 60, updated: '2026-09-01', summary: '候选摘要', status: 'pending', memory_type: 'world', version: 1 }],
    hot_order: [],
    archive_index: {},
    longterm_tags: {},
  }, null, 2) + '\n')
  const c = new MemoryContainer(dir)
  c.load({ verify: true })
  return { container: c, file, abs: path.join(dir, file) }
}

test('🔴 回归 B2：转正途中 index 落盘失败 → 文件必须**搬回 pending**，不能被删', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-b2-'))
  try {
    const { container } = makePendingContainer(dir)
    const writer = new MemoryWriter(container, { useWriteLock: false, operator: 'test' })
    const orig = container.atomicWrite.bind(container)
    // 【L-5】两条持久化路径都要断：快照（mock）+ 增量日志（日志路径上放目录 ⇒ append 撞 EISDIR）。
    // 只断一条时改动会从另一条落盘 —— 那是成功不是失败，判据前提变了。
    fs.mkdirSync(path.join(dir, 'index.delta.jsonl'), { recursive: true })
    container.atomicWrite = (p, c) => {
      if (String(p).endsWith('index.json')) throw new Error('index.json 落盘失败')
      return orig(p, c)
    }
    // 回滚本身也要写索引，会撞同一个 mock（加上日志路径是目录）⇒ 抛 AggregateError。
    // 这是**测试自己制造的双重失败**，不是产品缺陷；下面那两条断言才是要守的契约。
    assert.throws(() => writer.confirm('p01', { targetLayer: 'longterm' }),
      /index\.json 落盘失败|回滚未完整完成/)
    container.atomicWrite = orig

    // ① 文件必须回到原处（修前：被 unlink，两个目录都找不到它）
    const pendingFiles = fs.readdirSync(path.join(dir, 'pending'))
    const longtermFiles = fs.readdirSync(path.join(dir, 'longterm'))
    assert.equal(pendingFiles.length, 1, `⚠️ pending/ 下应恰有 1 个文件，实际 ${JSON.stringify(pendingFiles)}（B2：被当成新增删掉了）`)
    assert.equal(longtermFiles.length, 0, `⚠️ longterm/ 不该留下文件，实际 ${JSON.stringify(longtermFiles)}`)

    // ② 索引必须指回原文件（修前：索引指 pending/，文件却已不在）
    assert.equal(container.entryMeta('p01')?.file, 'pending/p01_待转正候选.md')
    assert.equal(container.entryMeta('p01')?.layer, 'pending')

    // ③ 重启必须能过——修前这里撞 fail-fast（索引指向不存在的文件）
    const reloaded = new MemoryContainer(dir)
    reloaded.load({ verify: true })
    assert.equal(reloaded.entryMeta('p01')?.file, 'pending/p01_待转正候选.md')

    // ④ 该候选仍能被读出来（不是"索引在、内容没了"）
    assert.match(reloaded.readEntry('p01').content, /候选正文/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('正常路径不受影响：转正成功时文件在 longterm、索引同步', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-b2-ok-'))
  try {
    const { container } = makePendingContainer(dir)
    const writer = new MemoryWriter(container, { useWriteLock: false, operator: 'test' })
    const out = writer.confirm('p01', { targetLayer: 'longterm' })
    assert.equal(out.ok, true)
    assert.equal(fs.readdirSync(path.join(dir, 'pending')).length, 0)
    assert.equal(fs.readdirSync(path.join(dir, 'longterm')).length, 1)
    assert.match(container.entryMeta('p01').file, /^longterm\//)
    const reloaded = new MemoryContainer(dir)
    reloaded.load({ verify: true })
    assert.match(reloaded.entryMeta('p01').file, /^longterm\//)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
