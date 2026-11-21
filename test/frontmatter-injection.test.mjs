import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'

/**
 * P0-2 回归：合法多行输入不得损坏条目文件头（2026-10-06 · S1 · MemoryV1.2-Sealed）
 *
 * ── 这条守的是什么 ──────────────────────────────────────────────────
 * `serializeEntryFile` 原来是裸拼 `${key}: ${value}`。值里只要带换行，
 * 就会在 frontmatter 里**注入新的字段行**。真实注入路径：
 *   `writer.ts` 里 `summary = content.slice(0, 80)` —— 摘要取正文前 80 字。
 * 一段普通用户输入：
 *     记住：任务配置如下
 *     id: daily-job
 *     layer: project
 *   每天早上九点执行
 * 写盘后文件解析出的 id 变成 `daily-job`，而索引里是 `l01`
 * → 写入报成功，**重启才炸**：`索引与条目文件 id 不一致: l01 / daily-job`。
 *
 * ── 为什么修法不是"过滤 id:" ────────────────────────────────────────
 * 任何字段行都能被注入（layer / decay_type / priority…），引号与数组同理。
 * 正确做法是让值走**解析器已支持的 JSON 表示**（JSON 是 YAML 的合法子集），
 * 这也是 `patchEntryFile` 一直在用的约定 —— 本函数是唯一漏改的一条写路径。
 *
 * ── 判据（三道） ────────────────────────────────────────────────────
 * ① frontmatter 块里**不得出现**被注入的字段行；
 * ② 重启后容器必须能加载，解析出的 `id` / `layer` 不变；
 * ③ `summary` 必须**逐字往返**（换行不能被吃掉、不能被截断）。
 *
 * ⚠️ 这条测试红了别改断言 —— 它守的是"存得下、重启能用"这条底线。
 *    改之前先想清楚：是不是又有一条写路径绕过了 JSON 表示。
 */

/** 复现报告 E01 的原始输入 */
const INJECT = ['记住：任务配置如下', 'id: daily-job', 'layer: project', '每天早上九点执行'].join('\n')

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-p02-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'longterm/l01_注入.md'),
    [
      '---', 'id: l01', 'layer: longterm', 'title: 注入', 'source: fixture', 'tags: [fixture]',
      'priority: 50', 'updated: 2026-10-06', 'checksum: ""', 'summary: 注入', 'status: active',
      '---', '', '正文', '',
    ].join('\n'),
    'utf-8',
  )
  fs.writeFileSync(
    path.join(root, 'index.json'),
    JSON.stringify({
      schema: 'harness-memory-container/v1', generated_at: '', source_root: root, entry_count: 1,
      entries: [{
        id: 'l01', layer: 'longterm', title: '注入', file: 'longterm/l01_注入.md',
        tags: ['fixture'], priority: 50, updated: '2026-10-06', summary: '注入', status: 'active',
      }],
      hot_order: [], archive_index: {}, longterm_tags: {},
    }, null, 2) + '\n',
    'utf-8',
  )
  const container = new MemoryContainer(root)
  container.load()
  return { root, container, file: path.join(root, 'longterm/l01_注入.md'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

/** 取出 frontmatter 块（首个 --- 与第二个 --- 之间） */
function frontmatterBlock(raw) {
  return raw.split(/\r?\n---\r?\n/)[0]
}

test('P0-2 负控：注入检测本身抓得住裸序列化（没有它，下面那条可能就是假绿）', () => {
  // 故意用"修之前的写法"造一份文件：如果检测器抓不住它，说明下面那条测的是空气。
  const naive = ['---', 'id: l01', 'layer: longterm', `summary: ${INJECT}`, '---', '', '正文'].join('\n')
  const block = frontmatterBlock(naive)
  assert.ok(/^id: daily-job\s*$/m.test(block), '负控失败：检测器抓不住注入 → 下面的测试不可信')
  assert.ok(/^layer: project\s*$/m.test(block), '负控失败：检测器抓不住注入 → 下面的测试不可信')
})

test('P0-2：多行 summary 不得注入 frontmatter 字段', () => {
  const { container, file, cleanup } = fixture()
  try {
    assert.equal(container.stampV12Fields('l01', { summary: INJECT }), true)

    const block = frontmatterBlock(fs.readFileSync(file, 'utf-8'))
    assert.ok(!/^id: daily-job\s*$/m.test(block), 'frontmatter 被注入：出现了 id: daily-job 行')
    assert.ok(!/^layer: project\s*$/m.test(block), 'frontmatter 被注入：出现了 layer: project 行')
  } finally {
    cleanup()
  }
})

test('P0-2：注入后重启必须能加载，且 id / layer 不变', () => {
  const { root, container, cleanup } = fixture()
  try {
    container.stampV12Fields('l01', { summary: INJECT })

    const again = new MemoryContainer(root)
    again.load() // 修之前这里会 fail-fast：索引与条目文件 id 不一致
    const fm = again.readEntry('l01')?.frontmatter
    assert.equal(fm.id, 'l01', '重启后解析出的 id 必须是 l01（不是 daily-job）')
    assert.equal(fm.layer, 'longterm', '重启后解析出的 layer 必须没被正文覆盖')
    assert.equal(fm.summary, INJECT, 'summary 必须逐字往返：换行不能被吃掉')
  } finally {
    cleanup()
  }
})

test('P0-2：带方括号、冒号、引号的值都要能逐字往返', () => {
  const { container, cleanup } = fixture()
  try {
    // `[a, b]` 在裸序列化下会被解析器当成数组（JSON.parse 兜底失败 → 逗号切分），
    // 冒号在裸值里无害、但引号会与解析器的去引号规则打架 —— 一并钉住。
    const nasty = '[a, b] 冒号: 值 "带引号" 与 \\反斜杠'
    assert.equal(container.stampV12Fields('l01', { summary: nasty }), true)
    const back = container.readEntry('l01')?.frontmatter
    assert.equal(back.summary, nasty)
  } finally {
    cleanup()
  }
})

test('P0-2：老文件的裸值仍能读（本次修复不改存量格式，零迁移）', () => {
  const { root, cleanup } = fixture()
  try {
    // fixture 写的就是裸值形态；再手工塞一份"引号形态"的老文件，两种都要能读。
    const handWritten = ['---', 'id: l02', 'layer: longterm', 'title: "[引号形态]"', 'summary: plain',
      'source: fixture', 'tags: [a, b]', 'priority: 50', 'updated: 2026-10-06', 'checksum: ""',
      'status: active', '---', '', '正文', ''].join('\n')
    fs.writeFileSync(path.join(root, 'longterm/l02_引号.md'), handWritten, 'utf-8')
    const idx = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
    idx.entries.push({ id: 'l02', layer: 'longterm', title: '[引号形态]', file: 'longterm/l02_引号.md', tags: ['a', 'b'], priority: 50, updated: '2026-10-06', summary: 'plain', status: 'active' })
    idx.entry_count = idx.entries.length
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx, null, 2) + '\n', 'utf-8')

    const c = new MemoryContainer(root)
    c.load()
    assert.equal(c.readEntry('l01')?.frontmatter.summary, '注入', '裸值形态必须仍能读')
    assert.equal(c.readEntry('l02')?.frontmatter.title, '[引号形态]', '引号形态必须解出原文（不带引号）')
    assert.deepEqual(c.readEntry('l02')?.frontmatter.tags, ['a', 'b'])
  } finally {
    cleanup()
  }
})
