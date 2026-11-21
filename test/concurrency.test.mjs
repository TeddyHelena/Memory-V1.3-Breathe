/**
 * 【并发修复 · 2026-10-19】4 个真实 OS 进程写同一容器：
 *  · pins：16 次 setPin 全成功 ⇒ 盘上必须 16 条（修前 s4 只剩 6）
 *  · subjects：24 个会话全成功 ⇒ 索引与 md 都 24（修前索引少 4）
 *  · 同条目 update：只允许 1 个 active 头，其余 VERSION_CONFLICT/LOCK_BUSY（修前 3 个头）
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadPins } from '../lib/pins.js'

const REPO = path.resolve(import.meta.dirname, '..')
const WORKER = path.join(REPO, 'test', 'helpers', 'concurrency-worker.mjs')

function fixture(n = 16) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-conc-'))
  for (const layer of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, layer), { recursive: true })
  const entries = []
  for (let i = 1; i <= n; i++) {
    const id = `l${String(i).padStart(2, '0')}`
    const file = `longterm/${id}.md`
    fs.writeFileSync(path.join(root, file), [
      '---', `id: ${id}`, 'layer: longterm', `title: 并发夹具 ${i}`, 'source: probe',
      'source_session: seed', 'source_message: seed', 'status: active', 'decay_type: recent',
      `summary: 并发夹具 ${i}`, 'updated: 2026-10-19', 'created_at: 2026-09-01T00:00:00.000Z',
      'scope: global', 'tags: [probe]', 'priority: 60', 'version: 1', '---', '', `正文 ${i}`,
    ].join('\n'), 'utf-8')
    entries.push({ id, layer: 'longterm', title: `并发夹具 ${i}`, file, tags: ['probe'], priority: 60, updated: '2026-10-19', summary: `并发夹具 ${i}`, status: 'active', decay_type: 'recent', scope: 'global', source_session: 'seed', source_message: 'seed', version: 1 })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: entries.length, hot_order: [], entries,
  }), 'utf-8')
  return root
}

const runWorker = (env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [WORKER], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (d) => { stdout += d })
  child.stderr.on('data', (d) => { stderr += d })
  child.on('error', reject)
  child.on('close', (code) => {
    const line = stdout.trim().split('\n').filter(Boolean).at(-1)
    if (!line) return reject(new Error(`worker ${env.WORKER} 无输出（exit ${code}）: ${stderr}`))
    try { resolve(JSON.parse(line)) } catch (e) { reject(new Error(`worker ${env.WORKER} 输出不是 JSON: ${line} / ${stderr}`)) }
  })
})

test('并发 · pins：16 次 setPin 零丢钉', { timeout: 60_000 }, async () => {
  const root = fixture(16)
  try {
    const ids = Array.from({ length: 16 }, (_, i) => `l${String(i + 1).padStart(2, '0')}`)
    const results = await Promise.all([0, 1, 2, 3].map((w) => runWorker({
      ROOT: root, MODE: 'pin', WORKER: String(w), IDS: JSON.stringify(ids.slice(w * 4, w * 4 + 4)),
    })))
    const flat = results.flatMap((r) => r.out)
    assert.equal(flat.filter((x) => x.result === true).length, 16, `16 次都必须成功：${JSON.stringify(results)}`)
    const pins = JSON.parse(fs.readFileSync(path.join(root, 'pins.json'), 'utf-8')).ids
    assert.equal(pins.length, 16, `盘上必须 16 条，实际 ${pins.length}: ${pins.join(',')}`)
    assert.deepEqual([...pins].sort(), [...ids].sort())
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('并发 · subjects：24 个会话索引与 md 一致', { timeout: 60_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-conc-subj-'))
  try {
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
      schema: 'harness-memory-container/v1', generated_at: '', entry_count: 0, hot_order: [], entries: [],
    }), 'utf-8')
    const sess = Array.from({ length: 24 }, (_, i) => `sess-conc-${String(i).padStart(2, '0')}`)
    const results = await Promise.all([0, 1, 2, 3].map((w) => runWorker({
      ROOT: root, MODE: 'subject', WORKER: String(w), SESSIONS: JSON.stringify(sess.slice(w * 6, w * 6 + 6)),
    })))
    const flat = results.flatMap((r) => r.out)
    assert.equal(flat.filter((x) => x.id).length, 24, `24 次都必须成功：${JSON.stringify(results)}`)
    const idx = JSON.parse(fs.readFileSync(path.join(root, 'subjects', 'index.json'), 'utf-8'))
    const indexed = idx.subjects.filter((s) => s.kind === 'conversation' && s.session_id)
    assert.equal(indexed.length, 24, `索引必须 24 个会话，实际 ${indexed.length}`)
    const mds = fs.readdirSync(path.join(root, 'subjects')).filter((f) => f.endsWith('.md'))
    let mdConv = 0
    for (const f of mds) {
      const t = fs.readFileSync(path.join(root, 'subjects', f), 'utf-8')
      if (/^kind:\s*conversation\s*$/m.test(t) && /^session_id:\s*\S+/m.test(t)) mdConv++
    }
    assert.equal(mdConv, 24, `md 必须 24 个会话，实际 ${mdConv}`)
    const { SubjectStore } = await import('../lib/subjects.js')
    const check = new SubjectStore(root).selfCheck()
    assert.equal(check.ok, true, `selfCheck 必须绿：${JSON.stringify(check)}`)
    assert.equal(check.mdOrphans, 0)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('并发 · update：同一底座只允许一个 active 头', { timeout: 60_000 }, async () => {
  const root = fixture(1)
  try {
    const results = await Promise.all([0, 1, 2, 3].map((w) => runWorker({ ROOT: root, MODE: 'update', WORKER: String(w), TARGET: 'l01' })))
    const flat = results.flatMap((r) => r.out)
    const ok = flat.filter((x) => x.ok)
    assert.equal(ok.length, 1, `只允许一个成功：${JSON.stringify(results)}`)
    const rejected = flat.filter((x) => !x.ok)
    assert.equal(rejected.length, 3)
    assert.ok(rejected.every((x) => x.code === 'VERSION_CONFLICT' || x.code === 'LOCK_BUSY'), `拒绝必须是明确冲突：${JSON.stringify(rejected)}`)
    const { MemoryContainer } = await import('../lib/container.js')
    const c = new MemoryContainer(root)
    c.load({ verify: false })
    const active = c.getIndex().entries.filter((e) => e.status === 'active')
    assert.equal(active.length, 1, `只能有 1 个 active 头，实际 ${active.map((e) => e.id).join(',')}`)
    assert.equal(c.entryMeta('l01')?.status, 'superseded', '旧底座必须 superseded')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('并发 · pins 坏文件 fail-closed（不许静默空集=全体解钉）', () => {
  const root = fixture(1)
  try {
    fs.writeFileSync(path.join(root, 'pins.json'), '{ this is not json', 'utf-8')
    assert.throws(() => loadPins(root), /fail-closed/, '坏 pins.json 必须抛，不许返回空集')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
