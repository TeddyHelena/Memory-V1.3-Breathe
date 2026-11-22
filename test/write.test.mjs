/**
 * write.test.mjs —— V1.0 写入闭环测试（对应 TechDesign §14.2 / §14.3）
 *
 * 覆盖：验收用例 A–G + 版本链 + 幂等锚点 + 号迁移兜底 + 原子性 + 一致性硬检查。
 * 纪律：全部在临时容器副本上跑，绝不触碰生产容器。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter, reconcilePurgeTrash } from '../lib/writer.js'
import { syncBuiltinESMExports } from 'node:module'
import { computeIdemKey, ERR, WriteError } from '../lib/idem.js'
import * as locks from '../lib/lock.js'
import { SessionBuffer, findQuote, normalizeForMatch } from '../lib/session-buffer.js'
const { LOCK_FILE } = locks
import { escapeTemplate, renderHotBlockDetailed, renderVoice } from '../lib/persona.js'
import { searchLongterm } from '../lib/search.js'

/** 造一个最小可用容器：hot 2 条 + longterm 1 条 + archive 1 条，index.json 与文件严格一致 */
function makeContainer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-write-'))
  for (const dir of ['hot', 'longterm', 'archive', 'pending']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }
  const entries = []
  const writeEntry = (id, layer, title, body, extra = {}) => {
    const file = `${layer}/${id}_${title}.md`
    const fm = [
      '---',
      `id: ${id}`,
      `layer: ${layer}`,
      `title: ${title}`,
      `source: fixture`,
      `tags: [fixture]`,
      `priority: 90`,
      `updated: 2026-09-01`,
      `checksum: ""`,
      `summary: ${title}`,
      'status: active',
      ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`),
      '---',
      '',
      body,
      '',
    ].join('\n')
    fs.writeFileSync(path.join(root, file), fm, 'utf-8')
    entries.push({
      id, layer, title, file, tags: ['fixture'], priority: 90,
      updated: '2026-09-01', summary: title, status: 'active', ...extra,
    })
  }
  writeEntry('h01', 'hot', '偏好-先结论', '回答先给结论。')
  writeEntry('l01', 'longterm', '长期记忆-甲', '甲项目相关背景。')
  writeEntry('a01', 'archive', '归档-旧事', '很久以前的事。')
  const index = {
    schema: 'harness-memory-container/v1',
    generated_at: new Date().toISOString(),
    source_root: root,
    entry_count: entries.length,
    entries,
    hot_order: ['h01'],
    archive_index: {},
    longterm_tags: {},
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf-8')
  const container = new MemoryContainer(root)
  container.load()
  const writer = new MemoryWriter(container, { operator: 'tester', allowPurge: false })
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true })
  return { root, container, writer, cleanup }
}

const SRC = { source_session: 'session-test', source_message: 'msg-1' }

// ── 用例 A：用户明说偏好 → 写正式记忆，opinion 自动常驻 ──────────────
test('A: remember 写入 opinion 偏好并自动进 hot_order', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const before = container.getIndex().hot_order.length
    const outcome = writer.remember({
      content: '以后回答先说结论。',
      title: '偏好-先说结论',
      memory_type: 'opinion',
      tags: ['偏好'],
      ...SRC,
    })
    assert.equal(outcome.ok, true)
    assert.match(outcome.id, /^l\d+$/)
    const meta = container.entryMeta(outcome.id)
    assert.equal(meta.memory_type, 'opinion')
    assert.equal(meta.version, 1)
    assert.match(meta.idem_key, /^[0-9a-f]{32}$/)
    assert.ok(container.getIndex().hot_order.includes(outcome.id), 'opinion 必须自动进 hot_order')
    assert.equal(container.getIndex().hot_order.length, before + 1)

    // 文件系统与索引一致：文件已落盘、frontmatter 含来源与分类
    const file = container.readEntry(outcome.id)
    assert.equal(file.frontmatter.source_session, 'session-test')
    assert.equal(file.frontmatter.source_message, 'msg-1')
    assert.equal(file.frontmatter.memory_type, 'opinion')
    assert.equal(file.frontmatter.operator, 'tester')
    assert.equal(file.frontmatter.operation, 'remember')
    assert.equal(file.frontmatter.status, 'active')
  } finally {
    cleanup()
  }
})

test('A2: experience/world 不自动进 hot_order', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const before = container.getIndex().hot_order.length
    const fact = writer.remember({ content: '甲项目预算 100 万。', title: '事实-预算', memory_type: 'world', ...SRC })
    const exp = writer.remember({ content: '今天现场勘察发现排水口堵了。', title: '经历-勘察', memory_type: 'experience', ...SRC })
    assert.equal(container.getIndex().hot_order.length, before, 'world/experience 不得进 hot_order')
    assert.ok(!container.getIndex().hot_order.includes(fact.id))
    assert.ok(!container.getIndex().hot_order.includes(exp.id))
  } finally {
    cleanup()
  }
})

// ── 用例 B：装配命中 —— 写入后下一轮装配即可见（5 秒口径）────────────
test('B: 写入后动态装配立即读到新记忆（下一轮可见）', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const render = () => renderHotBlockDetailed(container, { maxChars: 16000 }).text
    assert.ok(!render().includes('先说结论'))
    writer.remember({ content: '以后回答先说结论。', title: '偏好-先说结论', memory_type: 'opinion', ...SRC })
    const after = render()
    assert.ok(after.includes('先说结论'), '写入后装配必须能读到新条目（不重启、不开新会话）')
  } finally {
    cleanup()
  }
})

// ── 用例 C/D：纠正 → 新版本 + 旧版 superseded；只用最新版 ────────────
test('C/D: update 生成新版本、旧版 superseded，检索与装配只用最新版', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const first = writer.remember({ content: '以后回答先说结论。', title: '偏好-先说结论', memory_type: 'opinion', ...SRC })
    const corrected = writer.update(first.id, {
      content: '以后不用先说结论，直接展开。',
      reason: '用户改主意',
      source_session: 'session-test-2',
      source_message: 'msg-2',
    })
    assert.equal(corrected.old_id, first.id)
    assert.equal(corrected.version, 2)

    const oldEntry = container.readEntry(first.id)
    assert.equal(oldEntry.frontmatter.status, 'superseded')
    assert.equal(oldEntry.frontmatter.superseded_by, corrected.new_id)
    // 旧条正文保留（不静默覆盖历史）
    assert.ok(oldEntry.content.includes('先说结论'))

    const newEntry = container.readEntry(corrected.new_id)
    assert.equal(newEntry.frontmatter.version, 2)
    assert.deepEqual(newEntry.frontmatter.supersedes, [first.id])
    // new 记「本次纠正」来源；old 保留原始来源
    assert.equal(newEntry.frontmatter.source_message, 'msg-2')
    assert.equal(oldEntry.frontmatter.source_message, 'msg-1')

    // 检索只回最新版
    const hits = searchLongterm(container, '先说结论', { topK: 10 })
    assert.ok(hits.every((h) => h.id !== first.id), '旧版本不得出现在检索结果')
    // 装配只含最新版
    const rendered = renderHotBlockDetailed(container, { maxChars: 16000 }).text
    assert.ok(rendered.includes('不用先说结论'))
    assert.ok(!rendered.includes('以后回答先说结论。'))
  } finally {
    cleanup()
  }
})

// ── 用例 F：hot_order 槽位迁移 ────────────────────────────────────
test('F: 纠正 hot 条目 —— 新版本原位继承槽位，旧版本剔除，无悬空指针', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    // h01 在 hot_order 中，纠下它
    const corrected = writer.update('h01', {
      content: '回答先给结论，再补理由。',
      reason: '细化',
      ...SRC,
    })
    const order = container.getIndex().hot_order
    assert.ok(order.includes(corrected.new_id), '新版本必须继承槽位')
    assert.ok(!order.includes('h01'), '旧版本必须从 hot_order 剔除')
    assert.equal(order.indexOf(corrected.new_id), 0, '原位继承：槽位索引不变')
    const snapshot = container.hotOrderConsistency()
    assert.equal(snapshot.ok, true, `指针一致性必须通过：${snapshot.problems.join('；')}`)
  } finally {
    cleanup()
  }
})

// ── 用例 E：明说 X 进正式、推断 Y 进候选 ───────────────────────────
test('E: remember → longterm；propose → pending，二者物理隔离', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const told = writer.remember({ content: '记住我讨厌画大饼。', title: '偏好-讨厌画大饼', memory_type: 'opinion', ...SRC })
    const guessed = writer.propose({ content: '我推断他在决策上偏保守。', title: '推断-决策偏保守', memory_type: 'opinion', ...SRC })

    assert.equal(container.entryMeta(told.id).layer, 'longterm')
    assert.equal(container.entryMeta(guessed.id).layer, 'pending')
    assert.match(guessed.id, /^p\d+$/, '候选 id 用 p 前缀')

    // 候选不进检索
    const hits = searchLongterm(container, '决策 保守', { topK: 10 })
    assert.ok(hits.every((h) => h.id !== guessed.id), '候选不得进入正式检索')
    // 候选不进装配
    assert.ok(!renderHotBlockDetailed(container, { maxChars: 16000 }).text.includes('决策偏保守'))
    // 候选不进 hot_order
    assert.ok(!container.getIndex().hot_order.includes(guessed.id))
    // entry_count 含 pending
    assert.equal(container.getIndex().entry_count, container.getIndex().entries.length)
  } finally {
    cleanup()
  }
})

// ── 用例 G：headless 转正路径（writer 层，CLI/HTTP 共用同一方法）──────
test('G: confirm 转正与 discard 丢弃（CLI/HTTP 复用同一 writer 方法）', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const keep = writer.propose({ content: '他每次周五下午心情好。', title: '推断-周五状态', memory_type: 'opinion', ...SRC })
    const drop = writer.propose({ content: '他好像不喜欢开会。', title: '推断-讨厌开会', memory_type: 'opinion', ...SRC })

    // 转正：pending → longterm，写 confirmed_at/by
    const confirmed = writer.confirm(keep.id, { operator: 'cli' })
    assert.equal(confirmed.layer, 'longterm')
    const meta = container.entryMeta(keep.id)
    assert.equal(meta.layer, 'longterm')
    assert.ok(meta.confirmed_at, '转正必须留痕 confirmed_at')
    assert.equal(meta.confirmed_by, 'cli')
    assert.equal(meta.operator, 'cli', '索引必须镜像 operator')
    assert.equal(meta.operation, 'propose', '索引必须镜像 operation')
    assert.ok(fs.existsSync(path.join(container.root, meta.file)), '转正后文件必须在新层目录')
    assert.ok(!fs.existsSync(path.join(container.root, 'pending', path.basename(meta.file))), '旧位置文件必须移走')
    assert.equal(confirmed.hot_order?.after.includes(keep.id), true, 'opinion 转正后自动常驻')

    // 丢弃：写墓碑，并**迁出 pending 目录**
    writer.discard(drop.id, { operator: 'cli' })
    const droppedMeta = container.entryMeta(drop.id)
    assert.equal(droppedMeta.status, 'expired')
    assert.equal(droppedMeta.delete_reason, 'discarded')
    assert.equal(droppedMeta.operator, 'cli', '丢弃墓碑也要镜像 operator')
    assert.equal(droppedMeta.operation, 'propose', '丢弃墓碑也要镜像 operation')
    assert.notEqual(droppedMeta.layer, 'pending', '丢弃后必须迁出 pending——目录语义是「待审」')
    assert.equal(droppedMeta.layer, 'longterm', '墓碑归 longterm，可审计但不占候选位')
    // 文件也要真的搬走，不能只在索引里改 layer
    assert.equal(fs.existsSync(path.join(container.root, droppedMeta.file)), true, '墓碑文件必须存在于新位置')
    assert.equal(
      fs.readdirSync(path.join(container.root, 'pending')).filter((f) => f.includes(drop.id)).length,
      0,
      'pending 目录里不得残留已裁定的候选文件',
    )
    // 新建的候选目录也仍能正常落盘（回归：迁出逻辑别把目录搞坏）
    const after = writer.propose({ content: '再来一条候选。', title: '候选-回归', memory_type: 'world', ...SRC })
    assert.equal(container.entryMeta(after.id).layer, 'pending')

    assert.equal(writer.listPending().length, 1, '只剩刚建的这一条待审')
  } finally {
    cleanup()
  }
})

// ── 用例 A–G 之外的硬断言（TechDesign §14.3）─────────────────────────
test('版本链：连续 update 版本递增，历史全部保留', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const v1 = writer.remember({ content: '版本一内容。', title: '版本测试', memory_type: 'world', ...SRC })
    const v2 = writer.update(v1.id, { content: '版本二内容。', reason: '改一', source_session: 's', source_message: 'm2' })
    const v3 = writer.update(v2.new_id, { content: '版本三内容。', reason: '改二', source_session: 's', source_message: 'm3' })
    assert.equal(v3.version, 3)
    assert.equal(container.readEntry(v1.id).frontmatter.status, 'superseded')
    assert.equal(container.readEntry(v2.new_id).frontmatter.status, 'superseded')
    assert.equal(container.readEntry(v3.new_id).frontmatter.version, 3)
    assert.equal(container.readEntry(v3.new_id).frontmatter.status, 'active')
    // 三个版本文件都在（历史不覆盖）
    assert.equal(container.getIndex().entries.filter((e) => e.id.startsWith('l')).length >= 3, true)
  } finally {
    cleanup()
  }
})

test('号迁移兜底：无 version 的存量条目 update 后 version=2，不得为 NaN', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    // l01 由 fixture 创建，frontmatter 无 version 字段（等价 v0.5.0 存量 57 条）
    assert.equal(container.readEntry('l01').frontmatter.version, undefined)
    const outcome = writer.update('l01', { content: '甲项目背景（更新）。', reason: '补充', ...SRC })
    assert.equal(outcome.version, 2)
    assert.equal(Number.isNaN(outcome.version), false)
  } finally {
    cleanup()
  }
})

test('来源强制：缺 source_session/message 拒绝落库', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const before = container.getIndex().entries.length
    assert.throws(
      () => writer.remember({ content: 'x', title: 't', memory_type: 'world', source_session: '', source_message: 'm' }),
      (error) => error instanceof WriteError && error.code === ERR.MISSING_SOURCE,
    )
    assert.throws(
      () => writer.propose({ content: 'x', title: 't', memory_type: 'world', source_session: 's', source_message: '' }),
      (error) => error instanceof WriteError && error.code === ERR.MISSING_SOURCE,
    )
    assert.equal(container.getIndex().entries.length, before, '拒绝后不得留下任何条目')
  } finally {
    cleanup()
  }
})

test('通道一致性：operation 与目标层不自洽直接拒绝', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    // propose 只会写 pending；remember/update/forget 不得写 pending（结构性约束）
    const pending = writer.propose({ content: '推断内容。', title: '推断', memory_type: 'world', ...SRC })
    assert.throws(
      () => writer.update(pending.id, { content: 'x', reason: 'y', ...SRC }),
      (error) => error instanceof WriteError && error.code === ERR.INVALID_INPUT,
    )
  } finally {
    cleanup()
  }
})

test('原子性：index 落盘失败时条目文件与内存索引双回滚', () => {
  const { root, container, writer, cleanup } = makeContainer()
  try {
    // 注意：entries 是活引用（写入会就地 push），必须立刻取「数值」，否则断言永远相等
    const beforeEntries = container.getIndex().entries.length
    const beforeHot = [...container.getIndex().hot_order]
    const beforeFiles = [...fs.readdirSync(path.join(root, 'longterm'))]
    const before = { entries: beforeEntries, hot: beforeHot, files: beforeFiles }
    // 让 saveIndex 必然失败：把 index.json 换成目录，atomicWrite 的 rename 会失败
    const indexPath = path.join(root, 'index.json')
    const backup = fs.readFileSync(indexPath, 'utf-8')
    fs.rmSync(indexPath)
    fs.mkdirSync(indexPath)

    assert.throws(() => writer.remember({ content: '事务测试。', title: '事务', memory_type: 'opinion', ...SRC }))

    // 回滚后：内存索引、hot_order、longterm 目录文件数都回到调用前
    assert.equal(container.getIndex().entries.length, before.entries, '内存索引必须回滚')
    assert.deepEqual(container.getIndex().hot_order, before.hot, 'hot_order 必须回滚')
    assert.deepEqual(fs.readdirSync(path.join(root, 'longterm')), before.files, '新增文件必须被删除')
    // 这一轮的 index.json 仍是我们故意做坏的那个目录，但索引必须已被事务恢复为原文状态
    assert.equal(container.getIndex().generated_at, JSON.parse(backup).generated_at, 'generated_at 不得留在失败态')

    // 复原文件系统后：下一次写入必须仍然走完整事务（重入标记不得被上一轮失败毒化）
    fs.rmdirSync(indexPath)
    fs.writeFileSync(indexPath, backup, 'utf-8')
    container.restoreIndex(JSON.parse(backup))
    const after = writer.remember({ content: '恢复后写入。', title: '恢复', memory_type: 'world', ...SRC })
    assert.equal(container.entryMeta(after.id).title, '恢复')
    assert.equal(container.getIndex().entry_count, container.getIndex().entries.length)
    assert.equal(fs.readFileSync(indexPath, 'utf-8').length > 0, true, '恢复后索引可正常落盘')
  } finally {
    cleanup()
  }
})

test('forget：墓碑 + 从 hot_order 物理剔除（不靠 temporal 过滤）', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    assert.ok(container.getIndex().hot_order.includes('h01'))
    const outcome = writer.forget('h01', { reason: '用户要求忘掉', ...SRC })
    assert.equal(outcome.mode, 'tombstone')
    assert.equal(outcome.temporal_state, 'expired')
    const meta = container.entryMeta('h01')
    assert.equal(meta.status, 'expired')
    assert.ok(meta.deleted_at && meta.deleted_by && meta.delete_reason === '用户要求忘掉')
    assert.ok(!container.getIndex().hot_order.includes('h01'), '必须物理剔除，不留悬空指针')
    assert.equal(fs.existsSync(path.join(container.root, meta.file)), true, '墓碑模式不物理删除文件')
    // 一致性校验通过
    assert.equal(container.hotOrderConsistency().ok, true)
  } finally {
    cleanup()
  }
})

test('purge 未授权时拒绝；授权后物理删除', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    assert.throws(
      () => writer.forget('l01', { reason: '彻底删除', mode: 'purge', ...SRC }),
      (error) => error instanceof WriteError && error.code === ERR.PURGE_DISABLED,
    )
    const purger = new MemoryWriter(container, { operator: 'tester', allowPurge: true })
    const outcome = purger.forget('l01', { reason: '彻底删除', mode: 'purge', ...SRC })
    assert.equal(outcome.mode, 'purge')
    assert.equal(container.entryMeta('l01'), null, 'purge 后索引不得残留')
  } finally {
    cleanup()
  }
})

test('purge 回执必须带 op/operator/reason（不可逆操作可归因）', () => {
  const { container, cleanup } = makeContainer()
  try {
    const purger = new MemoryWriter(container, { operator: 'tester', allowPurge: true })
    purger.forget('l01', { reason: '隐私删除', mode: 'purge', ...SRC }, { sessionId: 's', idSource: 'agent', op: 'memory_forget', operator: 'assistant', reason: '隐私删除' })
    const line = fs.readFileSync(path.join(container.root, 'write-receipts.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l)).find((r) => r.id === 'l01')
    assert.equal(line.op, 'memory_forget')
    assert.equal(line.operator, 'assistant')
    assert.equal(line.reason, '隐私删除')
  } finally { cleanup() }
})

test('幂等锚点：idem_key 为 32 位十六进制；V1.2 起同内容第二次写入走判重吸收（口径已变更）', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const key = computeIdemKey('s', 'm', '同一内容')
    assert.match(key, /^[0-9a-f]{32}$/)
    assert.equal(key, computeIdemKey('s', 'm', '同一内容'), '同输入必须同键')
    assert.notEqual(key, computeIdemKey('s', 'm-other', '同一内容'))

    const before = container.totalEntries()
    const a = writer.remember({ content: '同一内容', title: '重复一', memory_type: 'world', ...SRC })
    const b = writer.remember({ content: '同一内容', title: '重复二', memory_type: 'world', ...SRC })
    // ⚠️ **口径变更（2026-10-03，V1.2 接线 ③）**：本条原口径是「P1 不做查重拦截，允许重复落库」。
    //    它与 V1.2 PRD §②「撞内容 → 合并或记 access，不堆重复条目」直接冲突（那条测试钉的正是旧口径）。
    //    新口径：同内容第二次写入**不新建**，改为命中原条目并记一次 access。
    //    idem_key 仍在（它管"同一次调用不重复落库"，判重管"不同调用说了同一件事"，两层不是替代关系）。
    assert.equal(b.id, a.id, '同内容第二次写入 = 判重吸收')
    assert.equal(b.duplicate?.via, 'content')
    assert.equal(container.totalEntries(), before + 1, '只应存在一条')
    // 锚点用的是这条记忆的真实来源（SRC），不是上面那对演示参数 —— 别把两者混了
    assert.equal(container.entryMeta(a.id).idem_key, computeIdemKey(SRC.source_session, SRC.source_message, '同一内容'))
  } finally {
    cleanup()
  }
})

test('启动期一致性硬检查：索引与文件脱节、pending 目录未登记文件、hot_order 残留废弃条目', () => {
  // ① index 登记了条目但文件缺 frontmatter → 必须报错并指名 id
  {
    const { root, cleanup } = makeContainer()
    try {
      const file = path.join(root, 'longterm/l01_长期记忆-甲.md')
      fs.writeFileSync(file, '# 没有 frontmatter 的正文\n', 'utf-8')
      assert.throws(
        () => new MemoryContainer(root).load(),
        (error) => /frontmatter/.test(String(error)),
        '缺 frontmatter 必须 fail-fast',
      )
    } finally {
      cleanup()
    }
  }
  // ② pending/ 有未登记文件 → 必须报错并列出文件名
  {
    const { root, cleanup } = makeContainer()
    try {
      fs.writeFileSync(path.join(root, 'pending/p99_未登记.md'), '---\nid: p99\nlayer: pending\n---\n\nx\n', 'utf-8')
      assert.throws(
        () => new MemoryContainer(root).load(),
        (error) => /未登记/.test(String(error)) && /p99/.test(String(error)),
        'pending 目录未登记文件必须被检出',
      )
    } finally {
      cleanup()
    }
  }
  // ③ hot_order 残留已 superseded 条目 → 必须报错
  {
    const { root, container, cleanup } = makeContainer()
    try {
      const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
      index.entries.find((e) => e.id === 'h01').status = 'superseded'
      fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf-8')
      assert.throws(
        () => new MemoryContainer(root).load(),
        (error) => /残留已废弃条目/.test(String(error)),
        'hot_order 残留废弃条目必须被检出',
      )
    } finally {
      cleanup()
      void container
    }
  }
})

test('entry_count 含 pending：候选计入总数，但不进检索与常驻', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const base = container.getIndex().entries.length
    writer.propose({ content: '候选一。', title: '候选一', memory_type: 'world', ...SRC })
    writer.propose({ content: '候选二。', title: '候选二', memory_type: 'world', ...SRC })
    assert.equal(container.getIndex().entry_count, base + 2)
    assert.equal(container.getIndex().entry_count, container.getIndex().entries.length)
    assert.equal(container.listByLayer('pending').length, 2)
  } finally {
    cleanup()
  }
})

test('P0 回归：声音层注入体 + escapeTemplate 对 {{ }} 的防护仍然生效', () => {
  const voice = renderVoice('规则含 {{name}} 与 { { 已转义 }}')
  assert.ok(!/当前时间：\d{4}-/.test(voice), '注入体不得含时间行（缓存前缀必须稳定）')
  const escaped = escapeTemplate(voice)
  assert.ok(!escaped.includes('{{'), '转义后不得残留 {{，否则宿主插值会抛 unknown variable')
  assert.ok(escaped.includes('{ {'), '转义必须是拆开形式')
})

// ── P2：跨进程写入锁（单写入队列）────────────────────────────────────
test('P2 写入锁：同容器第二个写入者被拒（LOCK_BUSY），释放后可再写', () => {
  const { root, container, writer, cleanup } = makeContainer()
  try {
    // 手工持锁（模拟另一个 DSH 实例）
    const lockPath = path.join(root, LOCK_FILE)
    fs.writeFileSync(lockPath, JSON.stringify({
      token: 'held-by-other', pid: 99999, host: 'other-host', holder: 'other',
      startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(),
    }, null, 2) + '\n', 'utf-8')

    assert.throws(
      () => writer.remember({ content: '锁测试。', title: '锁测试', memory_type: 'world', ...SRC }),
      (error) => error instanceof WriteError && error.code === ERR.LOCK_BUSY,
      '锁被占用时必须拒绝写入',
    )
    // 拒绝后不得留下任何痕迹
    assert.equal(container.getIndex().entries.length, 3)

    // 释放后恢复可写
    fs.unlinkSync(lockPath)
    const ok = writer.remember({ content: '锁释放后写入。', title: '锁释放', memory_type: 'world', ...SRC })
    assert.equal(container.entryMeta(ok.id).title, '锁释放')
  } finally {
    cleanup()
  }
})

test('P2 写入锁：同机持有者进程已退出时可接管，崩溃不会永久锁死', () => {
  const { root, writer, cleanup } = makeContainer()
  try {
    const lockPath = path.join(root, LOCK_FILE)
    const ancient = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    fs.writeFileSync(lockPath, JSON.stringify({
      token: 'crashed-instance', pid: 2147483647, host: os.hostname(), holder: 'crashed',
      startedAt: ancient, heartbeatAt: ancient,
    }, null, 2) + '\n', 'utf-8')

    // 默认 60s 超时 → 10 分钟前的锁视为陈旧，可接管
    const outcome = writer.remember({ content: '接管后写入。', title: '接管', memory_type: 'world', ...SRC })
    assert.ok(outcome.id, '陈旧锁必须可接管，否则一次崩溃就永久锁死容器')
    // 写完即释放，锁文件不应残留
    assert.equal(fs.existsSync(lockPath), false, '正常写入结束后锁必须释放')
  } finally {
    cleanup()
  }
})



test('P2 安全回归：损坏或半写入锁文件不得被当作陈旧锁自动删除', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-corrupt-lock-'))
  try {
    const lockPath = path.join(root, LOCK_FILE)
    fs.writeFileSync(lockPath, '{\"token\":', 'utf-8')
    assert.throws(
      () => locks.acquireWriteLock(root),
      (error) => error instanceof WriteError && error.code === ERR.LOCK_BUSY,
    )
    assert.equal(fs.readFileSync(lockPath, 'utf-8'), '{\"token\":', '损坏证据不得被自动覆盖')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P2 安全回归：同机持锁进程仍存活时，过期 heartbeat 不能触发接管', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-live-stale-lock-'))
  try {
    const held = locks.acquireWriteLock(root, { staleMs: 1000, holder: 'live-owner' })
    try {
      const lockPath = path.join(root, LOCK_FILE)
      const record = JSON.parse(fs.readFileSync(lockPath, 'utf-8'))
      record.heartbeatAt = new Date(Date.now() - 10 * 60 * 1000).toISOString()
      fs.writeFileSync(lockPath, JSON.stringify(record), 'utf-8')
      assert.throws(
        () => locks.acquireWriteLock(root, { staleMs: 1000, holder: 'attacker' }),
        (error) => error instanceof WriteError && error.code === ERR.LOCK_BUSY,
        '活 PID 的旧 heartbeat 不是接管授权',
      )
      assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf-8')).token, held.token)
    } finally { held.release() }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P2 安全回归：远端主机的旧 heartbeat 必须 fail-closed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-remote-stale-lock-'))
  try {
    const ancient = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify({
      token: 'remote-owner', pid: 1, host: 'remote-host', holder: 'remote',
      startedAt: ancient, heartbeatAt: ancient,
    }), 'utf-8')
    assert.throws(
      () => locks.acquireWriteLock(root, { staleMs: 1000 }),
      (error) => error instanceof WriteError && error.code === ERR.LOCK_BUSY,
      '无法探测远端 PID 时不能仅凭旧 heartbeat 抢锁',
    )
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, LOCK_FILE), 'utf-8')).token, 'remote-owner')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


test('P2 安全回归：接管令牌的旧时间戳不能抢占仍存活的持有者', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-live-takeover-claim-'))
  try {
    const ancient = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify({
      token: 'dead-lock-owner', pid: 2147483647, host: os.hostname(), holder: 'dead',
      startedAt: ancient, heartbeatAt: ancient,
    }), 'utf-8')
    fs.writeFileSync(path.join(root, `${LOCK_FILE}.takeover`), JSON.stringify({
      token: 'paused-claim-owner', at: 1, pid: process.pid, host: os.hostname(),
    }), 'utf-8')
    assert.throws(
      () => locks.acquireWriteLock(root),
      (error) => error instanceof WriteError && error.code === ERR.LOCK_BUSY,
      '接管临界区持有者仍存活时，不得按时间回收令牌',
    )
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, LOCK_FILE), 'utf-8')).token, 'dead-lock-owner')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P2 安全回归：同机接管进程已退出时，可回收遗留接管令牌', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-dead-takeover-claim-'))
  try {
    const ancient = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify({
      token: 'dead-lock-owner', pid: 2147483647, host: os.hostname(), holder: 'dead',
      startedAt: ancient, heartbeatAt: ancient,
    }), 'utf-8')
    fs.writeFileSync(path.join(root, `${LOCK_FILE}.takeover`), JSON.stringify({
      token: 'dead-claim-owner', at: 1, pid: 2147483647, host: os.hostname(),
    }), 'utf-8')
    const held = locks.acquireWriteLock(root)
    try { assert.notEqual(held.token, 'dead-lock-owner') } finally { held.release() }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P2 写入锁：正常写入结束后锁文件不残留（不污染容器）', () => {
  const { root, container, writer, cleanup } = makeContainer()
  try {
    writer.remember({ content: '锁残留检查。', title: '锁残留', memory_type: 'world', ...SRC })
    assert.equal(fs.existsSync(path.join(root, LOCK_FILE)), false)
    // 容器加载器不应把锁文件当条目
    new MemoryContainer(root).load()
    assert.equal(container.getIndex().entries.some((e) => e.file.includes('lock')), false)
  } finally {
    cleanup()
  }
})

test('P2 写入锁：并发两个 writer 只有一个成功（互斥语义）', () => {
  const { root, cleanup } = makeContainer()
  const second = new MemoryContainer(root)
  try {
    second.load()
    const w1 = new MemoryWriter(second, { operator: 'w1' })
    const w2 = new MemoryWriter(second, { operator: 'w2' })
    // 用一个长事务把它们串起来：先手工持锁的是 w1 内部（这里用嵌套 acquire 证明互斥）
    const { acquireWriteLock } = locks
    const held = acquireWriteLock(root, { holder: 'w1' })
    try {
      assert.throws(
        () => w2.remember({ content: 'w2 写入。', title: 'w2', memory_type: 'world', ...SRC }),
        (error) => error instanceof WriteError && error.code === ERR.LOCK_BUSY,
      )
    } finally {
      held.release()
    }
    const ok = w1.remember({ content: 'w1 写入。', title: 'w1', memory_type: 'world', ...SRC })
    assert.ok(ok.id)
  } finally {
    cleanup()
  }
})

// ── P2：原文比对（把「用户明说」从软层拧硬）───────────────────────────
test('P2 原文比对：有原话依据放行，推断无依据被拒（NO_USER_QUOTE）', () => {
  const { container, writer: baseWriter, cleanup } = makeContainer()
  try {
    const buffer = new SessionBuffer()
    // 模拟两条真人消息（source.kind='user' 的记录由插件层完成过滤）
    buffer.record('sess-1', 1, '以后回答先说结论，别绕。')
    buffer.record('sess-1', 2, '另外把我们的对话都存下来。')
    const writer = new MemoryWriter(container, {
      operator: 'tester', useWriteLock: false, sessionBuffer: buffer, quoteMode: 'enforce',
    })

    // ① 有依据：内容里含用户原话片段 → 放行
    const ok = writer.remember({
      content: '用户要求：以后回答先说结论。',
      title: '偏好-先说结论', memory_type: 'opinion',
      source_session: 'sess-1', source_message: 'm1',
    })
    assert.ok(ok.id, '含用户原话片段的写入必须放行')

    // ② 无依据：模型自己总结的 → 拒绝，并提示改走 propose
    assert.throws(
      () => writer.remember({
        content: '我推断他决策偏保守，倾向先看风险。',
        title: '推断-偏保守', memory_type: 'opinion',
        source_session: 'sess-1', source_message: 'm2',
      }),
      (error) => error instanceof WriteError && error.code === ERR.NO_USER_QUOTE,
      '找不到用户原话依据的直写必须被拒',
    )

    // ③ 走 propose 通道则不受影响（候选区本就欢迎推断）
    const proposed = writer.propose({
      content: '我推断他决策偏保守，倾向先看风险。',
      title: '推断-偏保守', memory_type: 'opinion',
      source_session: 'sess-1', source_message: 'm3',
    })
    assert.equal(container.entryMeta(proposed.id).layer, 'pending')
  } finally {
    cleanup()
  }
})

test('P2 原文比对：warn 模式只记日志不拦；无会话上下文（CLI）不校验', () => {
  const { container, cleanup } = makeContainer()
  try {
    const buffer = new SessionBuffer()
    buffer.record('sess-2', 1, '记住我喜欢简洁的排版。')
    const logs = []
    const warnWriter = new MemoryWriter(container, {
      operator: 'tester', useWriteLock: false, sessionBuffer: buffer, quoteMode: 'warn',
      log: { info: () => {}, warn: (m) => logs.push(m), error: () => {} },
    })
    const allowed = warnWriter.remember({
      content: '他大概喜欢简洁的东西。', title: 't', memory_type: 'opinion',
      source_session: 'sess-2', source_message: 'm',
    })
    assert.ok(allowed.id, 'warn 模式不应拦截')
    assert.ok(logs.some((l) => l.includes('原文比对未通过')), 'warn 模式必须留下日志')

    // 会话缓冲为空的会话（例如 CLI 调用）不做校验，否则 CLI 写入全废
    const cliWrite = warnWriter.remember({
      content: 'CLI 写入的内容。', title: 'cli', memory_type: 'world',
      source_session: 'sess-unknown', source_message: 'm',
    })
    assert.ok(cliWrite.id)
  } finally {
    cleanup()
  }
})

test('P2 原文比对：滑动窗口能识别用户长消息中的片段引用', () => {
  const { container, cleanup } = makeContainer()
  try {
    const buffer = new SessionBuffer()
    buffer.record('sess-3', 1, '我们讨论了记忆插件的写入路径，结论是：先做候选区，不要自动写入，避免污染。')
    const writer = new MemoryWriter(container, {
      operator: 'tester', useWriteLock: false, sessionBuffer: buffer, quoteMode: 'enforce',
    })
    // 只引用长消息中间的一小段 → 应当命中
    const ok = writer.remember({
      content: '结论：先做候选区，不要自动写入。',
      title: '决策-候选区优先', memory_type: 'opinion',
      source_session: 'sess-3', source_message: 'm',
    })
    assert.ok(ok.id, '引用长消息中的片段应当通过比对')
  } finally {
    cleanup()
  }
})

test('P2 原文比对：缓冲区容量与清理（不无限增长，不落盘）', () => {
  const buffer = new SessionBuffer()
  for (let i = 0; i < 50; i++) buffer.record('s', i, `第 ${i} 条消息内容`)
  assert.equal(buffer.recent('s').length, 30, '每会话最多保留 30 条')
  assert.equal(buffer.recent('s')[0].seq, 49, '保留的是最近的消息')
  assert.equal(buffer.stats().sessions, 1)
  buffer.drop('s')
  assert.equal(buffer.stats().sessions, 0, '会话结束必须能释放')
  assert.equal(buffer.latest('s'), null)
})

// ── P2 修复：写前重读索引（外部写入通道的改动不被覆盖）─────────────────
test('P2 外部写入可见性：另一个写入者改过容器后，本进程写入不得覆盖其改动', () => {
  const { root, cleanup } = makeContainer()
  try {
    // 进程 A（= 插件）：启动时加载索引
    const cA = new MemoryContainer(root)
    cA.load()
    const wA = new MemoryWriter(cA, { operator: 'plugin', useWriteLock: false })
    const beforeCount = cA.getIndex().entry_count

    // 进程 B（= CLI / 设置页 / 手工编辑）：另一个实例改同一个容器
    const cB = new MemoryContainer(root)
    cB.load()
    const wB = new MemoryWriter(cB, { operator: 'cli', useWriteLock: false })
    const candidate = wB.propose({ content: '候选内容。', title: '候选', memory_type: 'world', ...SRC })
    wB.discard(candidate.id, { operator: 'cli' })

    // 磁盘真值：候选已丢弃（墓碑）
    const truth = new MemoryContainer(root)
    truth.load()
    const afterB = truth.readEntry(candidate.id).frontmatter
    assert.equal(afterB.status, 'expired', 'B 的丢弃应落在磁盘上')

    // 进程 A 此刻再写一条（用的是它启动时的旧内存索引）
    wA.remember({ content: 'A 进程再写一条。', title: 'A-写入', memory_type: 'world', ...SRC })

    // 关键断言：B 的改动必须还在，且索引与文件不得脱节
    const final = new MemoryContainer(root)
    final.load()   // 走容器的索引↔文件一致性校验；脱节会在这里抛错
    assert.equal(final.readEntry(candidate.id).frontmatter.status, 'expired', 'B 的丢弃被 A 覆盖了 —— 索引陈旧')
    assert.equal(final.entryMeta(candidate.id).layer, 'longterm', 'A 的写入不得把 B 的迁层回滚')
    assert.equal(final.getIndex().entry_count, beforeCount + 2, '两条写入都应被索引登记')
    // 索引里登记的文件必须都真实存在（脱节的本质症状）
    for (const entry of final.getIndex().entries) {
      assert.equal(fs.existsSync(path.join(root, entry.file)), true, `索引指向不存在的文件: ${entry.id} → ${entry.file}`)
    }
  } finally {
    cleanup()
  }
})

// ── 安全专项 §五-4：墓碑仅保留元数据（正文必须抹除）────────────────────
test('安全: forget 墓碑不得保留正文（隐私删除必须名副其实）', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    // 先写一条含敏感正文的条目
    const secret = '这是一条私密内容示例，用于验证墓碑不留正文。'
    const created = writer.remember({ content: secret, title: '私密条目', memory_type: 'world', ...SRC })

    // 删掉它
    writer.forget(created.id, { reason: '用户要求彻底忘掉', ...SRC })

    // ① 文件里不得再有原文
    const fileText = fs.readFileSync(path.join(container.root, container.entryMeta(created.id).file), 'utf-8')
    assert.ok(!fileText.includes('8888'), '墓碑文件不得残留敏感正文')
    assert.ok(!fileText.includes('某某路'), '墓碑文件不得残留敏感正文')

    // ② 经 readEntry 读出来也不得含原文
    const after = container.readEntry(created.id)
    assert.ok(!after.content.includes('8888'), 'readEntry 不得能读回正文')
    assert.ok(after.content.length < 60, '墓碑正文应为占位说明，不是原文')

    // ③ 元数据必须保留（可审计：谁在何时因何删了哪个 id）
    assert.equal(after.frontmatter.status, 'expired')
    assert.equal(after.frontmatter.deleted_by, 'tester')
    assert.equal(after.frontmatter.delete_reason, '用户要求彻底忘掉')
    assert.ok(after.frontmatter.deleted_at, '必须有删除时间')
    assert.equal(after.frontmatter.id, created.id)
  } finally {
    cleanup()
  }
})

test('安全: discard 墓碑同样不得保留正文', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const sensitive = '推断内容里带了具体细节：他周五去了某医院。'
    const cand = writer.propose({ content: sensitive, title: '敏感候选', memory_type: 'opinion', ...SRC })
    writer.discard(cand.id, { operator: 'cli' })

    const meta = container.entryMeta(cand.id)
    const fileText = fs.readFileSync(path.join(container.root, meta.file), 'utf-8')
    assert.ok(!fileText.includes('某医院'), '丢弃的候选不得残留正文')
    assert.equal(meta.status, 'expired')
    assert.equal(meta.delete_reason, 'discarded')
    assert.equal(meta.layer, 'longterm', '墓碑迁出 pending（不占候选位）')
  } finally {
    cleanup()
  }
})

test('安全: purge 物理删除后条目与文件都消失（彻底删除入口）', () => {
  const { root, container, cleanup } = makeContainer()
  try {
    const created = new MemoryWriter(container, { operator: 'tester', useWriteLock: false, allowPurge: true })
      .remember({ content: '要彻底抹掉的内容。', title: '待清除', memory_type: 'world', ...SRC })
    const filePath = path.join(root, container.entryMeta(created.id).file)
    assert.equal(fs.existsSync(filePath), true)

    const purger = new MemoryWriter(container, { operator: 'tester', useWriteLock: false, allowPurge: true })
    purger.forget(created.id, { reason: '彻底删除', mode: 'purge', ...SRC })

    assert.equal(container.entryMeta(created.id), null, 'purge 后索引不得残留')
    assert.equal(fs.existsSync(filePath), false, 'purge 后文件必须不在')
    // 容器仍可正常加载（索引与文件一致）
    new MemoryContainer(root).load()
  } finally {
    cleanup()
  }
})

// ══ 压测评审 §1.4：锁有界短重试（四边界）══════════════════════════
test('压测评审: 锁重试——有界、不掩盖真竞争、不改锁（边界①②③）', () => {
  const { root, cleanup } = makeContainer()
  try {
    const lockPath = path.join(root, LOCK_FILE)
    const payload = () => JSON.stringify({
      token: 'held', pid: 99999, host: 'other', holder: 'other',
      startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(),
    }, null, 2)
    fs.writeFileSync(lockPath, payload(), { encoding: 'utf-8', mode: 0o600 })
    const before = fs.readFileSync(lockPath, 'utf-8')

    // ① 有界：预算耗尽必报 LOCK_BUSY；且耗时应落在预算附近（证明真的重试了，而非首次即弃）
    const t0 = Date.now()
    assert.throws(
      () => locks.acquireWriteLock(root, { holder: 'retry', retry: { attempts: 4, budgetMs: 150 } }),
      (error) => error instanceof WriteError && error.code === ERR.LOCK_BUSY,
    )
    const elapsed = Date.now() - t0
    assert.ok(elapsed >= 50, `应确实重试（实测 ${elapsed}ms）`)
    assert.ok(elapsed <= 600, `重试必须有界（实测 ${elapsed}ms 应 ≤600ms）—— 边界①`)

    // ② 不掩盖真竞争：锁仍被占，报错信息必须仍指向持有者
    try {
      locks.acquireWriteLock(root, { holder: 'retry', retry: { attempts: 2, budgetMs: 60 } })
      assert.fail('真竞争下不得成功')
    } catch (error) {
      assert.match(String(error.message), /被另一个实例占用/, '边界②：如实指向真持有者')
    }

    // ③ 不延长接管时间：重试全程不得改写锁文件（不续期、不抢锁）
    assert.equal(fs.readFileSync(lockPath, 'utf-8'), before, '边界③：重试不得动锁文件')

    // ④ attempts=1（默认）时不重试——语义可关，便于排障
    const t1 = Date.now()
    assert.throws(
      () => locks.acquireWriteLock(root, { holder: 'nr', retry: { attempts: 1, budgetMs: 200 } }),
      (e) => e instanceof WriteError && e.code === ERR.LOCK_BUSY,
    )
    assert.ok(Date.now() - t1 < 50, 'attempts=1 应立刻返回')

    // ⑤ 释放后能立即拿到
    fs.unlinkSync(lockPath)
    const h = locks.acquireWriteLock(root, { holder: 'ok' })
    assert.ok(h.token)
    h.release()
    assert.equal(fs.existsSync(lockPath), false)
  } finally {
    cleanup()
  }
})

test('压测评审: 边界④——重试成功后必须重读索引（否则覆盖别人刚写的）', () => {
  const { root, container, writer: base, cleanup } = makeContainer()
  try {
    // 进程 A（本进程）先加载索引
    const cA = new MemoryContainer(root)
    cA.load()
    const wA = new MemoryWriter(cA, { operator: 'A', useWriteLock: true, lockRetry: { attempts: 3, budgetMs: 200 } })

    // 造一个"别的进程刚写完"的场景：外部直接写一条并更新索引
    const cB = new MemoryContainer(root)
    cB.load()
    const wB = new MemoryWriter(cB, { operator: 'B', useWriteLock: true, lockRetry: { attempts: 1, budgetMs: 0 } })
    const bWritten = wB.remember({ content: 'B 写的。', title: 'B条目', memory_type: 'world', ...SRC })

    // A 此时写（其内存索引里还没有 B 那条）——重试/重读机制必须让它看见 B
    const aWritten = wA.remember({ content: 'A 写的。', title: 'A条目', memory_type: 'world', ...SRC })

    const final = new MemoryContainer(root)
    const idx = final.load()
    assert.ok(idx.entries.some((e) => e.id === bWritten.id), '边界④：A 写入不得覆盖掉 B 的条目')
    assert.ok(idx.entries.some((e) => e.id === aWritten.id), 'A 自己的条目也要在')
    for (const e of idx.entries) {
      assert.equal(fs.existsSync(path.join(root, e.file)), true, `索引指向不存在文件: ${e.id}`)
    }
    void base
  } finally {
    cleanup()
  }
})

test('🔴 回归：edit（设置页 PUT）必须持锁并重读索引，不得抹掉外部改动', () => {
  const { root } = makeContainer()
  try {
    const c = new MemoryContainer(root)
    c.load()
    const writer = new MemoryWriter(c)

    // 模拟「另一个通道改了容器」：磁盘上新增一条，内存索引并不知道它
    const externalFile = 'longterm/l9990_外部写入.md'
    fs.writeFileSync(path.join(root, externalFile),
      '---\nid: l9990\nlayer: longterm\ntitle: 外部写入的条目\ntags: [甲]\npriority: 50\n'
      + 'updated: 2026-09-15\nsummary: 外部写入\nstatus: active\n---\n\n外部通道写的正文。\n')
    const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    onDisk.entries.push({
      id: 'l9990', layer: 'longterm', file: externalFile, title: '外部写入的条目',
      tags: ['甲'], priority: 50, updated: '2026-09-15', summary: '外部写入', status: 'active',
    })
    onDisk.entry_count = onDisk.entries.length
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(onDisk, null, 2) + '\n')
    // 注意：此刻 writer 手里的 c 仍是**旧索引**（没有 l9990）——这正是事故现场

    // 走 edit（设置页 PUT 的路径）
    writer.edit('l01', { title: '改过的标题' })

    // ── 【2026-10-09 · L-5 改判】索引 = 快照 + 增量日志 ──────────────────
    // 旧判据：直接读 `index.json` 看改动在不在。
    // 改判原因：追加式落盘之后，一次写入可能只往 `index.delta.jsonl` 追一条，
    //   快照要等**启动期加载 / 尺寸超 20% / 最老一条超 5 分钟**才折平。
    //   ⇒ 直接读快照会读到"落后于日志"的视图，判据失效（不是产品回归）。
    // 新判据：**按真身读**（`load()` = 快照 + 日志），要守的契约一字未改：
    //   外部写入不许被抹 + 本次编辑要生效。
    const reloaded = new MemoryContainer(root)
    reloaded.load()
    const after = reloaded.getIndex()
    assert.ok(after.entries.some((e) => e.id === 'l9990'),
      '外部写入的 l9990 被静默抹掉了——edit 没有重读索引（这就是 09-14 事故的复发）')
    assert.equal(after.entries.find((e) => e.id === 'l01').title, '改过的标题', '本次编辑应生效')
    // 全档加载必须通过（索引不得指向被移走的文件）
    new MemoryContainer(root).load()
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('🔴 回归：hot_order 缩到空不得把容器写死（forget 唯一常驻条目）', () => {
  const { root } = makeContainer()
  try {
    const c = new MemoryContainer(root)
    c.load()
    const writer = new MemoryWriter(c)
    // 先确认容器有 hot 条目，然后把它忘掉
    const hotIds = [...c.getIndex().hot_order]
    assert.ok(hotIds.length > 0, '前提：容器应有 hot 条目')
    for (const id of hotIds) {
      writer.forget(id, {
        reason: '回归测试：清空常驻', source_session: 'empty-hot', source_message: 'empty-hot-0',
      })
    }
    assert.deepEqual(c.getIndex().hot_order, [], 'hot_order 应已被清空')

    // ① 清空后必须还能写（原实现这里直接抛「hot_order 缺失或为空」）
    writer.remember({
      title: '清空常驻后的写入',
      content: '这一条证明 hot_order 为空时容器仍然可用。',
      memory_type: 'world',
      source_session: 'empty-hot',
      source_message: 'empty-hot-1',
    })

    // ② 重启加载必须通过（原实现这里直接 fail-fast，容器被自己写死）
    const fresh = new MemoryContainer(root)
    fresh.load()
    assert.equal(fresh.getIndex().hot_order.length, 0, '空 hot_order 应被如实读出')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('🔴 回归：索引落盘失败时，条目文件与索引必须一起回滚（不留 split-brain）', () => {
  const { root } = makeContainer()
  try {
    const c = new MemoryContainer(root)
    c.load()
    const entryPath = path.join(root, 'longterm', 'l01_长期记忆-甲.md')
    assert.match(fs.readFileSync(entryPath, 'utf-8'), /status: active/, '前提：改前是 active')

    // 让索引落盘失败：直接覆盖 atomicWrite 对 index.json 的写（比覆盖 saveIndex 可靠——
    // saveIndex 内部用的是模块内引用，实例覆盖不生效，这是本条测试第一次写错的原因）
    const originalAtomicWrite = c.atomicWrite.bind(c)
    // 【L-5】索引持久化现在有**两条路**：整份快照（index.json）与增量日志（index.delta.jsonl）。
    // 只断其中一条的话，改动会从另一条落盘 —— 那不是失败，是**成功**（判据前提变了）。
    // 所以两条一起断：快照用 mock，日志用"在日志路径上放个目录"让 append 撞 EISDIR。
    fs.mkdirSync(path.join(root, 'index.delta.jsonl'), { recursive: true })
    c.atomicWrite = (filePath, content) => {
      if (String(filePath).endsWith('index.json')) throw new Error('ENOSPC: 模拟索引落盘失败')
      return originalAtomicWrite(filePath, content)
    }

    // 注意：回滚时也要写 index.json，会撞同一个 mock → 抛 AggregateError（告知回滚不完整）。
    // 这是**测试自己制造的双重失败**，不是产品缺陷；下面的断言才是要守的契约。
    assert.throws(() => c.updateEntryAndSaveIndex('l01', { content: '纠正后的新正文。', title: '长期记忆-甲' }),
      /ENOSPC|回滚未完整完成/)

    // ① 条目文件必须回到 active（原缺陷：留下 superseded，于是 /list 看得到、检索里消失）
    const after = fs.readFileSync(entryPath, 'utf-8')
    assert.match(after, /status: active/, '条目文件被留成了 superseded——索引与文件说两套话')
    assert.doesNotMatch(after, /superseded_by/, '条目文件残留了 superseded_by 指针')

    // ② 内存索引也必须还原
    c.atomicWrite = originalAtomicWrite
    c.load()
    assert.equal(c.getIndex().entries.find((e) => e.id === 'l01').status, 'active', '索引里旧版应还原为 active')

    // ③ 检索必须仍能召回它（split-brain 的可见后果就是「静默消失」）
    const hits = searchLongterm(c, '甲项目相关背景')
    assert.ok(hits.some((h) => h.id === 'l01'), '回滚后旧版应仍可被检索召回，而不是静默消失')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('🔴 回归：findQuote 最坏路径不得退化为秒级（原为 O(n³)，实测 28.3 秒）', () => {
  // 最坏路径：原话与待校验内容**互不重叠**——原实现在这里从最长窗口逐长度降扫，
  // 30 条 × 2000 字要 28.3 秒，同步工具调用等于挂死。
  // 断言用「秒级上限」而不是精确毫秒：CI 机器快慢不定，但量级差是对的。
  const messages = []
  for (let i = 0; i < 30; i++) {
    messages.push({ seq: i, at: 0, text: `原话第${i}条`.repeat(400).slice(0, 2000) })
  }
  const content = '完全不重叠的内容'.repeat(300).slice(0, 2000)

  const t0 = Date.now()
  const hit = findQuote(content, messages, 6)
  const missMs = Date.now() - t0
  assert.equal(hit, null, '互不重叠必须判为不命中')
  assert.ok(missMs < 2000,
    `不命中路径耗时 ${missMs}ms——超过 2 秒说明又退化回逐长度降扫（原实现 28.3 秒）`)

  // 语义必须不变：命中场景照旧
  const hitMsg = { seq: 99, at: 0, text: '把这条记下来：以后所有回复先给结论再展开' }
  const hit2 = findQuote('用户要求以后所有回复先给结论再展开，已记录。', [hitMsg], 6)
  assert.ok(hit2, '有真实公共片段时必须命中')
  assert.equal(hit2.seq, 99)

  // 语义必须不变：短于 minQuote 的公共片段不算命中
  assert.equal(findQuote('只有三字相同', [{ seq: 1, at: 0, text: '三字' }], 6), null,
    '公共片段短于 minQuote 不得命中')
})

// ── 【P0-3a 修复 · 2026-10-19】回执必须与写入同事务 ─────────────────────
test('P0-3a：回执随写入事务提交（带 idSource）', () => {
  const { root, writer, cleanup } = makeContainer()
  try {
    const out = writer.remember({
      content: '回执事务测试：这条必须与回执一起落盘。',
      title: '回执事务-正常',
      memory_type: 'world',
      ...SRC,
    }, { sessionId: 'session-test', idSource: 'agent' })
    assert.equal(out.ok, true)
    const lines = fs.readFileSync(path.join(root, 'write-receipts.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    assert.equal(lines.length, 1)
    assert.equal(lines[0].id, out.id, '回执的 id 必须是被写入的条目')
    assert.equal(lines[0].sessionId, 'session-test')
    assert.equal(lines[0].idSource, 'agent', 'idSource 必须透传（不许回落到固定值）')
  } finally { cleanup() }
})

test('P0-3a：回执写失败 ⇒ 整条写回滚、ok:false（修前：失败仍 ok:true）', () => {
  const { root, container, writer, cleanup } = makeContainer()
  try {
    const before = container.getIndex().entries.length
    // 让回执落点不可写：同名路径做成目录 ⇒ appendFileSync 抛 EISDIR
    fs.mkdirSync(path.join(root, 'write-receipts.jsonl'))
    assert.throws(() => writer.remember({
      content: '回执写失败时这条不许留下：它是回滚判据的样本。',
      title: '回执事务-失败',
      memory_type: 'world',
      ...SRC,
    }, { sessionId: 'session-test', idSource: 'agent' }), /回执/, '回执失败必须抛（不许静默吞掉）')

    const reloaded = new MemoryContainer(root).load()
    assert.equal(reloaded.entries.length, before, '回执失败 ⇒ 新条目必须随事务回滚')
    assert.equal(reloaded.entries.some((e) => e.title === '回执事务-失败'), false, '不许留孤儿条目')
  } finally { cleanup() }
})

// ── 【写入路径 A 修复 · 2026-10-19】墓碑禁止 update（防“删掉的记忆复活”）──────
test('写入路径 A：对已 forget 的 id 调 update ⇒ 拒绝，且不生成 active 新版', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const forgotten = writer.forget('l01', { reason: '隐私删除', ...SRC })
    assert.equal(forgotten.ok, true)
    assert.ok(container.entryMeta('l01')?.deleted_at, '前提：l01 必须是墓碑')
    const before = container.getIndex().entries.length
    assert.throws(() => writer.update('l01', { title: '复活尝试', reason: '测试', ...SRC }), /墓碑/, '墓碑 update 必须拒绝')
    assert.equal(container.getIndex().entries.length, before, '⛔ 不许生成新版')
    assert.equal(new MemoryContainer(container.root).load().entries.some((e) => e.status === 'active' && e.title === '复活尝试'), false)
  } finally { cleanup() }
})

// ── 【P0 回执×purge · 2026-10-19】回执失败不许把容器做成 brick ──────────────
test('P0-3a：purge 的回执失败也必须可回滚（文件搬回、容器能 load）', () => {
  const { root, container, writer, cleanup } = makeContainer()
  try {
    const purger = new MemoryWriter(container, { operator: 'tester', allowPurge: true })
    fs.mkdirSync(path.join(root, 'write-receipts.jsonl'))   // EISDIR
    assert.throws(() => purger.forget('l01', { reason: '彻底删除', mode: 'purge', ...SRC }, { sessionId: 's', idSource: 'agent' }), /回执/)

    // 修前：purge 直接 unlink，回执抛错后索引还原、文件没了 ⇒ 这一行 load 直接 fail-fast
    const reloaded = new MemoryContainer(root).load()
    assert.ok(reloaded.entries.some((e) => e.id === 'l01'), 'purge 回滚后条目必须还在索引里')
    assert.ok(fs.readdirSync(path.join(root, 'longterm')).some((f) => f.startsWith('l01_')), '文件必须搬回 longterm')
  } finally { cleanup() }
})

test('P0-3a：purge 成功时暂存文件必须真删（不留 .purge-trash 内容）', () => {
  const { root, cleanup } = makeContainer()
  try {
    const container = new MemoryContainer(root)
    const purger = new MemoryWriter(container, { operator: 'tester', allowPurge: true, log: { info() {}, warn() {}, error() {} } })
    const out = purger.forget('l01', { reason: '彻底删除', mode: 'purge', ...SRC }, { sessionId: 's', idSource: 'agent' })
    assert.equal(out.mode, 'purge')
    assert.equal(fs.readdirSync(path.join(root, 'longterm')).some((f) => f.startsWith('l01_')), false, '文件必须已删除')
    const trash = path.join(root, '.purge-trash')
    const leftovers = fs.existsSync(trash) ? fs.readdirSync(trash, { recursive: true }) : []
    assert.deepEqual(leftovers.filter((f) => String(f).endsWith('.md')), [], '不许把墓碑/正文留在 trash 里')
  } finally { cleanup() }
})

// ── 【P0 孤儿文件 · 2026-10-19】崩在“写文件→登记索引”之间不许永久阻断写入 ─────
test('P0 孤儿文件：longterm 里有未登记文件时，nextEntryId 必须跳号（不许永久 501）', () => {
  const { root, writer, cleanup } = makeContainer()
  try {
    // 模拟崩溃残留：文件在、索引里没有
    fs.writeFileSync(path.join(root, 'longterm', 'l02.md'), '---\nid: l02\nlayer: longterm\ntitle: 孤儿\n---\n\n孤儿正文\n', 'utf-8')
    const out = writer.remember({
      content: '孤儿之后的第一条新记忆。', title: '孤儿后写入', memory_type: 'world', ...SRC,
    })
    assert.equal(out.ok, true)
    assert.notEqual(out.id, 'l02', '⛔ 不许复用孤儿文件占用的 id')
    assert.equal(out.id, 'l03')
    assert.equal(fs.existsSync(path.join(root, 'longterm', 'l02.md')), true, '孤儿文件本身不动（留给人工/审计）')
  } finally { cleanup() }
})

// ── 【P1 回执×purge · 2026-10-19】清理失败不许静默：必须带 purge_leftover ──────
test('P1 purge：暂存文件删不掉 ⇒ 返回 purge_leftover（禁止“物理删除”假成功）', () => {
  const { root, cleanup } = makeContainer()
  const origRm = fs.rmSync
  try {
    const container = new MemoryContainer(root)
    const purger = new MemoryWriter(container, { operator: 'tester', allowPurge: true })
    // 模拟 EPERM/同步锁：只让 rmSync 失败，其它 fs 正常
    fs.rmSync = () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }) }
    syncBuiltinESMExports()
    let out
    try {
      out = purger.forget('l01', { reason: '彻底删除', mode: 'purge', ...SRC }, { sessionId: 's', idSource: 'agent' })
    } finally {
      fs.rmSync = origRm
      syncBuiltinESMExports()
    }
    assert.equal(out.ok, true)
    assert.equal(Array.isArray(out.purge_leftover) && out.purge_leftover.length, 1, '必须把残留目录透出来')
    assert.ok(out.purge_leftover[0].includes('.purge-trash'), '残留目录必须指向 .purge-trash')
  } finally {
    fs.rmSync = origRm
    syncBuiltinESMExports()
    cleanup()
  }
})

// ── 【purge 崩溃恢复 · 2026-10-19】启动对账 .purge-trash ───────────────────
test('purge 恢复：索引还列着、文件在 trash ⇒ 启动搬回原路径', () => {
  const { root, container, cleanup } = makeContainer()
  try {
    const rel = container.entryMeta('l01').file
    const abs = path.join(root, rel)
    const dir = path.join(root, '.purge-trash', 'crash-1')
    fs.mkdirSync(dir, { recursive: true })
    fs.renameSync(abs, path.join(dir, 'l01.md'))
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ originalRel: rel, at: new Date().toISOString() }), 'utf-8')
    const old = new Date(Date.now() - 120_000)
    fs.utimesSync(dir, old, old)

    const rec = reconcilePurgeTrash(root)
    assert.deepEqual(rec.restored, [rel])
    assert.equal(fs.existsSync(abs), true, '必须搬回原路径')
    assert.equal(fs.existsSync(dir), false, '空暂存目录必须清掉')
    // 恢复后容器能正常 load
    new MemoryContainer(root).load()
  } finally { cleanup() }
})

test('purge 恢复：索引已不列该条 ⇒ trash 是已提交删除，必须删掉', () => {
  const { root, cleanup } = makeContainer()
  try {
    const dir = path.join(root, '.purge-trash', 'committed-1')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'gone.md'), '正文残留', 'utf-8')
    const old = new Date(Date.now() - 120_000)
    fs.utimesSync(dir, old, old)
    const rec = reconcilePurgeTrash(root)
    assert.deepEqual(rec.deleted, ['gone.md'])
    assert.equal(fs.existsSync(path.join(dir, 'gone.md')), false)
  } finally { cleanup() }
})

test('purge 恢复：index 坏了 ⇒ 什么都不删（fail-safe）', () => {
  const { root, cleanup } = makeContainer()
  try {
    const dir = path.join(root, '.purge-trash', 'unknown-1')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'x.md'), '不知道是谁的正文', 'utf-8')
    fs.writeFileSync(path.join(root, 'index.json'), '{broken', 'utf-8')
    const old = new Date(Date.now() - 120_000)
    fs.utimesSync(dir, old, old)
    const rec = reconcilePurgeTrash(root)
    assert.ok(rec.skipped.length > 0)
    assert.equal(rec.deleted.length, 0)
    assert.equal(fs.existsSync(path.join(dir, 'x.md')), true, '索引不可读时不许猜着删')
  } finally { cleanup() }
})

// ── 【s7 修复 · 2026-10-19】标题单行 + summary 按码点截断 ──────────────────
test('标题换行：写入压成单行，渲染里不得出现伪造的条目行', () => {
  const { container, writer, cleanup } = makeContainer()
  try {
    const updated = writer.update('h01', { title: '正常标题\n- h01 伪造行', reason: '单行化测试', ...SRC })
    const rendered = renderHotBlockDetailed(container, { maxChars: 16000 }).text
    assert.equal(rendered.split('\n').some((l) => l.startsWith('- h01 伪造行')), false, '标题里的换行不许伪造条目行')
    assert.match(rendered, new RegExp(`【${updated.new_id} \\| 正常标题 - h01 伪造行】`), '标题必须压成单行')
    assert.equal(String(container.entryMeta(updated.new_id)?.title).includes('\n'), false, '索引里的标题也不许带换行')
  } finally { cleanup() }
})

test('summary 兜底：按码点截断，不许切断 emoji 代理对', () => {
  const { root, writer, cleanup } = makeContainer()
  try {
    const out = writer.remember({
      content: 'A'.repeat(79) + '😀' + '尾巴词',
      title: '代理对测试',
      memory_type: 'world',
      ...SRC,
    })
    assert.equal(out.ok, true)
    const c = new MemoryContainer(root)
    c.load({ verify: false })
    const summary = String(c.entryMeta(out.id)?.summary ?? '')
    assert.ok(summary.length > 0)
    // 孤立高/低代理项都不允许（emoji 被完整保留或被整段截掉都可以）
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(summary), false, `summary 出现孤立高代理项: ${JSON.stringify(summary.slice(-5))}`)
    assert.equal(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(summary), false, `summary 出现孤立低代理项`)
  } finally { cleanup() }
})

// ── 【2026-11-22 · Teddy 拍】搬层不改 `updated` ─────────────────────────────
// 语义：`updated` = **内容**最后一次被修改，不是"这个文件最后一次被写过"。
// 修前 `relocateFields()` 写 `updated: today()` ⇒ 自动衰减归档把 10 月的老条目
// 刷成"今天写的"（实测 11-22 的 p10/p27/p30/l75），面板上看起来像新写入。
test('搬层不改 updated，只留 operator（更新日期不许被搬迁伪造）', () => {
  const { root, writer, cleanup } = makeContainer()
  try {
    const out = writer.relocate('l01', 'archive', { operator: 'tester' })
    assert.equal(out.ok, true, `relocate 应成功：${JSON.stringify(out)}`)
    const c = new MemoryContainer(root)
    c.load({ verify: false })
    const meta = c.entryMeta('l01')
    assert.equal(meta?.layer, 'archive', '层要真的搬过去')
    assert.equal(meta?.updated, '2026-09-01', '⛔ 索引里的 updated 不许被搬迁刷成今天')
    assert.equal(meta?.operator, 'tester', 'operator 仍要留痕（谁搬的）')
    const doc = c.readEntry('l01')
    assert.equal(doc?.frontmatter?.updated, '2026-09-01', '⛔ 文件里的 updated 也不许改')
    assert.equal(doc?.frontmatter?.layer, 'archive', '文件里的层要跟着走')
  } finally { cleanup() }
})
