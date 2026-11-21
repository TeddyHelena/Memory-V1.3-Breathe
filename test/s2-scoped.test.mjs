/**
 * s2-scoped.test.mjs —— MemoryV1.2-Scoped（S2）验收判据
 *
 * 判据来源：`00_记忆系统/docs/Memory-S2-Scoped-施工单_20261008.md` §二 / §三
 *
 * 纪律（照 S1 先例）：
 *   · **判据写在实现之前**，第一版跑出来必须是红的——否则说明判据没咬住任何东西。
 *   · **每条判据都配反证**：只钉"该拒绝的拒绝了"，不钉"该接受的还能接受"，就会把修法做成另一头的过度。
 *   · 全部跑在**临时容器副本**上，绝不触碰生产容器。
 *
 * 当前覆盖：S2-A（判重吞符号）。S2-B / S2-C / S2-D 随实现补入。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { searchLongterm } from '../lib/search.js'
import { MemoryWriter } from '../lib/writer.js'

const SRC = { source_session: 'sess-s2', source_message: 'msg-1' }

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-s2-'))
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

// ════════════════════════════════════════════════════════════════════════
// S2-A · 判重吞符号（P1-6）
// ════════════════════════════════════════════════════════════════════════

test('S2-A① 判据：「余额为 -5000 元」与「余额为 5000 元」不得被判重吸收', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const before = container.totalEntries()
    const a = writer.remember({ content: '余额为 -5000 元。', title: '账-负数', memory_type: 'world', ...SRC })
    const b = writer.remember({ content: '余额为 5000 元。', title: '账-正数', memory_type: 'world', source_session: 'sess-s2', source_message: 'msg-2' })

    assert.notEqual(b.id, a.id, '符号不同 = 事实相反，⛔ 不许吸收成同一条')
    assert.equal(container.totalEntries(), before + 2, '两条都必须在库')
    assert.equal(b.duplicate, undefined, '第二条不是重复，返回值里不该有 duplicate')
  } finally {
    cleanup()
  }
})

test('S2-A② 反证：真重复（同一个负数说两遍）仍然合并', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const before = container.totalEntries()
    const a = writer.remember({ content: '余额为 -5000 元。', title: '账-甲', memory_type: 'world', ...SRC })
    const b = writer.remember({ content: '余额为 -5000 元。', title: '账-乙', memory_type: 'world', source_session: 'sess-s2', source_message: 'msg-2' })

    assert.equal(b.id, a.id, '逐字重复必须仍然吸收')
    assert.equal(b.duplicate?.via, 'content')
    assert.equal(container.totalEntries(), before + 1, '不得产生第二条')
    assert.equal(container.entryMeta(a.id).access_count, 1, '记一次 access')
  } finally {
    cleanup()
  }
})

test('S2-A③ 反证：仅标点差异仍然合并（修法不许滑成"什么都不合并"）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '这句话只说一遍。', title: '标点-甲', memory_type: 'world', ...SRC })
    const b = writer.remember({ content: '这句话只说一遍', title: '标点-乙', memory_type: 'world', source_session: 'sess-s2', source_message: 'msg-2' })
    assert.equal(b.id, a.id, '标点差异属同一个意思，必须仍合并')
  } finally {
    cleanup()
  }
})

test('S2-A④ 千分位与裸数视为同一数值（1,000 ＝ 1000）；但小数点语义不许丢', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '额度 1,000 元。', title: '数-千分位', memory_type: 'world', ...SRC })
    const b = writer.remember({ content: '额度 1000 元。', title: '数-裸', memory_type: 'world', source_session: 'sess-s2', source_message: 'msg-2' })
    assert.equal(b.id, a.id, '千分位只是写法，数值相同 ⇒ 合并')

    const c = writer.remember({ content: '利率 1.5 个点。', title: '数-小数', memory_type: 'world', source_session: 'sess-s2', source_message: 'msg-3' })
    const d = writer.remember({ content: '利率 15 个点。', title: '数-整数', memory_type: 'world', source_session: 'sess-s2', source_message: 'msg-4' })
    assert.notEqual(d.id, c.id, '1.5 与 15 是两个不同的数，⛔ 不许因去掉小数点而撞车')
  } finally {
    cleanup()
  }
})

// ════════════════════════════════════════════════════════════════════════
// S2-B · 项目隔离（P1-5）
//
// 判据（施工单 §三）：A 存「每周五下午三点发布」、B 存同文 → **B 有自己的记录**；
// A 会话删不掉 B。实现口径：**同一性**用 `policy.sameScope`，
// 跨 scope 一律不合并（Teddy 2026-10-08 拍板），只回 `scope_collision` 提示。
// ════════════════════════════════════════════════════════════════════════

const SRC_A = { source_session: 'sess-A', source_message: 'msg-A' }
const SRC_B = { source_session: 'sess-B', source_message: 'msg-B' }

test('S2-B① 判据：A 项目存过的同文，B 项目里必须有自己的记录（不得被吸收）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const before = container.totalEntries()
    const a = writer.remember({ content: '每周五下午三点发布。', title: '发布节奏', memory_type: 'world', scope: 'project', scope_id: 'proj-A', ...SRC_A })
    const b = writer.remember({ content: '每周五下午三点发布。', title: '发布节奏', memory_type: 'world', scope: 'project', scope_id: 'proj-B', ...SRC_B })

    assert.notEqual(b.id, a.id, 'B 的项目记录必须独立存在，⛔ 不许被 A 吸收')
    assert.equal(container.totalEntries(), before + 2, '两条都必须在库')
    assert.equal(b.duplicate, undefined, 'B 这次不是"重复"，返回值里不该有 duplicate')
  } finally {
    cleanup()
  }
})

test('S2-B② 反证：同一 scope 内同文仍然吸收（隔离不许滑成"哪个项目都不合并"）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '每周五下午三点发布。', title: '发布节奏', memory_type: 'world', scope: 'project', scope_id: 'proj-A', ...SRC_A })
    const b = writer.remember({ content: '每周五下午三点发布。', title: '发布节奏-复述', memory_type: 'world', scope: 'project', scope_id: 'proj-A', source_session: 'sess-A', source_message: 'msg-A2' })
    assert.equal(b.id, a.id, '同一个项目里说两遍 = 同一件事，必须吸收')
    assert.equal(container.entryMeta(a.id).access_count, 1, '记一次 access')
  } finally {
    cleanup()
  }
})

test('S2-B③ 跨 scope 撞同文：回 scope_collision 提示，且不许碰对方条目', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '每周五下午三点发布。', title: '发布节奏', memory_type: 'world', scope: 'project', scope_id: 'proj-A', ...SRC_A })
    const b = writer.remember({ content: '每周五下午三点发布。', title: '发布节奏', memory_type: 'world', scope: 'project', scope_id: 'proj-B', ...SRC_B })

    assert.equal(b.scope_collision?.id, a.id, '必须回提示，指向另一 scope 里那条')
    assert.equal(b.scope_collision?.scope, 'project')
    assert.equal(b.scope_collision?.scope_id, 'proj-A')
    assert.equal(container.entryMeta(a.id).access_count, 0, '⛔ 对方条目的访问计数不许被改（跨项目写入痕迹）')
  } finally {
    cleanup()
  }
})

test('S2-B④ 已拍口径：global ↔ project 内容逐字相同也不合并', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const g = writer.remember({ content: '公司名是起源咨询。', title: '公司名', memory_type: 'world', scope: 'global', ...SRC_A })
    const p = writer.remember({ content: '公司名是起源咨询。', title: '公司名', memory_type: 'world', scope: 'project', scope_id: 'proj-A', ...SRC_B })

    assert.notEqual(p.id, g.id, '全局与项目算两条：跨 scope 合并会让项目记忆被全局记忆吸收')
    assert.equal(p.scope_collision?.id, g.id)
    assert.equal(container.entryMeta(g.id).access_count, 0, '全局那条不许被项目写入碰到')
  } finally {
    cleanup()
  }
})

test('S2-B⑤ 反证：global ↔ global 同文仍然合并', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '公司名是起源咨询。', title: '公司名-甲', memory_type: 'world', ...SRC_A })
    const b = writer.remember({ content: '公司名是起源咨询。', title: '公司名-乙', memory_type: 'world', ...SRC_B })
    assert.equal(b.id, a.id, '两边都是 global ⇒ 同一，必须吸收')
  } finally {
    cleanup()
  }
})

// ════════════════════════════════════════════════════════════════════════
// S2-C · 写入回归（缓存粒度 + 指纹记忆化）
//
// 判据（施工单 §三）：同台同参复跑归因台子，**斜率 ≤ 0.008 ms/条**（台子的事，见
// `docs/写入路径判定实验_20261008.md` 的复跑；单测只管**正确性不许被性能改动搭进去**）。
// 这里钉的就是那次改动最容易踩坏的三处：新增条目进没进语料、外部改动认不认得出、
// 指纹会不会被记成旧的。
// ════════════════════════════════════════════════════════════════════════

test('S2-C① 刚写的新条目必须立刻进语料（否则判重看不见它）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '刚写的一句话，尚未进任何缓存。', title: '缓存-新增', memory_type: 'world', ...SRC_A })
    assert.ok(container.corpus().has(a.id), '新增条目必须出现在语料里')
    const b = writer.remember({ content: '刚写的一句话，尚未进任何缓存。', title: '缓存-新增-复述', memory_type: 'world', ...SRC_B })
    assert.equal(b.id, a.id, '第二次写入必须能被判重看见 ⇒ 吸收')
  } finally {
    cleanup()
  }
})

test('S2-C② 自己改过的正文必须立刻生效（增量刷新不许返回陈旧正文）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '原始正文，第一版。', title: '缓存-改文', memory_type: 'world', ...SRC_A })
    // ⚠️ update 不原地改：它写**新版本**（旧版标 superseded），返回的是 `new_id`（没有 id）
    const upd = writer.update(a.id, { content: '改过的正文，第二版。', reason: 'S2-C 测试', ...SRC_A })
    const newId = upd.new_id
    assert.notEqual(newId, a.id, 'update 走版本化：新版本是新 id')

    assert.equal(container.readEntry(newId)?.content, '改过的正文，第二版。', '读回来必须是新版')
    assert.equal(container.corpus().get(newId)?.content, '改过的正文，第二版。', '语料里也必须是新版')
    assert.equal(container.entryMeta(a.id).status, 'superseded', '旧版必须标 superseded')

    // 指纹必须跟着换：拿**新版正文**再写一次要被吸收（证明语料里的指纹是新算的）
    const b = writer.remember({ content: '改过的正文，第二版。', title: '缓存-改文-复述', memory_type: 'world', ...SRC_B })
    assert.equal(b.id, newId, '新版正文重复说一遍 ⇒ 吸收到新版那条')
  } finally {
    cleanup()
  }
})

test('S2-C③ 外部改动（别的通道改了条目文件）必须能被认出来', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '通道一写的正文。', title: '缓存-外部', memory_type: 'world', ...SRC_A })
    const file = container.entryMeta(a.id).file

    // 模拟"另一个通道"直接改文件：绕开容器 API，只动磁盘
    // ⚠️ 必须 `replaceAll`：正文前 80 字会进 summary（frontmatter 在前），
    //    只替第一处会改成 summary、正文纹丝不动 —— 这条测试就白跑了（写测试时踩过）。
    const abs = path.join(root, file)
    const raw = fs.readFileSync(abs, 'utf-8')
    const patched = raw.replaceAll('通道一写的正文。', '通道二改过的正文。')
    assert.notEqual(patched, raw, '测试自身：替换必须命中（否则这条测试量不到任何东西）')
    fs.writeFileSync(abs, patched, 'utf-8')
    // 让 mtime 一定变化（同秒内写入可能 mtime 相同）
    const future = new Date(Date.now() + 2000)
    fs.utimesSync(abs, future, future)

    assert.equal(container.readEntry(a.id)?.content, '通道二改过的正文。', 'mtime 失配 ⇒ 必须重读，不许吃缓存')
    assert.equal(container.corpus().get(a.id)?.content, '通道二改过的正文。', '语料也必须整片重建到新版')

    const b = writer.remember({ content: '通道二改过的正文。', title: '缓存-外部-复述', memory_type: 'world', ...SRC_B })
    assert.equal(b.id, a.id, '外部改后的正文必须参与判重')
  } finally {
    cleanup()
  }
})

test('S2-C④ 反证：写事务开头重读索引这条并发防线不许被拆（旧内存索引不许覆盖外部改动）', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '并发防线-甲。', title: '并发-甲', memory_type: 'world', ...SRC_A })

    // 模拟另一个通道往磁盘索引里加了一条（我们内存里没有）
    const idxPath = path.join(root, 'index.json')
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf-8'))
    const outsider = { id: 'l99', layer: 'longterm', title: '外部条目', file: 'longterm/l99_外部条目.md', tags: [], priority: 50, updated: '2026-10-08', summary: '外部条目', status: 'active' }
    fs.writeFileSync(path.join(root, outsider.file), ['---', 'id: l99', 'layer: longterm', 'title: 外部条目', 'status: active', '---', '', '外部写入的正文。', ''].join('\n'), 'utf-8')
    idx.entries.push(outsider)
    idx.entry_count = idx.entries.length
    fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2) + '\n', 'utf-8')

    // 我们再写一条 —— 事务开头的 load() 必须看见外部那条
    const b = writer.remember({ content: '并发防线-乙。', title: '并发-乙', memory_type: 'world', ...SRC_B })
    assert.ok(b.id, '写入应成功')
    // 【2026-10-09 · L-5 改判】索引 = 快照 + 增量日志：本次写入可能只追了一条日志，
    // 裸读 `index.json` 会看不到自己的改动（判据失效，不是产品回归）。
    // 改成按**真身**读（load() = 快照 + 日志），要守的契约一字未改：外部新增不许被覆盖 + 本次写入要落。
    const after = new MemoryContainer(root).load()
    assert.ok(after.entries.some((e) => e.id === 'l99'), '⚠️ 外部新增的条目被覆盖了 —— 并发防线失效')
    assert.ok(after.entries.some((e) => e.id === b.id), '本次写入也要在索引里')
    assert.equal(after.entries.find((e) => e.id === a.id)?.id, a.id)
  } finally {
    cleanup()
  }
})

// ════════════════════════════════════════════════════════════════════════
// S2-D · 检索倒排缓存（+ S2-E 写后首检）
//
// 判据（施工单 §三 / 探针实测）：稳定态检索不许每次重建倒排；
// 写之后那次检索也不许退化成全量重建（增量更新倒排）。
// **最强的一条是 S2-D③**：增量结果必须与"另起一个容器从零重建"逐字一致——
// 倒排做增删最容易出的错就是"摘不干净"（幽灵命中）或"加重复了"。
// ════════════════════════════════════════════════════════════════════════

test('S2-D① 刚写的条目必须立刻能被检索到（检索缓存必须失效）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    // 先搜一次，把缓存捂热
    assert.equal(searchLongterm(container, '量子纠缠', { layerFilter: ['longterm'] }).length, 0, '预热时不该命中')

    const a = writer.remember({ content: '量子纠缠是这次要检索的目标。', title: '检索目标-量子', memory_type: 'world', ...SRC_A })
    const hits = searchLongterm(container, '量子纠缠', { layerFilter: ['longterm'] })
    assert.ok(hits.some((h) => h.id === a.id), '刚写的条目必须能被搜到，⛔ 不许吃陈旧倒排')
  } finally {
    cleanup()
  }
})

test('S2-D② 层过滤与 scope 不许互相串缓存', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '串缓存检查-甲项目的机密节奏。', title: '串缓存-项目', memory_type: 'world', scope: 'project', scope_id: 'proj-A', ...SRC_A })

    const inA = searchLongterm(container, '机密节奏', { layerFilter: ['longterm'], scopeContext: { projectId: 'proj-A' } })
    const inB = searchLongterm(container, '机密节奏', { layerFilter: ['longterm'], scopeContext: { projectId: 'proj-B' } })
    assert.ok(inA.some((h) => h.id === a.id), 'A 项目自己看得见')
    assert.equal(inB.some((h) => h.id === a.id), false, '⛔ B 项目不许因缓存串到 A 的条目')

    const onlyArchive = searchLongterm(container, '机密节奏', { layerFilter: ['archive'] })
    assert.equal(onlyArchive.length, 0, '层过滤不同 ⇒ 结果必须不同（不许拿 longterm 的缓存顶）')
  } finally {
    cleanup()
  }
})

test('S2-D③ 等价性：增量更新后的检索结果，必须与另起一个容器从零重建逐字一致', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    writer.remember({ content: '等价性语料甲：架构与性能的取舍。', title: '等价-甲', memory_type: 'world', ...SRC_A })
    writer.remember({ content: '等价性语料乙：安全边界的判据。', title: '等价-乙', memory_type: 'world', ...SRC_B })
    // 捂热缓存（此后每次检索都走缓存 / 增量）
    searchLongterm(container, '安全边界', { layerFilter: ['longterm'] })

    // 再造几条 + 改一条：逼增量路径同时处理「新增」与「内容变化」
    const c = writer.remember({ content: '等价性语料丙：流程与节奏的约束。', title: '等价-丙', memory_type: 'world', ...SRC_A })
    writer.update(c.id, { content: '等价性语料丙改：流程与节奏的**新**约束。', reason: 'S2-D 等价性', ...SRC_A })

    const QUERIES = ['架构 性能', '安全 边界', '流程 节奏', '语料']
    const incremental = QUERIES.map((q) => searchLongterm(container, q, { layerFilter: ['longterm'] }))

    // 另起一个容器，同一份盘上数据，**没有任何内存缓存** ⇒ 这就是"从零重建"的标准答案
    const fresh = new MemoryContainer(root)
    fresh.load()
    const fromScratch = QUERIES.map((q) => searchLongterm(fresh, q, { layerFilter: ['longterm'] }))

    assert.deepEqual(
      incremental.map((hits) => hits.map((h) => ({ id: h.id, score: h.score }))),
      fromScratch.map((hits) => hits.map((h) => ({ id: h.id, score: h.score }))),
      '⚠️ 增量倒排与从零重建结果不一致 —— 多半是"摘不干净"（幽灵命中）或"加重复了"',
    )
  } finally {
    cleanup()
  }
})

test('S2-D④ 反证：删条目后不许留幽灵命中（增量摘除必须彻底）', () => {
  const { root, container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '幽灵检查：这条马上要被忘掉。', title: '幽灵-甲', memory_type: 'world', ...SRC_A })
    writer.remember({ content: '幽灵检查：这条留着做对照。', title: '幽灵-乙', memory_type: 'world', ...SRC_B })
    assert.ok(searchLongterm(container, '幽灵检查', { layerFilter: ['longterm'] }).some((h) => h.id === a.id), '预热：能被搜到')

    writer.forget(a.id, { reason: 'S2-D 幽灵检查', ...SRC_A })

    const after = searchLongterm(container, '幽灵检查', { layerFilter: ['longterm'] })
    assert.equal(after.some((h) => h.id === a.id), false, '忘掉的条目不许还留在倒排里（幽灵命中）')

    const fresh = new MemoryContainer(root)
    fresh.load()
    const scratch = searchLongterm(fresh, '幽灵检查', { layerFilter: ['longterm'] })
    assert.deepEqual(after.map((h) => h.id), scratch.map((h) => h.id), '与从零重建一致')
  } finally {
    cleanup()
  }
})

test('S2-D⑤ 时态边界：条目到期那一刻，检索缓存必须跟着换', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const soon = new Date(Date.now() + 2000).toISOString()
    const a = writer.remember({
      content: '时态边界探针：这条两秒后过期。', title: '时态-到期', memory_type: 'world',
      valid_to: soon, ...SRC_A,
    })
    const q = '时态边界探针'
    const before = searchLongterm(container, q, { layerFilter: ['longterm'], now: new Date() })
    assert.ok(before.some((h) => h.id === a.id), '未到期 ⇒ 应当命中')

    // 同一个容器（同一份缓存），只把 now 推到期后
    const after = searchLongterm(container, q, { layerFilter: ['longterm'], now: new Date(Date.now() + 5000) })
    assert.equal(after.some((h) => h.id === a.id), false,
      '⚠️ 已到期却仍命中 —— 检索缓存把"时态"漏出 key 了（⛔ 不许拿 now 直接当 key 的代价就是这一条）')

    // 再回到"现在"，应当又能命中（不许把缓存写坏）
    const again = searchLongterm(container, q, { layerFilter: ['longterm'], now: new Date() })
    assert.ok(again.some((h) => h.id === a.id), '回到未到期视角 ⇒ 应当再次命中')
  } finally {
    cleanup()
  }
})

// ════════════════════════════════════════════════════════════════════════
// S2-F · 判重索引（追刀）：把"全量扫描"换成"只查命中桶"
//
// 设计上**漏加**才是危险方向（真重复检测不出来）；**漏删/留旧桶**只是多点无用功
// （候选取出来还会被指纹与同一性再判一次），所以判据钉在"每种变更之后，重写必须仍能命中"。
// ════════════════════════════════════════════════════════════════════════

test('S2-F① 新增后重写同文必须命中（索引桶随新增同步）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '索引桶检查：新增即入桶。', title: '桶-新增', memory_type: 'world', ...SRC_A })
    // 让索引先建一次（懒建），再写新条目，检查增量入桶
    writer.remember({ content: '索引桶检查：先建桶。', title: '桶-预热', memory_type: 'world', ...SRC_B })
    const b = writer.remember({ content: '索引桶检查：新增即入桶。', title: '桶-新增-复述', memory_type: 'world', ...SRC_A })
    assert.equal(b.id, a.id, '新增的条目必须在指纹桶里，否则判重看不见它')
    assert.equal(container.entryMeta(a.id).access_count, 1)
  } finally {
    cleanup()
  }
})

test('S2-F② 改文之后：新文命中、旧文不再命中（桶随改文换键）', () => {
  const { container, writer, cleanup } = makeFixture()
  try {
    const a = writer.remember({ content: '索引桶检查：第一版正文。', title: '桶-改文', memory_type: 'world', ...SRC_A })
    const upd = writer.update(a.id, { content: '索引桶检查：第二版正文。', reason: 'S2-F', ...SRC_A })
    const newId = upd.new_id

    const again = writer.remember({ content: '索引桶检查：第二版正文。', title: '桶-改文-复述', memory_type: 'world', ...SRC_B })
    assert.equal(again.id, newId, '改后的新正文必须能被判重命中')

    const oldAgain = writer.remember({ content: '索引桶检查：第一版正文。', title: '桶-改文-旧文', memory_type: 'world', ...SRC_B })
    assert.notEqual(oldAgain.id, newId, '旧正文不该命中新版（旧版已 superseded，不参与判重）')
  } finally {
    cleanup()
  }
})
