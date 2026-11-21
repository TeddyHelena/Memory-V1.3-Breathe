import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SubjectStore, provisionalName } from '../lib/subjects.js'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

const EMPTY_INDEX = (root) => JSON.stringify({
  schema: 'harness-memory-container/v1', generated_at: '', source_root: root, entry_count: 0,
  entries: [], hot_order: [], archive_index: {}, longterm_tags: {},
}, null, 2) + '\n'

function tmp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'subj-'))
  fs.writeFileSync(path.join(root, 'index.json'), EMPTY_INDEX(root), 'utf-8')
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.mkdirSync(path.join(root, 'pending'), { recursive: true })
  return root
}

test('P2 切口：首条真人消息建会话 subject，幂等', () => {
  const root = tmp()
  try {
    const store = new SubjectStore(root)
    const id1 = store.openConversation('sess-a', '我们来聊 MemoryV1.3-Breathe 的施工')
    const id2 = store.openConversation('sess-a', '第二句话不该再建')
    assert.equal(id1, id2, '同一会话只建一次')
    assert.ok(id1?.startsWith('conv-'))
    assert.equal(store.mainSubjectOf('sess-a'), id1)
    const rec = store.get(id1)
    assert.equal(rec.kind, 'conversation')
    assert.ok(rec.name.startsWith('我们来聊 MemoryV1.3'), '名字取切口首句')
    assert.ok(rec.name.length <= 24, '名字不超过 24 字')
    assert.ok(fs.existsSync(path.join(root, 'subjects', `${id1}.md`)), '会话 subject 文件必须落盘')
    assert.equal(store.selfCheck().ok, true, 'index 自校验必须过')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('B6 坏表：隔离并重建，不静默 seed、不抛', () => {
  const root = tmp()
  try {
    const store = new SubjectStore(root)
    const id = store.openConversation('sess-b', '切口') // 建一个 conv subject
    const idxPath = path.join(root, 'subjects', 'index.json')
    const data = JSON.parse(fs.readFileSync(idxPath, 'utf-8'))
    data.count = 999
    fs.writeFileSync(idxPath, JSON.stringify(data), 'utf-8')
    const store2 = new SubjectStore(root) // 不抛
    assert.ok(store2.get(id), '必须从 md 重建回会话 subject')
    assert.ok(fs.readdirSync(path.join(root, 'subjects')).some((f) => f.includes('.corrupt-')), '坏表必须被隔离')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('B6 坏 JSON：同样隔离重建，不 seed 覆盖', () => {
  const root = tmp()
  try {
    const store = new SubjectStore(root)
    const id = store.openConversation('sess-c', '坏 JSON 切口')
    const idxPath = path.join(root, 'subjects', 'index.json')
    fs.writeFileSync(idxPath, '{"version":1,"subjects":[', 'utf-8')
    const store2 = new SubjectStore(root)
    assert.ok(store2.get(id), '截断 JSON 也必须从 md 重建')
    assert.ok(fs.readdirSync(path.join(root, 'subjects')).some((f) => f.includes('.corrupt-')))
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P2 about[]：只记录、落进 frontmatter', () => {
  const root = tmp()
  try {
    const c = new MemoryContainer(root, { verify: false })
    const w = new MemoryWriter(c, { operator: 'assistant' })
    const out = w.remember({
      content: '这是一条带 about 的记忆，用于验证次事只记录。',
      title: 'about 探针',
      memory_type: 'experience',
      tags: [],
      source_session: 'sess-c',
      source_message: '7',
      about: ['subj-x', 'subj-y'],
    })
    assert.equal(out.ok, true)
    const entry = c.readEntry(out.id)
    assert.deepEqual(entry.frontmatter.about, ['subj-x', 'subj-y'])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P2 provisionalName：空白与超长', () => {
  assert.equal(provisionalName('   '), '未命名会话')
  assert.ok(provisionalName('x'.repeat(100)).length <= 24)
})

test('P3 mention 扫描：名字/别名 + 疑问式 + 主事标记', async () => {
  const { SubjectStore, isQuestionForm } = await import('../lib/subjects.js')
  const root = tmp()
  try {
    const store = new SubjectStore(root)
    const a = store.openConversation('sess-a', 'Breathe')
    const b = store.openConversation('sess-b', 'Memory')
    const hits = store.scan('我们再聊聊 Breathe 的公示制，Memory 那边呢？', a)
    assert.equal(hits.length, 2, '两个 subject 都要认出来')
    const ha = hits.find((h) => h.id === a)
    const hb = hits.find((h) => h.id === b)
    assert.ok(ha?.primary, 'a 是主事')
    assert.equal(hb?.primary, false, 'b 不是主事')
    assert.equal(isQuestionForm('我们再聊聊 Breathe 的公示制，Memory 那边呢？'), true)
    assert.equal(isQuestionForm('继续施工。'), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('B4 host 判据：裸 uuid 与 session- 前缀都算 host', async () => {
  const { classifySessionKind } = await import('../lib/container.js')
  assert.equal(classifySessionKind('3f2504e0-4f89-41d3-9a0c-0305e82c3301'), 'host')
  assert.equal(classifySessionKind('session-3f2504e0-4f89-41d3-9a0c-0305e82c3301'), 'host')
  assert.equal(classifySessionKind('session-b79a2f31c291'), 'host')
  assert.equal(classifySessionKind('current'), 'placeholder')
  assert.equal(classifySessionKind('2026-10-14-night'), 'legacy_literal')
  assert.equal(classifySessionKind(''), 'absent')
})

test('B7 活跃日解析：坏行跳过、全坏抛错', async () => {
  const root = tmp()
  try {
    const { MemoryContainer } = await import('../lib/container.js')
    const { SubjectStore } = await import('../lib/subjects.js')
    const { InjectionLedger } = await import('../lib/injection-ledger.js')
    const { computeTierOverrides } = await import('../lib/chain-render.js')
    const adf = path.join(root, 'active-days.jsonl')
    fs.writeFileSync(adf, '{"day":"2026-10-01","sessionId":"s1"}\n{broken json\n', 'utf-8')
    const c = new MemoryContainer(root, { verify: false })
    const ss = new SubjectStore(root)
    const ledger = new InjectionLedger(path.join(root, 'injection-ledger.jsonl'))
    const ok = computeTierOverrides(c, ss, ledger, 7, 0.1)
    assert.equal(ok.activeDays, 1, '一条好行 + 一条坏行 ⇒ 用好的')
    fs.writeFileSync(adf, '{broken\n', 'utf-8')
    assert.throws(() => computeTierOverrides(c, ss, ledger, 7, 0.1), /全坏/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('B2 自匹配：excludeId 时当前会话不认自己', () => {
  const root = tmp()
  try {
    const store = new SubjectStore(root)
    const id = store.openConversation('sess-self', 'Breathe 公示制')
    assert.equal(store.scan('Breathe 公示制', id).length, 1, '不排除时会自匹配')
    assert.equal(store.scan('Breathe 公示制', id, id).length, 0, '排除后不许自指')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('墓碑来源：删除者写入 deleted_source_*，原作者保留', async () => {
  const root = tmp()
  try {
    const { MemoryContainer } = await import('../lib/container.js')
    const { MemoryWriter } = await import('../lib/writer.js')
    const c = new MemoryContainer(root, { verify: false })
    const w = new MemoryWriter(c, { operator: 'assistant' })
    const out = w.remember({ content: '墓碑来源探针正文。', title: '墓碑探针', memory_type: 'experience', source_session: 'sess-author', source_message: '1' })
    w.forget(out.id, { reason: '测试', source_session: 'sess-deleter', source_message: '2' })
    const e = c.readEntry(out.id)
    assert.equal(e.frontmatter.source_session, 'sess-author', '原作者保留')
    assert.equal(e.frontmatter.deleted_source_session, 'sess-deleter', '删除者必须落盘')
    assert.equal(e.frontmatter.deleted_source_message, '2')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P0-4 subjects.save：两实例不互相覆盖（写前重读合并）', () => {
  const root = tmp()
  try {
    const a = new SubjectStore(root)
    const b = new SubjectStore(root)
    const ida = a.openConversation('sess-a', '实例 A 的会话')
    const idb = b.openConversation('sess-b', '实例 B 的会话')
    a.touchActivated(ida)   // A.save 会重读磁盘，把 B 的条目合并进来
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'subjects', 'index.json'), 'utf-8'))
    const ids = new Set(disk.subjects.map((s) => s.id))
    assert.ok(ids.has(ida), 'A 的条目必须在')
    assert.ok(ids.has(idb), 'B 的条目不许被 A 覆盖掉')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
