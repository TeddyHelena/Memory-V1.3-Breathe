import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createRequire } from 'node:module'
import { MemoryContainer } from '../lib/container.js'

const require = createRequire(import.meta.url)
import { Router } from '../lib/route/router.js'
import { DEFAULT_ROUTE_CONFIG } from '../lib/route/types.js'

/**
 * E3 接线守卫：**`freshLookup` 必须真的转下去**。
 *
 * ⛔ 实测踩过（今天）：标定网格跑了 11 行、行行读数完全相同 ——
 *    看起来像"权重与半衰期都无影响"（一个重大结论），实际是
 *    `router.route()` **没把 `freshLookup` 转给 `scoreAll`** ⇒ 取值器被丢弃 ⇒ **假阴性**。
 *    抓到它的是我另跑一次"lookup 能不能改分"的直接验证，不是标定台自己。
 *
 * 判据：同一批输入，**换一个 fresh 取值器，分数必须跟着变**；
 * 反例（不传）必须与接线前逐字相同 —— 那条是回滚路径的保证。
 */

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-e3-'))
  fs.mkdirSync(path.join(root, 'longterm'))
  const metas = []
  for (const id of ['l01', 'l02', 'l03']) {
    const file = `longterm/${id}.md`
    fs.writeFileSync(path.join(root, file), [
      '---', `id: ${id}`, 'layer: longterm', `title: 条目${id}`, 'source: probe',
      'source_session: probe', 'source_message: m', 'created_at: 2026-09-15T00:00:00.000Z',
      'scope: global', 'tags: [alpha]', 'priority: 60', 'updated: 2026-09-15', 'checksum: ""',
      `summary: 条目${id} alpha`, 'status: active', '---', '', '正文 alpha', '',
    ].join('\n'))
    metas.push({ id, layer: 'longterm', title: `条目${id}`, file, tags: ['alpha'], priority: 60, status: 'active', scope: 'global', summary: `条目${id} alpha` })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: [], entries: metas, archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}

const scores = (lookup) => {
  const c = new MemoryContainer(fixture())
  c.load()
  const r = new Router(c, DEFAULT_ROUTE_CONFIG).route('alpha', lookup ? { freshLookup: lookup } : {})
  return { ids: r.main.map((m) => m.meta.id).join(','), first: r.main[0]?.score_in ?? null }
}

test('① 换 fresh 取值器 ⇒ 分数必须跟着变（⛔ 不许是静默 no-op）', () => {
  const stale = scores(() => 0.01)
  const fresh = scores(() => 1.0)
  assert.ok(stale.first !== null, '夹具应当有注入结果，否则这条判据是空转')
  assert.notEqual(stale.first, fresh.first,
    `取值器被丢弃了：fresh=0.01 与 fresh=1.0 得到同一分数 ${stale.first} —— ` +
    '这正是"标定网格全行相等"那个假阴性')
})

test('② 反例：不传取值器 ⇒ 与接线前逐字相同（这是回滚路径的保证）', () => {
  const none = scores(undefined)
  assert.ok(none.first !== null)
  // 不传时 fresh 必须仍等于 pri(0.6) ⇒ score_in = 0.4rel + 0.4·0.6 + 0.2imp（与接线前同一公式）
  const withPri = scores(() => 0.6)
  assert.equal(none.first, withPri.first, '不传取值器时的分数必须等价于 fresh≡pri')
})

test('③ 插件侧接线守卫：开着开关就必须真的把取值器传下去', () => {
  // ⛔ 为什么单独立一条：插件侧这段接线脱离宿主没法端到端跑，而它一旦漏了，
  //    `freshFromTurnClock=true` 就是**静默空转**（改了配置、行为一点没变）——
  //    正是这一天反复治的病。这条守卫把它钉在源码上。
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  assert.match(src, /freshLookup = config\.freshFromTurnClock/, '插件侧没有按开关构造 freshLookup ⇒ 开关会空转')
  assert.match(src, /router\.route\(routeQuery, \{ scopeContext, freshLookup \}\)/, 'freshLookup 没有转给 router.route')
  assert.match(src, /injectionLedger\.lastDeliveryOf\(/, '没有从投递账本取"上次被投递" ⇒ 轮次钟没有数据源')
})

test('④ 权重重绑定必须同版处理：开关开着时 w2_pri ≥ 0.1（标定硬约束）', () => {
  // 标定集实测：接线 + w2_pri=0 ⇒ 命中 11/漏掉 3（比基线差一条）；w2_pri≥0.1 ⇒ 12/2（持平）。
  // ⇒ "只换 fresh、权重不管"在算术上不存在，必须同版换。
  const { E3_WEIGHTS } = require('../lib/route/fresh.js')
  const { DEFAULT_ROUTE_CONFIG } = require('../lib/route/types.js')
  assert.ok(E3_WEIGHTS.w2_pri >= 0.1, `标定权重 w2_pri=${E3_WEIGHTS.w2_pri} 低于标定下限 0.1`)
  assert.equal(E3_WEIGHTS.w2_pri, 0.4, '取值 0.4：真身 A/B 显示它把扰动从 11/12 降到 2/12（见 fresh.ts 注释里的两张表）')
  assert.equal(DEFAULT_ROUTE_CONFIG.weights.w2_pri, 0, '冻结权重必须保持 w2_pri=0（关着开关时逐字不变）')
  // 其余权重不变：换的只是"priority 走哪条通道"
  for (const k of ['w1_rel', 'w3_fresh', 'w4_imp', 'w3_process']) {
    assert.equal(E3_WEIGHTS[k], DEFAULT_ROUTE_CONFIG.weights[k], `${k} 不该在接线时改`)
  }
})

test('⑤ 权重随开关换：插件侧构造路由时必须按开关选权重向量', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'index.ts'), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  assert.match(src, /config\.freshFromTurnClock\s*\?\s*\{\s*\.\.\.DEFAULT_ROUTE_CONFIG,\s*weights:\s*\{\s*\.\.\.E3_WEIGHTS/,
    '插件侧没有"按开关换权重" ⇒ 接线后 priority 会静默从 0.6 掉到 0.2')
  assert.match(src, /new Router\(container, routeConfig\)/, '路由没用那份随开关而变的配置')
})
