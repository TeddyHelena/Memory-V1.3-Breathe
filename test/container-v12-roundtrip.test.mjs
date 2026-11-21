import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'

/**
 * V1.2 五字段的**文件往返**判据（2026-10-03 补）。
 *
 * 为什么单独写这一条：`parseEntryFile` 与 `serializeEntryFile` 都是**白名单**，
 * 漏登记一个字段不会报任何错，只会静默丢值 —— 这正是本仓反复踩的那个坑
 * （审计原话：「一处字段要改七处」）。
 * 实测漏了整整 3 天：stampV12Fields（路由 touch 落盘）写文件时把五字段丢掉，
 * 只有索引拿到值 —— 文件 access_count 空、索引已经 619；索引一重建，衰减状态全归零。
 *
 * 判据：五个字段各写一遍，**过一遍文件**再读回来，值必须一模一样。
 * 这条测试红了 = 有一边的白名单漏了字段；别改测试，去补白名单。
 */

const FIELDS = {
  decay_type: 'core',
  last_accessed: '2026-10-03T12:00:00.000Z',
  access_count: 7,
  lifecycle: 'active',
  cold_start_until: '2026-10-10T00:00:00.000Z',
}

function fixture(extra = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-v12-roundtrip-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.writeFileSync(path.join(root, 'longterm/l01_往返.md'),
    ['---', 'id: l01', 'layer: longterm', 'title: 往返', 'source: fixture', 'tags: [fixture]',
      'priority: 50', 'updated: 2026-10-03', 'checksum: ""', 'summary: 往返', 'status: active',
      ...(extra ? [extra] : []), '---', '', '正文', ''].join('\n'), 'utf-8')
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', source_root: root, entry_count: 1,
    entries: [{ id: 'l01', layer: 'longterm', title: '往返', file: 'longterm/l01_往返.md', tags: ['fixture'], priority: 50, updated: '2026-10-03', summary: '往返', status: 'active' }],
    hot_order: [], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n', 'utf-8')
  const container = new MemoryContainer(root)
  container.load()
  return { root, container, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test('往返：stampV12Fields 写的五个字段必须真的落到文件里', () => {
  const { root, container, cleanup } = fixture()
  try {
    const file = path.join(root, 'longterm/l01_往返.md')
    assert.equal(container.stampV12Fields('l01', FIELDS), true)
    const raw = fs.readFileSync(file, 'utf-8')
    for (const [k, v] of Object.entries(FIELDS)) {
      // 值自 2026-10-06（S1 · P0-2）起用 JSON 表示，因此这里**不能按原文逐字比对**：
      // 格式一变，这条"白名单守卫"就会以"漏字段"的名义误报（本次就是这么红的）。
      // 判据改成"字段在、且读回来的值相等"——守卫的意图不变，对格式不再敏感。
      const line = raw.split('\n').find((l) => l.startsWith(`${k}: `))
      assert.ok(line, `文件里没有 ${k}（序列化白名单漏了？）`)
      const written = line.slice(k.length + 2).trim()
      const decoded = written.startsWith('"') ? JSON.parse(written) : written
      assert.equal(String(decoded), String(v), `文件里 ${k} 的值不对`)
    }
  } finally {
    cleanup()
  }
})

test('往返：解析白名单必须能把五个字段读回来', () => {
  const { root, container, cleanup } = fixture()
  try {
    container.stampV12Fields('l01', FIELDS)
    const again = new MemoryContainer(root)
    again.load()
    const fm = again.readEntry('l01')?.frontmatter
    for (const [k, v] of Object.entries(FIELDS)) {
      assert.equal(fm[k], v, `读回来时 ${k} 丢了（解析白名单漏了？）`)
    }
  } finally {
    cleanup()
  }
})

test('往返：existing 条目里没有这些字段时不凭空造值（旧容器零迁移）', () => {
  const { container, cleanup } = fixture()
  try {
    const fm = container.readEntry('l01')?.frontmatter
    for (const k of Object.keys(FIELDS)) {
      assert.equal(fm[k], undefined, `${k} 不该被凭空补上`)
    }
  } finally {
    cleanup()
  }
})
