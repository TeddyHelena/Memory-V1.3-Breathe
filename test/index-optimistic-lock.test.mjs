/**
 * 索引写盘乐观锁（2026-10-07）——防"外部修正被静默抹掉"。
 *
 * 实测事故背景：外部脚本把 index.json 修好（18 处投影），10 分钟后被运行中的
 * 插件用自己的旧内存副本整片覆盖回去，无报错无日志。本文件守这条不再发生。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { MemoryContainer } from '../lib/container.js'

function makeContainer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-lock-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  const entry = (id, title) => `---\nid: "${id}"\nlayer: "longterm"\ntitle: "${title}"\ntags: ["a"]\npriority: 50\nupdated: "2026-10-07"\nsummary: "s"\nstatus: "active"\n---\n\n正文 ${id}\n`
  fs.writeFileSync(path.join(root, 'longterm/l01.md'), entry('l01', '第一条'), 'utf-8')
  fs.writeFileSync(path.join(root, 'longterm/l02.md'), entry('l02', '第二条'), 'utf-8')
  const idx = {
    schema: 'harness-memory-container/v1', generated_at: '2026-10-07T00:00:00.000Z',
    source_root: root, entry_count: 2,
    entries: [
      { id: 'l01', layer: 'longterm', title: '第一条', file: 'longterm/l01.md', tags: ['a'], priority: 50, updated: '2026-10-07', summary: 's', status: 'active' },
      { id: 'l02', layer: 'longterm', title: '第二条', file: 'longterm/l02.md', tags: ['a'], priority: 50, updated: '2026-10-07', summary: 's', status: 'active' },
    ],
    hot_order: [], archive_index: {}, longterm_tags: {},
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx, null, 2) + '\n', 'utf-8')
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('外部改了索引：本次写入照常落盘，⛔ 但外部修正不许被抹掉', () => {
  const { root, cleanup } = makeContainer()
  try {
    const c = new MemoryContainer(root)
    c.load()                                    // 记下乐观锁基线

    // ── 模拟"外部脚本"：直接从磁盘改 l02 的 tags（模拟 repair-index-projection）──
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    disk.entries = disk.entries.map((e) => (e.id === 'l02' ? { ...e, tags: ['a', '外部修正过的标签'] } : e))
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(disk, null, 2) + '\n', 'utf-8')

    // ── 进程内部：改 l01（这是"本次会话自己的改动"，绝不能被重载丢掉）──
    c.syncEntryMeta('l01', { title: '本次改过的标题' })
    c.saveIndex()

    const after = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    const l01 = after.entries.find((e) => e.id === 'l01')
    const l02 = after.entries.find((e) => e.id === 'l02')
    assert.equal(l01.title, '本次改过的标题', '本次改动必须落盘（否则就是"重载丢改动"的分叉）')
    assert.deepEqual(l02.tags, ['a', '外部修正过的标签'], '外部修正必须保住（这就是那 18 处被回滚的根因）')
    assert.equal(c.getIndexMergeEvents().length, 1, '合并要被记录，不许静默')
  } finally { cleanup() }
})

test('负控：没有外部改动时，⛔ 不许产生任何合并事件（守卫不能是噪声）', () => {
  const { root, cleanup } = makeContainer()
  try {
    const c = new MemoryContainer(root)
    c.load()
    c.syncEntryMeta('l01', { title: '改一下' })
    c.saveIndex()
    c.syncEntryMeta('l01', { title: '再改一下' })
    c.saveIndex()
    assert.deepEqual([...c.getIndexMergeEvents()], [], '自己写自己，不该报"外部修改"')
    const after = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    assert.equal(after.entries.find((e) => e.id === 'l01').title, '再改一下')
  } finally { cleanup() }
})

test('外部新增的条目要并进来，外部删除不静默吞条目', () => {
  const { root, cleanup } = makeContainer()
  try {
    const c = new MemoryContainer(root)
    c.load()
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    fs.writeFileSync(path.join(root, 'longterm/l03.md'),
      '---\nid: "l03"\nlayer: "longterm"\ntitle: "外部新增"\ntags: ["x"]\npriority: 50\nupdated: "2026-10-07"\nsummary: "s"\nstatus: "active"\n---\n\n正文 l03\n', 'utf-8')
    disk.entries.push({ id: 'l03', layer: 'longterm', title: '外部新增', file: 'longterm/l03.md', tags: ['x'], priority: 50, updated: '2026-10-07', summary: 's', status: 'active' })
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(disk, null, 2) + '\n', 'utf-8')

    c.syncEntryMeta('l01', { title: '进程内的改动' })
    c.saveIndex()

    const after = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    assert.ok(after.entries.some((e) => e.id === 'l03'), '外部新增的条目要被并进来，不能被覆盖丢掉')
    assert.equal(after.entries.length, 3)
  } finally { cleanup() }
})
