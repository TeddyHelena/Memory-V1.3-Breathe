import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { buildInvertedTagIndex, directed, emergent } from '../lib/route/recall.js'
import { Router } from '../lib/route/router.js'
import { DEFAULT_ROUTE_CONFIG } from '../lib/route/types.js'

/**
 * 作用域隔离：**动态注入面（route 段）不许把别的项目/工作区的记忆带进来**。
 *
 * 为什么单独立一条（2026-10-09 · 安全审稿）：
 *   作用域过滤原本只长在 `search.ts`（检索侧），而 `recall.ts` 的两条路径
 *   —— hot 池倒排 与 tag 一跳扩散 —— **一行过滤都没有**，且生产调用点
 *   （`index.ts` 的 `router.route(routeQuery)`）**根本没传 scopeContext**。
 *   实测复现：在 other-project 语境下，project:taskmaster 的条目进了 main。
 *
 * 判据（三层，缺一不可）：
 *   ① 单元：`directed()` 的 hot 倒排必须过滤非同作用域条目；
 *   ② 单元：`emergent()` 的 tag 扩散必须过滤非同作用域条目；
 *   ③ 集成：`Router.route()` 在空作用域上下文中，注入集合里不许出现任何非 global 条目；
 *   ④ **阳性对照**：把作用域上下文换成匹配值后，那些条目**必须重新出现**
 *      —— 否则"修好"可能只是"全拦掉"，那是把 bug 换成另一个 bug。
 */

function makeContainer() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-scope-'))
  for (const l of ['hot', 'longterm']) fs.mkdirSync(path.join(root, l), { recursive: true })
  const spec = [
    { id: 'g01', layer: 'longterm', scope: 'global', scopeId: null, tags: ['alpha'], title: '全局条目' },
    { id: 'g02', layer: 'longterm', scope: 'global', scopeId: null, tags: ['alpha'], title: '全局条目二' },
    { id: 'p01', layer: 'longterm', scope: 'project', scopeId: 'other-project', tags: ['alpha'], title: '别的项目条目' },
    // ⚠️ 阳性对照要用的那条**不能是常驻名单里的**：D1 之后已常驻条目不进动态段，
    //    拿 hp1 当对照会永远看不到它（那不是"作用域拦住了"，是"去重拦住了"）。
    { id: 'p02', layer: 'longterm', scope: 'project', scopeId: 'other-project', tags: ['alpha'], title: '别的项目长尾条目' },
    { id: 'h01', layer: 'hot', scope: 'global', scopeId: null, tags: ['alpha'], title: '常驻全局' },
    { id: 'hp1', layer: 'hot', scope: 'project', scopeId: 'other-project', tags: ['alpha'], title: '常驻别的项目' },
  ]
  const metas = []
  for (const e of spec) {
    const file = `${e.layer}/${e.id}_${e.id}.md`
    const fm = [
      '---',
      `id: ${e.id}`,
      `layer: ${e.layer}`,
      `title: ${e.title}`,
      'source: probe',
      'source_session: probe',
      'source_message: probe-msg',
      'created_at: 2026-09-15T00:00:00.000Z',
      `scope: ${e.scope}`,
      ...(e.scopeId ? [`scope_id: ${e.scopeId}`] : []),
      `tags: [${e.tags.join(', ')}]`,
      'priority: 60',
      'updated: 2026-09-15',
      'checksum: ""',
      `summary: ${e.title}（alpha 关键词）`,
      'status: active',
      '---',
      '',
      `${e.title} 正文 alpha`,
      '',
    ].join('\n')
    fs.writeFileSync(path.join(root, file), fm)
    metas.push({ id: e.id, layer: e.layer, title: e.title, file, tags: e.tags, priority: 60, status: 'active', scope: e.scope, summary: `${e.title}（alpha 关键词）`, memory_type: 'world', ...(e.scopeId ? { scope_id: e.scopeId } : {}) })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12, hot_order: ['h01', 'hp1'], entries: metas, archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}

const root = makeContainer()
const container = new MemoryContainer(root)
container.load()
const tagIndex = buildInvertedTagIndex(container.getIndex().entries)
const ctxFor = (scopeContext) => ({ container, config: DEFAULT_ROUTE_CONFIG, tagIndex, scopeContext })

test('① hot 池倒排必须过滤非同作用域条目', () => {
  const hit = directed(ctxFor({}), 'alpha').map((s) => s.meta.id)
  assert.ok(hit.includes('h01'), `全局常驻条目应当命中，实际 ${hit.join(',')}`)
  assert.ok(!hit.includes('hp1'), `别项目的常驻条目不该进召回，实际 ${hit.join(',')}`)
})

test('② tag 一跳扩散必须过滤非同作用域条目', () => {
  const seeds = directed(ctxFor({}), 'alpha').filter((s) => s.meta.id === 'g01')
  const out = emergent(ctxFor({}), seeds, {}).map((c) => c.meta.id)
  assert.ok(!out.includes('p01'), `别项目的条目不该被 tag 扩散带进来，实际 ${out.join(',')}`)
})

test('③ 集成：空作用域上下文下，注入集合里不许有非 global 条目', () => {
  const router = new Router(container, DEFAULT_ROUTE_CONFIG)
  const r = router.route('alpha', { scopeContext: {} })
  const ids = r.main.map((m) => m.meta.id)
  const leaked = ids.filter((id) => id === 'p01' || id === 'hp1')
  assert.equal(leaked.length, 0, `动态注入集合泄漏了跨作用域条目：${leaked.join(',')}（全集合 ${ids.join(',')}）`)
})

test('④ 阳性对照：作用域匹配时，那些条目必须重新出现（否则只是"全拦掉"）', () => {
  // ⛔ 判据必须与①**在同一层**（都在召回层）。
  //    第一版我拿 `main` 当对照，红了 —— 查出来是判据选错层：
  //    `gate_in` 是**相对**门槛（fraction=0.5、4 条合格只留前 2），项目条目分数略低就进不了 main，
  //    但它**确实被召回了**。拿"相对门槛之后的结果"验"绝对过滤"，等于把两件事混在一起。
  const ids = directed(ctxFor({ projectId: 'other-project' }), 'alpha').map((s) => s.meta.id)
  assert.ok(
    ids.includes('p02'),
    `作用域匹配时应当能召回 other-project 的条目，实际 ${ids.join(',')}`,
  )
})

test('⑤ 写侧：route + flushTouch 之后，别作用域条目的文件不许被改写（纵深防御）', () => {
  const router = new Router(container, DEFAULT_ROUTE_CONFIG)
  const file = path.join(root, 'hot', 'hp1_hp1.md')
  const before = fs.readFileSync(file, 'utf8')
  router.route('alpha', { scopeContext: {} })
  router.flushTouch()
  const after = fs.readFileSync(file, 'utf8')
  assert.equal(after, before, '别作用域的条目文件被改写了 —— 写侧没有跟召回侧一起过滤')
  assert.ok(!after.includes('last_accessed: 2026-1'), `文件里出现了 touch 痕迹：\n${after.split('\n').filter((l) => l.includes('last_accessed')).join('|')}`)
})

test('⑥ D1：已常驻条目不进动态段（同一份内容不付两次 token），且补位自动', () => {
  // A/B 对照：同一个容器、同一个 query，只翻那个开关。
  // ⛔ 第一版我断言 "main.length >= 2"，红了 —— 那是把"补位"和"相对门槛"混在一起：
  //    这个小夹具里 main 的条数由 gate_in 分位数决定，不由去重决定。
  //    正确的判据是**对照**：关掉时 hot 进得来、打开时进不来，且空出的名额有别人补上。
  const ids = (cfg) => {
    const r = new Router(container, cfg).route('alpha', { scopeContext: {} })
    return r.main.map((m) => m.meta.id)
  }
  const off = ids({ ...DEFAULT_ROUTE_CONFIG, exclude_hot_from_route: false })
  const on = ids(DEFAULT_ROUTE_CONFIG)
  assert.ok(off.some((id) => id === 'h01'), `关掉去重时已常驻条目应当进得来（这是旧行为），实际 ${off.join(',')}`)
  assert.ok(!on.some((id) => id === 'h01'), `打开去重后已常驻条目不该出现在动态段：${on.join(',')}`)
  assert.ok(on.length >= off.length, `补位没发生：去重后只剩 ${on.length} 条，去掉常驻前是 ${off.length} 条`)
})
