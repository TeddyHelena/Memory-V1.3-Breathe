/**
 * writer-ingest-wiring.test.mjs —— V1.2「接线」（③）的验收判据
 *
 * 判据来源：MemoryV1.2-理想形态提案 §五-③
 *   ① 新增一条记忆后，frontmatter 里 `decay_type` / `last_accessed` / `access_count` 齐备
 *   ② 重复内容第二次写入**不产生新条目**（撞内容；撞标题且 decay_type 相同）
 *   ③ 非法 decay_type **fail-closed**：拒写，且容器一点没脏
 *   ④ **索引与文件口径一致**（本仓反复踩过的分叉坑：文件有新值、索引还是旧值）
 *
 * 纪律：判据写在实现之前。第一版跑出来必须是红的 —— 否则说明判据没咬住任何东西。
 * 纪律：全部在临时容器副本上跑，绝不触碰生产容器。
 *
 * 为什么"索引也要有 decay_type"也算判据：
 *   路由打分读的是 `container.entryMeta(id).decay_type`（索引），**不是条目文件**。
 *   只把字段写进文件 = 接线接了一半，路由永远读不到 —— 那正是"看起来接好了"的假象。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

const SRC = { source_session: 'sess-wiring', source_message: 'msg-1' }

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-wiring-'))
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
  // 一条 core 条目：用来验「update 继承 decay_type」
  writeEntry('l02', 'longterm', '长期记忆-乙', '乙项目相关背景。', { decay_type: 'core' })

  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: new Date().toISOString(),
    source_root: root, entry_count: entries.length, entries,
    hot_order: ['h01'], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n', 'utf-8')

  const container = new MemoryContainer(root)
  container.load()
  const writer = new MemoryWriter(container, { operator: 'tester', allowPurge: false })
  return { root, container, writer, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

/** 拿一个 id 在两个真源上的值：文件 frontmatter 与索引 meta */
const both = (container, id) => ({
  file: container.readEntry(id)?.frontmatter,
  index: container.entryMeta(id),
})

test('① remember 默认：decay_type=process（2026-10-10 改口径：默认快衰），三个字段齐备，且索引与文件同源', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const out = writer.remember({ content: '接线验收用的一条新记忆。', title: '接线-甲', memory_type: 'world', ...SRC })
    assert.equal(out.ok, true)
    const { file, index } = both(container, out.id)
    assert.equal(file.decay_type, 'process', '默认应为 process（2026-10-10 改口径；core 只能显式抬升）')
    assert.ok(file.last_accessed, 'last_accessed 必须有值（写入那一刻就是一次唤起）')
    assert.equal(file.access_count, 0)
    assert.equal(file.lifecycle, 'active')
    assert.equal(index.decay_type, 'process', '索引里没有的话，路由永远读不到 —— 等于没接（2026-10-10 默认改快衰）')
    assert.equal(index.last_accessed, file.last_accessed)
    assert.equal(index.access_count, 0)
  } finally {
    cleanup()
  }
})

test('① 显式 decay_type=core：照写（不自动晋升，但显式必须被尊重）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const out = writer.remember({ content: '这是一条底线级记忆。', title: '接线-core', memory_type: 'opinion', decay_type: 'core', ...SRC })
    assert.equal(both(container, out.id).file.decay_type, 'core')
  } finally {
    cleanup()
  }
})

test('③ 非法 decay_type：fail-closed（拒写，容器一点没脏）', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const before = container.totalEntries()
    const filesBefore = fs.readdirSync(path.join(root, 'longterm')).length
    assert.throws(
      () => writer.remember({ content: '不该落盘的内容。', title: '接线-非法', memory_type: 'world', decay_type: 'forever', ...SRC }),
      (error) => error.code === 'INVALID_INPUT' && /decay_type/.test(error.message),
    )
    assert.equal(container.totalEntries(), before, '拒写不得新增条目')
    assert.equal(fs.readdirSync(path.join(root, 'longterm')).length, filesBefore, '拒写不得留文件')
  } finally {
    cleanup()
  }
})

test('① propose：decay_type=process（可能是噪声，快衰）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const out = writer.propose({ content: '我推断他更喜欢先结论。', title: '接线-process', memory_type: 'opinion', ...SRC })
    assert.equal(out.layer, 'pending')
    const { file, index } = both(container, out.id)
    assert.equal(file.decay_type, 'process')
    assert.equal(index.decay_type, 'process')
  } finally {
    cleanup()
  }
})

test('② 撞内容（仅标点差异）：不新建条目，改记一次 access', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const first = writer.remember({ content: '重复内容判定：这句话只说一遍。', title: '接线-重复甲', memory_type: 'world', ...SRC })
    const countAfterFirst = container.totalEntries()
    const second = writer.remember({ content: '重复内容判定：这句话只说一遍', title: '接线-重复乙', memory_type: 'world', source_session: 'sess-wiring', source_message: 'msg-2' })

    assert.equal(second.ok, true)
    assert.equal(second.id, first.id, '应当命中既有条目，而不是新建')
    assert.equal(second.duplicate?.via, 'content')
    assert.equal(container.totalEntries(), countAfterFirst, '不得产生第二条')

    const { file, index } = both(container, first.id)
    assert.equal(file.access_count, 1, '"又写了一次同一件事" = 又一次唤起')
    assert.equal(index.access_count, 1, '索引必须跟着走（否则就是那个分叉坑）')
  } finally {
    cleanup()
  }
})

test('① 转正即重打标：候选(process) → 正式(recent)；人工给 core 的原样保留', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    // 候选默认 process
    const p1 = writer.propose({ content: '我推断他会选择先看数据。', title: '接线-转正甲', memory_type: 'opinion', ...SRC })
    assert.equal(container.entryMeta(p1.id).decay_type, 'process')
    writer.confirm(p1.id)
    assert.equal(container.entryMeta(p1.id).decay_type, 'recent', '人工确认过 = 不再是"可能噪声"')
    assert.equal(container.readEntry(p1.id).frontmatter.decay_type, 'recent', '文件与索引必须一致')
    assert.equal(container.entryMeta(p1.id).access_count, 0, '转正不该重置访问计数')

    // 显式 core 的候选，转正后仍是 core
    const p2 = writer.propose({ content: '这是一条底线级推断。', title: '接线-转正乙', memory_type: 'opinion', decay_type: 'core', ...SRC })
    writer.confirm(p2.id)
    assert.equal(container.entryMeta(p2.id).decay_type, 'core', 'core 是人工给的，不许被改写')
  } finally {
    cleanup()
  }
})

test('② 撞标题但正文不同：不合并 —— 新建 + 回一条撞车提示（合并=不可逆的语义损失）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const before = container.totalEntries()
    const first = writer.remember({ content: '第一段内容，讲的是甲。', title: '接线-撞标题', memory_type: 'world', ...SRC })
    const second = writer.remember({ content: '第二段内容，讲的是乙，与上一段不同。', title: '接线-撞标题', memory_type: 'world', source_session: 'sess-wiring', source_message: 'msg-3' })

    // 口径（刻意保守）：内容指纹精确命中 = 同一句话 → 吸收；
    // 标题撞车而正文不同 = **只是标题短**，可能压根不是一件事。
    // 合并的方向是把两件事合成一件，不可逆；所以这里只提示、不吞。
    assert.notEqual(second.id, first.id, '正文不同不许被吞掉')
    assert.equal(second.duplicate, undefined)
    assert.equal(second.title_collision?.id, first.id, '必须告诉调用方撞上了谁')
    assert.equal(container.totalEntries(), before + 2)
  } finally {
    cleanup()
  }
})

test('边界：remember 不得把正式记忆吸进候选区（内容撞上 pending 也要新建）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const p = writer.propose({ content: '候选区里的一条推断。', title: '接线-通道甲', memory_type: 'opinion', ...SRC })
    const r = writer.remember({ content: '候选区里的一条推断。', title: '接线-通道乙', memory_type: 'world', ...SRC })
    assert.notEqual(r.id, p.id, 'remember 的目标是正式记忆，不是把候选区那条"升格"')
    assert.equal(container.entryMeta(r.id).layer, 'longterm')
    assert.equal(container.entryMeta(p.id).layer, 'pending')
  } finally {
    cleanup()
  }
})

test('② propose 撞上已确认的正式记忆：不新建候选，记一次 access', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const first = writer.remember({ content: '已经确认过的事实。', title: '接线-已确认', memory_type: 'world', ...SRC })
    const before = container.totalEntries()
    const again = writer.propose({ content: '已经确认过的事实', title: '接线-再推断', memory_type: 'world', source_session: 'sess-wiring', source_message: 'msg-6' })
    assert.equal(again.id, first.id)
    assert.equal(again.duplicate?.via, 'content')
    assert.equal(container.totalEntries(), before, '候选区不堆重复')
    assert.equal(container.entryMeta(first.id).access_count, 1)
  } finally {
    cleanup()
  }
})

test('② 不误伤：标题相同但 decay_type 不同 → 两条都要在', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const first = writer.remember({ content: '底线相关的内容。', title: '接线-同名不同性', memory_type: 'world', decay_type: 'core', ...SRC })
    const second = writer.remember({ content: '普通相关的内容。', title: '接线-同名不同性', memory_type: 'world', source_session: 'sess-wiring', source_message: 'msg-4' })
    assert.notEqual(second.id, first.id, 'decay_type 不同 = 不是同一条记忆')
    assert.equal(second.duplicate, undefined)
  } finally {
    cleanup()
  }
})

test('① update：新版本继承旧版 decay_type（纠正不该改变衰减性质）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    assert.equal(container.entryMeta('l02').decay_type, 'core')
    const out = writer.update('l02', { content: '乙项目背景（修正版）。', reason: '补充', source_session: 's', source_message: 'm9' })
    const { file, index } = both(container, out.new_id)
    assert.equal(file.decay_type, 'core', 'update 必须继承，不能重置成 recent')
    assert.equal(index.decay_type, 'core')
    assert.equal(container.entryMeta('l02').status, 'superseded')
  } finally {
    cleanup()
  }
})

test('④ 判重后的索引与文件必须一致（重载一次再验）', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const first = writer.remember({ content: '一致性验收内容。', title: '接线-一致', memory_type: 'world', ...SRC })
    writer.remember({ content: '一致性验收内容', title: '接线-一致', memory_type: 'world', source_session: 'sess-wiring', source_message: 'msg-5' })
    const reloaded = new MemoryContainer(root)
    reloaded.load()
    assert.equal(reloaded.entryMeta(first.id).access_count, 1)
    assert.equal(reloaded.readEntry(first.id).frontmatter.access_count, 1)
    assert.equal(reloaded.entryMeta(first.id).decay_type, 'process')   // 2026-10-10 默认改快衰
  } finally {
    cleanup()
  }
})

test('回归：opinion 仍自动进 hot_order（接线不得改动既有行为）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const out = writer.remember({ content: '他偏好先结论。', title: '接线-常驻', memory_type: 'opinion', ...SRC })
    assert.ok(container.getIndex().hot_order.includes(out.id))
  } finally {
    cleanup()
  }
})
