/**
 * backfill-decay.test.mjs —— 存量衰减字段回填（V1.3-A · G2）
 *
 * 判据（施工单 G2）：
 *   · `--dry-run` 先打印将改动的每条 ＋ 新旧值
 *   · `--apply` 后**再跑一次必须零改动**（幂等）
 *   · ⛔ 不许拿默认值静默顶替
 *   · **回填不是内容修订** ⇒ `updated` / `checksum` 一个字都不许动
 *   · 注册表新增 gap 字段而脚本没有取值规则 ⇒ **拒绝写入**（⛔ 不静默跳过）
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const SCRIPT = path.join(REPO, 'scripts', 'backfill-decay-fields.mjs')

function makeLib(entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g2-backfill-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  const idxEntries = []
  entries.forEach((spec, i) => {
    const id = spec.id ?? `t0${i + 1}`
    const file = `longterm/${id}.md`
    fs.writeFileSync(path.join(root, file), `---\n${spec.fm}\n---\n\n正文\n`, 'utf-8')
    idxEntries.push({ id, layer: 'longterm', file, title: spec.title ?? id, tags: [], priority: spec.priority ?? 60, updated: '2026-09-01', summary: 's', ...spec.index })
  })
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', source_root: root,
    entry_count: idxEntries.length, entries: idxEntries, hot_order: [], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n', 'utf-8')
  // --apply 的护栏要求存在备份
  fs.writeFileSync(path.join(root, 'index.json.bak-test'), '{"backup":true}\n')
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

const run = (root, extra = []) =>
  execFileSync('node', [SCRIPT, '--root', root, ...extra], { encoding: 'utf-8', cwd: REPO })

const fmOf = (root, id) => {
  const txt = fs.readFileSync(path.join(root, 'longterm', `${id}.md`), 'utf-8')
  return txt.match(/^---\n([\s\S]*?)\n---/)[1]
}

test('G2：propose 条目缺 decay_type → 按 classifyDecayType 规则回填为 process（与写入路径同一处实现）', () => {
  const { root, cleanup } = makeLib([{
    id: 'p99', title: '候选',
    fm: ['id: "p99"', 'layer: "longterm"', 'title: "候选"', 'tags: []', 'priority: 60', 'updated: "2026-09-01"', 'summary: "s"', 'source: "x"'].join('\n'),
    index: { operation: 'propose' },
  }])
  try {
    const dry = run(root)
    assert.match(dry, /decay_type="process"/, 'dry-run 要先打印将写什么')
    assert.doesNotMatch(fmOf(root, 'p99'), /decay_type/, 'dry-run 不许写盘')

    run(root, ['--apply'])
    const fm = fmOf(root, 'p99')
    assert.match(fm, /^decay_type: "process"$/m, 'propose ⇒ process（规则来自 ingest.classifyDecayType）')

    // 幂等：第二遍必须零改动
    const second = run(root)
    assert.match(second, /无缺口/, '第二遍必须零改动（幂等）')
  } finally { cleanup() }
})

test('G2：⛔ 回填不许动 updated / checksum（回填不是内容修订）', () => {
  const { root, cleanup } = makeLib([{
    id: 'l99', title: '旧条目',
    fm: ['id: "l99"', 'layer: "longterm"', 'title: "旧条目"', 'tags: []', 'priority: 60', 'updated: "2026-08-01"', 'summary: "s"', 'checksum: "v3:abc123"'].join('\n'),
    index: { operation: 'remember' },
  }])
  try {
    run(root, ['--apply'])
    const fm = fmOf(root, 'l99')
    assert.match(fm, /^decay_type: "process"$/m, 'remember ⇒ process（2026-10-10 改口径：默认快衰）')
    assert.match(fm, /^updated: "2026-08-01"$/m, 'updated 必须原样保留（回填不是修订）')
    assert.match(fm, /^checksum: "v3:abc123"$/m, 'checksum 必须原样保留')
  } finally { cleanup() }
})

test('G2：冷条目缺 last_accessed → 按 09-23 已拍板方案回推 + 打冷启动标记', () => {
  const { root, cleanup } = makeLib([{
    id: 'l98', title: '冷条目',
    fm: ['id: "l98"', 'layer: "longterm"', 'title: "冷条目"', 'tags: []', 'priority: 60', 'updated: "2026-08-01"', 'summary: "s"'].join('\n'),
    index: { operation: 'remember' },
  }])
  try {
    const dry = run(root)
    assert.match(dry, /回推 180 天/, '冷条目 ⇒ 回推 180 天')
    assert.match(dry, /cold_start_until=\+30天/, '回填出来的时间不可采信 ⇒ 必须打冷启动标记')

    run(root, ['--apply'])
    const fm = fmOf(root, 'l98')
    assert.match(fm, /^last_accessed: "/m, '应写 last_accessed')
    assert.match(fm, /^cold_start_until: "/m, '应写 cold_start_until')
    // 回推值确实在过去
    const la = Date.parse(fm.match(/^last_accessed: "(.*)"$/m)[1])
    assert.ok(Date.now() - la > 170 * 24 * 3600 * 1000, '回推值必须落在约 180 天前')
  } finally { cleanup() }
})

test('G2：有访问史却没有 last_accessed（回推公式未定）→ ⛔ 拒绝写入，不许拍脑袋', () => {
  const { root, cleanup } = makeLib([{
    id: 'l97', title: '有访史',
    fm: ['id: "l97"', 'layer: "longterm"', 'title: "有访史"', 'tags: []', 'priority: 60', 'updated: "2026-08-01"', 'summary: "s"', 'access_count: 7'].join('\n'),
    index: { operation: 'remember', access_count: 7 },
  }])
  try {
    let failed = false
    try { run(root, ['--apply']) } catch (e) { failed = true; assert.match(String(e.stdout ?? ''), /缺规则|无法回填|拒绝写入/) }
    assert.ok(failed, '缺取值规则时必须非零退出（⛔ 不静默跳过、不拍公式）')
    assert.doesNotMatch(fmOf(root, 'l97'), /^last_accessed:/m, '拒绝写入时不许落盘')
  } finally { cleanup() }
})

test('G2：不可重建的历史遗留（source / summary）⛔ 一个字都不许写', () => {
  const { root, cleanup } = makeLib([{
    id: 'l96', title: '无来源',
    fm: ['id: "l96"', 'layer: "longterm"', 'title: "无来源"', 'tags: []', 'priority: 60', 'updated: "2026-08-01"'].join('\n'),
    index: { operation: 'remember' },
  }])
  try {
    run(root, ['--apply'])
    const fm = fmOf(root, 'l96')
    assert.doesNotMatch(fm, /^source:/m, 'source 不可重建 ⇒ 不许编一个值糊上')
    assert.doesNotMatch(fm, /^summary:/m, 'summary 同理')
    assert.match(fm, /^decay_type: "process"$/m, '但可回填的缺口照填（2026-10-10 默认改快衰）')
  } finally { cleanup() }
})
