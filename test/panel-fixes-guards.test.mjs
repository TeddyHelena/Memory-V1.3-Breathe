/**
 * 【2026-10-14 对抗验证 E 的修法】判据。
 *
 * 一条**真行为**判据（自取代走真 handler ⇒ 必须 400）+ 几条**源码级**判据
 * （它们盯的是"这个形状不许回来"—— 便宜、天天跑）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'
import { createMemoryApi } from '../lib/api.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const C = (f) => fs.readFileSync(path.join(ROOT, 'src', 'client', f), 'utf-8')
/** 剥掉注释（判据只盯代码，别被讨论这个 bug 的注释误伤） */
const strip = (src) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')

test('E-① 自取代必须 400（真 handler）：修前一条记忆能把自己取代掉 ⇒ 永久退出注入', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'self-sup-'))
  for (const l of ['hot', 'longterm', 'archive', 'pending']) fs.mkdirSync(path.join(root, l), { recursive: true })
  const T = Date.parse('2026-10-14T12:00:00+08:00')
  const la = new Date(T - 5 * 86400000).toISOString()
  fs.writeFileSync(path.join(root, 'longterm', 'l1.md'),
    `---\nid: l1\ntitle: t\nlayer: longterm\nstatus: active\ntags: []\nlast_accessed: ${la}\naccess_count: 0\n---\nbody\n`)
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [], archive_index: {}, longterm_tags: {},
    entries: [{ id: 'l1', title: 't', layer: 'longterm', status: 'active', tags: [], file: 'longterm/l1.md', last_accessed: la, access_count: 0 }],
  }))
  const c = new MemoryContainer(root); c.load()
  const { handler } = createMemoryApi(c, { prefix: '/api/memory', allowEdit: true, containerRoot: root, writer: new MemoryWriter(c), token: 'TK', guardHost: false })
  const call = async (url, body) => {
    const req = new EventEmitter(); req.method = 'POST'; req.url = url
    req.headers = { host: '127.0.0.1:19387', 'x-memory-token': 'TK' }
    let status = 0; let payload = ''
    const res = { writeHead(x) { status = x }, end(v) { payload = v ?? '' } }
    handler(req, res, url.replace('/api/memory', ''))
    req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end')
    await new Promise((r) => setImmediate(r))
    return { status, body: payload ? JSON.parse(payload) : null }
  }
  const self = await call('/api/memory/entry-supersede/l1', { by: 'l1', reason: 'test' })
  assert.equal(self.status, 400, '⛔ 自取代必须被挡住')
  assert.match(self.body.error, /自己取代自己/)
  // 对照：指向**不存在**的条目仍按原样拒绝；指向别的条目则该成功（别把正常路径一起挡了）
  const ghost = await call('/api/memory/entry-supersede/l1', { by: 'nope' })
  assert.equal(ghost.status, 400)
  assert.match(ghost.body.error, /不存在/)
  const entry = c.getIndex().entries.find((e) => e.id === 'l1')
  assert.equal(entry.status, 'active', '⛔ 被拒之后条目状态不许变')
})

test('E-② tags 必须有兜底 + 面板有 ErrorBoundary（修前一条 tags:null ⇒ 整块白屏）', () => {
  const row = strip(C('EntryRow.tsx'))
  assert.ok(!/entry\.tags\.map/.test(row), '⛔ `entry.tags.map` 裸用会白屏 —— 必须 `(entry.tags ?? [])`')
  assert.match(row, /\(entry\.tags \?\? \[\]\)\.map/, 'tags 兜底写法变了？')
  const panel = strip(C('MemoryPanel.tsx'))
  assert.match(panel, /class PanelErrorBoundary/, '缺少 ErrorBoundary（兜"整类白屏"）')
  assert.match(panel, /export function MemoryPanelSafe/, '缺少带兜底的对外入口')
  const idx = strip(C('index.ts'))
  assert.match(idx, /MemoryPanelSafe/, '⛔ 宿主注册的必须是带兜底的入口')
})

test('E-③ readEffect 必须以 temporal_state 为准（修前按 status 判 ⇒ 替引擎撒谎）', () => {
  const row = strip(C('EntryRow.tsx'))
  const body = row.slice(row.indexOf('function readEffect'), row.indexOf('function readEffect') + 1200)
  assert.match(body, /temporal_state/, '⛔ "参不参与检索"的判据必须是 temporal_state（引擎口径）')
  assert.match(body, /不一致/, '两个口径打架时要**明说**，不许挑一个好看的')
})

test('E-④ 撤销：不许无条件乐观钉"已撤销"', () => {
  const panel = strip(C('MemoryPanel.tsx'))
  assert.ok(!/setNote\(`已撤销 \$\{r\.count\} 条`\); setDecay\(\{ lastCount: 0, rolledBack: true \}\)/.test(panel),
    '⛔ 旧的"无条件钉已撤销"写法回来了')
  assert.match(panel, /r\.count > 0/, '必须按真实 count 决定说不说"已撤销"')
  assert.match(panel, /没有可撤销的/, 'count 为 0 时要如实说')
})

test('E-⑤ 三处静默不许回来（头像 / 身份 / 衰减状态）', () => {
  const panel = strip(C('MemoryPanel.tsx'))
  assert.ok(!/saveIdentity\(\{ avatar: '' \}\)\.catch\(\(\) => \{\}\)/.test(panel), '⛔ 头像清空的静默 catch 回来了')
  assert.match(panel, /已回滚界面/, '头像失败必须撤回乐观更新并报出来')
  assert.ok(!/catch \{ \/\* 读不到就显示占位/.test(panel), '⛔ 身份读不到时的静默占位回来了')
  assert.match(panel, /身份读不到/, '身份读不到要明说（与"确实没设过"区分开）')
  assert.match(panel, /衰减状态读不到/, '衰减状态读不到也要说 —— 否则"今天无自动归档"会是假的')
})

test('F-⑥ 转场句柄必须留存 + 卸载掐掉（修前 runWake 的 handle 被丢弃 ⇒ 卸载后时间线还在跑）', () => {
  const panel = strip(C('MemoryPanel.tsx'))
  assert.match(panel, /wakeRef/, '⛔ runWake 的返回值必须存下来')
  assert.match(panel, /wakeRef\.current = runWake\(/, '起转场时要存句柄')
  assert.match(panel, /wakeRef\.current\?\.cleanup\(\)/, '卸载时要 cleanup（与"跳过"同一个函数）')
})

test('E-⑥ "读不出层"不许静默 + 过滤路径不许裸解引用（同类的第二个白屏点）', () => {
  const panel = strip(C('MemoryPanel.tsx'))
  // ① 读不出层必须有计数与提示，并给"看全部"的出口
  assert.match(panel, /unplaceable/, '⛔ 读不出层的条目数必须算出来')
  assert.match(panel, /读不出层/, '⛔ 必须明说有几条读不出层（不许只留"0 / 2 条"让人心算）')
  assert.match(panel, /__all__/, '必须有一个"全部"视图作逃生出入口')
  assert.match(panel, /layer === '__all__' \? true/, '「全部」必须真的不过滤层')
  // ② 过滤/排序路径不许裸解引用可选字段（修前 title/summary 缺失 + 一搜索 ⇒ TypeError 白屏）
  // ⚠️ 要取**全部**过滤行：查询这段是四行，只取第一行会断言错对象（第一版就栽在这）
  const filterLines = panel.split('\n').filter((l) => l.includes('toLowerCase().includes(q)'))
  assert.ok(filterLines.length >= 3, `查询过滤行数不对（${filterLines.length}）—— 判据可能失效`)
  const joined = filterLines.join('\n')
  assert.ok(!/e\.title\.toLowerCase/.test(joined), '⛔ 查询过滤里 `e.title.toLowerCase()` 裸用会白屏')
  assert.ok(!/e\.summary\.toLowerCase/.test(joined), '⛔ `e.summary.toLowerCase()` 裸用会白屏')
  assert.match(joined, /(String\(e\.title \?\? ''\)|safeTitle\(e\.title\))/, '查询过滤必须兜底 title')
  assert.match(joined, /String\(e\.summary \?\? ''\)/, '查询过滤必须兜底 summary')
  assert.ok(!/b\.priority - a\.priority/.test(panel), '⛔ 排序里 priority 缺失会产生 NaN 比较')
})
