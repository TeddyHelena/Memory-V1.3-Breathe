import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { renderHotBlockDetailed } from '../lib/persona.js'
import { buildInvertedTagIndex, directed, emergent } from '../lib/route/recall.js'
import { DEFAULT_ROUTE_CONFIG } from '../lib/route/types.js'

/**
 * **两个投递面必须给同一条记忆同一个答案**。
 *
 * 背景（2026-10-09 · 安全审稿）：
 *   面①（系统提示词 hot 段）按时间状态过滤：`stale` 不自动注入、过期/废弃一律不注入。
 *   面②（动态段召回）的 hot 倒排与 tag 扩散**一条时态判据都没有**。
 *   实测形态：**面①把某条挡掉了，面②照样把它注进来**。
 *
 * 这与"作用域只长在检索侧"是同一个病：**同一个概念，两个面各写一遍判据 ⇒ 必然分叉**。
 * 所以修法是抽一条共用判据（`policy.isInjectable`），本测试把"两面一致"钉成性质：
 * 对同一批条目，**面①可见集合 与 面②可召回集合，在时态准入上必须一致**。
 *
 * 阳性对照写在同一条里（active 必须两面都出现）—— 否则"修好"可能只是"全禁掉"。
 */

const NOW = new Date('2026-10-09T12:00:00.000Z')

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-parity-'))
  fs.mkdirSync(path.join(root, 'hot'))
  fs.mkdirSync(path.join(root, 'longterm'))
  // ⚠️ hot_order 不许留 superseded 条目（容器自检会拦，这是**既有守卫**）——
  //    所以 superseded 的样本放 longterm 层，只在面②上验。
  const spec = [
    { id: 'h-active', state: 'active', extra: [] },
    { id: 'h-stale', state: 'stale', extra: [] },
    { id: 'h-expired', state: 'active', extra: ['valid_to: 2026-09-01'] },
    { id: 'h-future', state: 'active', extra: ['valid_from: 2026-12-01'] },
    { id: 'l-active', state: 'active', extra: [] },
    { id: 'l-superseded', state: 'superseded', extra: ['superseded_by: l-active'] },
    { id: 'l-tomb-neighbor', state: 'active', extra: ['valid_to: 2026-09-01'] },
  ]
  const metas = []
  for (const e of spec) {
    const layer = e.id.startsWith('h-') ? 'hot' : 'longterm'
    const file = `${layer}/${e.id}.md`
    const fm = [
      '---', `id: ${e.id}`, `layer: ${layer}`, `title: ${e.id}条目`,
      'source: probe', 'source_session: probe', 'source_message: probe-msg',
      'created_at: 2026-09-15T00:00:00.000Z', 'scope: global',
      'tags: [alpha]', 'priority: 60', 'updated: 2026-09-15', 'checksum: ""',
      `summary: ${e.id}（alpha）`, `status: ${e.state}`, ...e.extra,
      '---', '', `${e.id} 正文 alpha`, '',
    ].join('\n')
    fs.writeFileSync(path.join(root, file), fm)
    // ⚠️ 时间字段必须**同时**进索引投影：面②读的是投影，不是文件。
    //    真实容器里 valid_from/valid_to/expires 是镜像字段（写侧同步），夹具必须照做，
    //    否则测出来的是"夹具缺字段"，不是"过滤失效"。
    const tFields = {}
    for (const line of e.extra) {
      const [k, v] = line.split(': ')
      if (['valid_from', 'valid_to', 'expires', 'superseded_by'].includes(k)) tFields[k] = v
    }
    metas.push({ id: e.id, layer, title: `${e.id}条目`, file, tags: ['alpha'], priority: 60, status: e.state, scope: 'global', summary: `${e.id}（alpha）`, ...tFields })
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/12', version: 12,
    hot_order: spec.filter((e) => e.id.startsWith('h-')).map((e) => e.id),
    entries: metas, archive_index: {}, longterm_tags: {},
  }, null, 2))
  return root
}

const root = fixture()
const container = new MemoryContainer(root)
container.load()
const tagIndex = buildInvertedTagIndex(container.getIndex().entries)
const ctx = { container, config: DEFAULT_ROUTE_CONFIG, tagIndex, scopeContext: {}, now: NOW }

const face1 = () => {
  const r = renderHotBlockDetailed(container, { scopeContext: {}, now: NOW })
  return r.includedIds
}
const face2 = () => directed(ctx, 'alpha').map((s) => s.meta.id)

test('面①（系统提示词）与面②（动态段）在时态准入上必须一致', () => {
  const a = face1()
  const b = face2()
  for (const id of ['h-stale', 'h-expired', 'h-future', 'l-superseded']) {
    assert.ok(!a.includes(id), `面①不该注入 ${id}，实际 [${a.join(',')}]`)
    assert.ok(!b.includes(id), `面②不该注入 ${id}，实际 [${b.join(',')}] —— 这就是"面①挡住、面②漏进来"`)
  }
  for (const id of ['h-stale', 'h-expired', 'h-future']) {
  }
})

test('阳性对照：active 条目必须两面都出现（别写成"全禁掉"）', () => {
  assert.ok(face1().includes('h-active'), `面①应注入 active，实际 [${face1().join(',')}]`)
  const b = face2()
  assert.ok(b.includes('h-active'), `面②应召回 active，实际 [${b.join(',')}]`)
  assert.ok(b.includes('l-active'), `面②应召回 longterm 的 active，实际 [${b.join(',')}]`)
})

test('已过期条目的 tags 不许把邻居带进候选区', () => {
  const seeds = directed(ctx, 'alpha').filter((s) => s.meta.id === 'h-active')
  const out = emergent(ctx, seeds, {}).map((c) => c.meta.id)
  assert.ok(!out.includes('l-tomb-neighbor'), `过期条目仍被 tag 扩散带进候选区：[${out.join(',')}]`)
})
