/**
 * 【P7 顺序修复 · 2026-10-19】端到端钉住：**先公示、到期才忘**。
 *
 * 修前的病（启动路径）：`runDueSweep` 先把 forget 档搬进 archive，然后才从 `plan.moves`
 * 生成公示 ⇒ 此时 moves 已空 ⇒ 当天 ≤20 条恒「今日无」，due 从不执行。
 *
 * 这里不用 mock：真容器 + 真 active-days + 真 subjects + 真 apply()。
 * 判据只看**盘上结果**（index.json 的 layer / events/publication.jsonl 的行）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../lib/index.js'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'
import { setDayTimeZone, dayKey } from '../lib/day-boundary.js'

setDayTimeZone('Asia/Shanghai')

const DAYS = Array.from({ length: 25 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`)
const TODAY_ACTIVE_DAY = DAYS.length - 1
/** ⚠️ 批次号必须**用时现算**：模块加载时算一次，跨午夜跑会与 runApply 内的墙钟日不一致 */
const pubBatchOf = () => `pub-${dayKey(new Date())}`

/** 造一个 l1 必进 forget 档的容器：会话 sess-a 只在第 0 个活跃日说过话，之后 24 天都是 sess-b。 */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-p7-order-'))
  for (const layer of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, layer), { recursive: true })

  const fileRel = 'longterm/l1_顺序样本.md'
  fs.writeFileSync(path.join(root, fileRel), [
    '---',
    'id: l1',
    'layer: longterm',
    'title: 顺序样本',
    'source: probe',
    'source_session: sess-a',
    'created_at: 2026-09-01T00:00:00.000Z',
    'scope: global',
    'tags: [probe]',
    'priority: 60',
    'updated: 2026-09-01',
    'summary: 顺序样本',
    'status: active',
    'memory_type: world',
    'decay_type: recent',
    'last_accessed: 2026-09-01T00:00:00.000Z',
    'access_count: 3',
    '---',
    '',
    '正文',
  ].join('\n'), 'utf-8')

  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1',
    generated_at: '',
    entry_count: 1,
    hot_order: [],
    entries: [{
      id: 'l1', layer: 'longterm', title: '顺序样本', file: fileRel,
      tags: ['probe'], priority: 60, updated: '2026-09-01', summary: '顺序样本',
      scope: 'global', status: 'active', memory_type: 'world', decay_type: 'recent',
      last_accessed: '2026-09-01T00:00:00.000Z', access_count: 3,
    }],
  }), 'utf-8')

  // 会话 subject（无 index.json ⇒ SubjectStore 从 md 重建）
  fs.mkdirSync(path.join(root, 'subjects'), { recursive: true })
  fs.writeFileSync(path.join(root, 'subjects', 'conv-a.md'), [
    '---',
    'id: conv-a',
    'name: 夹具会话',
    'kind: conversation',
    'parent: proj-unfiled',
    'session_id: sess-a',
    'created_at: 2026-09-01T00:00:00.000Z',
    'last_grown: 2026-09-01T00:00:00.000Z',
    'last_activated: 2026-09-01T00:00:00.000Z',
    '---',
    '',
  ].join('\n'), 'utf-8')

  // 25 个活跃日：sess-a 只在第 0 天，sess-b 每天 ⇒ today=24，sess-a 的最后一句话在 day 0
  const rows = []
  for (let i = 0; i < DAYS.length; i++) {
    rows.push(JSON.stringify({ day: DAYS[i], sessionId: 'sess-b', seq: 1, at: Date.parse(`${DAYS[i]}T02:00:00Z`), timeSource: 'event.time' }))
    if (i === 0) rows.push(JSON.stringify({ day: DAYS[0], sessionId: 'sess-a', seq: 1, at: Date.parse(`${DAYS[0]}T01:00:00Z`), timeSource: 'event.time' }))
  }
  fs.writeFileSync(path.join(root, 'active-days.jsonl'), rows.join('\n') + '\n', 'utf-8')
  // 投递过 ⇒ 不被 never-delivered 护栏拦下
  fs.writeFileSync(path.join(root, 'injection-ledger.jsonl'), JSON.stringify({ at: '2026-09-02T00:00:00.000Z', face: 'route', ids: ['l1'] }) + '\n', 'utf-8')
  return root
}

function makeCtx(effects, logs = []) {
  return {
    logger: () => ({
      info(m) { logs.push(['info', m]) },
      warn(m) { logs.push(['warn', m]) },
      error(m) { logs.push(['error', m]) },
    }),
    effect(callback) { effects.push(callback()); return () => {} },
    tools: { register() { return () => {} } },
    systemPrompt: { section() {} },
    on: () => () => {},
    webServer: { register() { return () => {} } },
  }
}

function runApply(root) {
  const effects = []
  const logs = []
  try {
    apply(makeCtx(effects, logs), {
      containerRoot: root,
      injectPersona: false,
      personaMode: 'full',
      voiceFile: '',
      searchTopK: 5,
      searchArchive: false,
      apiPrefix: '/api/memory',
      allowEdit: false,
      workspaceId: '',
      projectId: '',
      hotMaxChars: 16000,
      chainJudge: true,
      publicNotice: true,
      decayDailyCheck: true,
    })
  } finally {
    for (const dispose of effects.reverse()) dispose?.()
  }
  return logs
}

const p7Event = (root) => {
  const file = path.join(root, 'events', 'publication.jsonl')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
}
/** 读**生效后**的层：index.delta.jsonl 是 L-5 增量写，必须经 load() 才合进索引 */
const layerOf = (root, id) => new MemoryContainer(root).load().entries.find((e) => e.id === id)?.layer

/** 把闸门状态退回两天前，模拟“跨自然日再次启动” */
function backdateGate(root) {
  const file = path.join(root, '.decay-sweep.json')
  const st = JSON.parse(fs.readFileSync(file, 'utf-8'))
  const past = Date.now() - 2 * 86400000
  st.lastAt = past
  st.lastAutoAt = past
  fs.writeFileSync(file, JSON.stringify(st), 'utf-8')
}

test('P7 顺序：首次启动只公示、零归档（修前：先搬完 ⇒ 恒「今日无」）', () => {
  const root = fixture()
  try {
    runApply(root)

    assert.equal(layerOf(root, 'l1'), 'longterm', '⛔ 没有上一批 ⇒ 一条都不许搬')
    const rows = p7Event(root)
    const notice = rows.find((r) => r.batch === pubBatchOf())
    assert.ok(notice, '公示行必须落（修前这里是「今日无」或干脆没有）')
    assert.deepEqual(notice.ids, ['l1'], '濒死条目必须进公示')
    assert.equal(notice.publishedDay, TODAY_ACTIVE_DAY)
    assert.equal(notice.expireDay, TODAY_ACTIVE_DAY + 3)
    assert.equal(rows.some((r) => r.kind === 'due'), false, '首启没有 due 可消费')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P7 顺序：上一批到期 ⇒ 只搬 due、落 due 行；同墙钟日重入不重复落行', () => {
  const root = fixture()
  try {
    runApply(root)   // 第一批：公示 l1（expireDay=future）

    // 把第一批的订阅期改成“今天到期”（模拟过了三个活跃日）
    const file = path.join(root, 'events', 'publication.jsonl')
    const rows = p7Event(root)
    const notice = rows.find((r) => r.batch === pubBatchOf())
    notice.expireDay = TODAY_ACTIVE_DAY
    notice.expireWallDay = dayKey(new Date())   // A：两个时钟都得到期
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8')
    backdateGate(root)

    runApply(root)   // 第二批：due 到期 ⇒ 只搬 l1

    assert.equal(layerOf(root, 'l1'), 'archive', '到期后必须搬进 archive')
    const after = p7Event(root)
    const due = after.find((r) => r.kind === 'due')
    assert.ok(due, '到期消费必须落 due 行')
    assert.equal(due.batch, `due-${pubBatchOf()}`)
    assert.deepEqual(due.ids, ['l1'])
    assert.equal(after.filter((r) => r.batch === pubBatchOf()).length, 1, '同墙钟日不重复落公示行')

    // 再启动一次（崩溃重入语义）：due 行已存在 ⇒ 不重复落账，也不重复搬
    backdateGate(root)
    runApply(root)
    const again = p7Event(root)
    assert.equal(again.filter((r) => r.kind === 'due').length, 1, 'due 行必须幂等')
    assert.equal(again.filter((r) => r.batch === pubBatchOf()).length, 1)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P7 顺序：due 里有新 pin ⇒ 到期也不搬', () => {
  const root = fixture()
  try {
    runApply(root)
    fs.writeFileSync(path.join(root, 'pins.json'), JSON.stringify({ ids: ['l1'] }), 'utf-8')
    const file = path.join(root, 'events', 'publication.jsonl')
    const rows = p7Event(root)
    const row = rows.find((r) => r.batch === pubBatchOf())
    row.expireDay = TODAY_ACTIVE_DAY
    row.expireWallDay = dayKey(new Date())
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8')
    backdateGate(root)

    runApply(root)

    assert.equal(layerOf(root, 'l1'), 'longterm', '⛔ 钉住=否决，到期也不能搬')
    const due = p7Event(root).find((r) => r.kind === 'due')
    assert.ok(due, '到了期但被钉住也要如实落一条 due 账')
    assert.deepEqual(due.ids, [], '实际一条都没搬')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P7 A：上一批未到期 ⇒ 不落新公示行（修 P0-1 的核心）', () => {
  const root = fixture()
  try {
    const y = dayKey(new Date(Date.now() - 86400000))
    const plus = (s, n) => { const [Y, M, D] = s.split('-').map(Number); const d = new Date(Y, M - 1, D + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
    const seeded = { batch: `pub-${y}`, ids: ['l1'], publishedDay: TODAY_ACTIVE_DAY - 1, expireDay: TODAY_ACTIVE_DAY + 2, publishedWallDay: y, expireWallDay: plus(dayKey(new Date()), 7) }
    fs.mkdirSync(path.join(root, 'events'), { recursive: true })
    fs.writeFileSync(path.join(root, 'events', 'publication.jsonl'), JSON.stringify(seeded) + '\n', 'utf-8')

    runApply(root)

    const rows = p7Event(root)
    assert.equal(rows.length, 1, '上一批未到期 ⇒ 不许落新行（不许重签订阅期）')
    assert.equal(layerOf(root, 'l1'), 'longterm', '未到期 ⇒ 零归档')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('P7 A：活跃日到了但 7 个日历日没到 ⇒ 不到期、不落新行', () => {
  const root = fixture()
  try {
    const today = dayKey(new Date())
    const seeded = { batch: `pub-${dayKey(new Date(Date.now() - 3 * 86400000))}`, ids: ['l1'], publishedDay: TODAY_ACTIVE_DAY - 3, expireDay: TODAY_ACTIVE_DAY, publishedWallDay: dayKey(new Date(Date.now() - 3 * 86400000)), expireWallDay: dayKey(new Date(Date.now() + 4 * 86400000)) }
    fs.mkdirSync(path.join(root, 'events'), { recursive: true })
    fs.writeFileSync(path.join(root, 'events', 'publication.jsonl'), JSON.stringify(seeded) + '\n', 'utf-8')

    runApply(root)

    assert.equal(p7Event(root).length, 1, 'E 到但日历日没到 ⇒ 不是到期，也不落新行')
    assert.equal(layerOf(root, 'l1'), 'longterm')
    assert.equal(p7Event(root).some((r) => r.kind === 'due'), false, '不许提前执行')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('due 账崩溃恢复：索引已 archive、due 行缺失 ⇒ 补的 due 行必须列出真实已搬 ids', () => {
  const root = fixture()
  try {
    const c = new MemoryContainer(root)
    c.load({ verify: false })
    const w = new MemoryWriter(c, { operator: 'crash-test', log: { info() {}, warn() {}, error() {} } })
    w.relocate('l1', 'archive', { operator: 'crash-test', reason: '模拟“已搬但没记 due”' })

    const today = dayKey(new Date())
    const y = dayKey(new Date(Date.now() - 86400000))
    fs.mkdirSync(path.join(root, 'events'), { recursive: true })
    const row = { batch: `pub-${y}`, ids: ['l1'], publishedDay: TODAY_ACTIVE_DAY - 3, expireDay: TODAY_ACTIVE_DAY, publishedWallDay: y, expireWallDay: today }
    fs.writeFileSync(path.join(root, 'events', 'publication.jsonl'), JSON.stringify(row) + '\n', 'utf-8')
    const old = Date.now() - 2 * 86400000
    fs.writeFileSync(path.join(root, '.decay-sweep.json'), JSON.stringify({ lastAt: old, lastAutoAt: old, lastCount: 0, lastBatch: 'sweep-old', lastDayKey: dayKey(new Date(old)) }), 'utf-8')

    runApply(root)
    const due = p7Event(root).find((r) => r.kind === 'due')
    assert.ok(due, '必须补一条 due 终态')
    assert.deepEqual(due.ids, ['l1'], '崩后终态要按索引真值列出已 archive 的 due ids，不许写 ids:[]')
    assert.equal(due.note, '到期执行')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
