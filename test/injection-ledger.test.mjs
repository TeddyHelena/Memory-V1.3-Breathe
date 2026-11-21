import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { InjectionLedger } from '../lib/injection-ledger.js'

/**
 * C1 · 投递账本：**"什么算一次唤起"必须有唯一权威**。
 *
 * 此前没有主人：记账把 `main ∪ candidates` 都算访问，而 candidates 是**被考虑过但没被注入**的
 * ⇒ 实测 10 次路由覆盖 92% 语料、35 条**从未进过注入**的条目两天各涨 326 次，
 * 衰减引擎的输入被扫平（`t` 中位 0.154 天）。
 *
 * 口径（本测试钉住的就是它）：
 *   ① **唤起 ≡ 注入**：候选区永远不产生唤起；
 *   ② **按轮去重**：同一轮装配多次只算一次（宿主每步都装配）；
 *   ③ **换轮要重新计数**：下一轮再想起，必须算新的一次（否则新鲜度永远不推进）；
 *   ④ **面①如实记录但不计唤起**（名单每轮必投，计了只是写放大）；
 *   ⑤ 无轮次号时**退化**为"集合变了才算一次"，⛔ 不许拿时间假装轮次。
 */

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ledger-')), 'injection-ledger.jsonl')

test('① 唤起 ≡ 注入：只有 route 面的真注入产生唤起；hot 面如实记录但不计', () => {
  const l = new InjectionLedger(null)
  const r1 = l.recordDelivery({ face: 'route', ids: ['l01', 'l02'], turn: 1, sessionId: 's' })
  assert.deepEqual(r1.touchIds.sort(), ['l01', 'l02'], 'route 面的真注入应当产生唤起')
  const r2 = l.recordDelivery({ face: 'hot', ids: ['h01', 'h02'], turn: 1, sessionId: 's' })
  assert.deepEqual(r2.touchIds, [], 'hot 面（名单投递）不该计唤起')
  const snap = l.snapshot()
  assert.equal(snap.events, 2, '两个面都应当被如实记录（账本是权威投递表）')
})

test('② 按轮去重：同一轮装配多次只算一次（宿主每步都装配）', () => {
  const l = new InjectionLedger(null)
  const a = l.recordDelivery({ face: 'route', ids: ['l01'], turn: 7, sessionId: 's' })
  const b = l.recordDelivery({ face: 'route', ids: ['l01'], turn: 7, sessionId: 's' })
  const c = l.recordDelivery({ face: 'route', ids: ['l01', 'l02'], turn: 7, sessionId: 's' })
  assert.deepEqual(a.touchIds, ['l01'])
  assert.deepEqual(b.touchIds, [], '同一轮重复装配不该再算一次（这正是"每步都装配"的坑）')
  assert.deepEqual(c.touchIds, ['l02'], '同一轮里新出现的条目仍要算')
})

test('③ 换轮必须重新计数（否则新鲜度永远不推进）', () => {
  const l = new InjectionLedger(null)
  l.recordDelivery({ face: 'route', ids: ['l01'], turn: 7, sessionId: 's' })
  const next = l.recordDelivery({ face: 'route', ids: ['l01'], turn: 8, sessionId: 's' })
  assert.deepEqual(next.touchIds, ['l01'], '下一轮被再次想起 = 新的一次唤起')
})

test('④ 跨会话不互相污染（同轮号不同会话是两次）', () => {
  const l = new InjectionLedger(null)
  const a = l.recordDelivery({ face: 'route', ids: ['l01'], turn: 3, sessionId: 'sA' })
  const b = l.recordDelivery({ face: 'route', ids: ['l01'], turn: 3, sessionId: 'sB' })
  assert.deepEqual(a.touchIds, ['l01'])
  assert.deepEqual(b.touchIds, ['l01'], '另一个会话的第 3 轮是另一次唤起（轮号每会话从 1 起）')
})

test('⑤ 无轮次号时退化为"集合变了才算一次"，且不许拿时间假装轮次', () => {
  const l = new InjectionLedger(null)
  const a = l.recordDelivery({ face: 'route', ids: ['l01'], sessionId: 's' })
  const b = l.recordDelivery({ face: 'route', ids: ['l01'], sessionId: 's' })
  const c = l.recordDelivery({ face: 'route', ids: ['l01', 'l02'], sessionId: 's' })
  assert.deepEqual(a.touchIds, ['l01'])
  assert.deepEqual(b.touchIds, [], '集合没变就不重复记账')
  assert.deepEqual(c.touchIds.sort(), ['l01', 'l02'], '集合变了 ⇒ 记一次新的')
  assert.equal(l.snapshot().last?.turn, undefined, '拿不到轮次号就必须如实缺省')
})

test('⑥ 落盘：只追加、一行一事件、能重读', () => {
  const file = tmp()
  const l = new InjectionLedger(file)
  l.recordDelivery({ face: 'route', ids: ['l01'], turn: 1, sessionId: 's' })
  l.recordDelivery({ face: 'hot', ids: ['h01'], turn: 1, sessionId: 's' })
  assert.equal(l.flush(), 2)
  l.recordDelivery({ face: 'route', ids: ['l02'], turn: 2, sessionId: 's' })
  assert.equal(l.flush(), 1)
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
  assert.equal(lines.length, 3, '应当是追加：3 行')
  const ev = JSON.parse(lines[0])
  assert.equal(ev.face, 'route')
  assert.deepEqual(ev.ids, ['l01'])
  assert.equal(ev.turn, 1)
  assert.equal(l.snapshot().flushed, 3)
})
