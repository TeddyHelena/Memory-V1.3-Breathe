/**
 * checksum.test.mjs —— 条目正文完整性（V1.3-A · G3）
 *
 * 判据（施工单 G3）：
 *   · 写入即算：新写条目 `checksum` 非空且能验过
 *   · 内容补丁重算；**非内容写入（touch）⛔ 不许动 checksum** —— 否则篡改能被洗白
 *   · 绕过写入路径改盘 → **抽样/启动校验必须报出**，且**不拒绝启动**（C3）
 *   · 旧格式（`v3:`）与空值 ⇒ `unverifiable`：**不算通过也不算失败**，单独计数
 *   · 三个数必须一起报（⛔ 不许只报"不符 0"就把读数做好看）
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const { MemoryContainer } = await import(path.join(REPO, 'lib/container.js'))
const { computeChecksum, verifyChecksum } = await import(path.join(REPO, 'lib/checksum.js'))

function emptyLib() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g3-checksum-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', source_root: root,
    entry_count: 0, entries: [], hot_order: [], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n', 'utf-8')
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

function baseFm(id, extra = {}) {
  return {
    id, layer: 'longterm', title: id, source: '测试', tags: [], priority: 60,
    updated: '2026-10-09', checksum: '', summary: 's', ...extra,
  }
}

const fileOf = (root, id) => path.join(root, 'longterm', `${id}.md`)
const bodyOf = (root, id) => fs.readFileSync(fileOf(root, id), 'utf-8')

// ── 纯函数级 ───────────────────────────────────────────────────────

test('checksum：算法口径统一（前后 trim 一致），v4 前缀可识别，篡改能验出来', () => {
  const c = computeChecksum('正文\n')
  assert.equal(c, computeChecksum('  正文  '), '两边都 trim ⇒ 同一条正文必须算出同一个值')
  assert.match(c, /^v4:[0-9a-f]{16}$/, 'v4: 前缀 + 16 位十六进制')
  assert.equal(verifyChecksum(c, '正文'), 'ok')
  assert.equal(verifyChecksum(c, '正文被改了'), 'mismatch')
  assert.equal(verifyChecksum('v3:deadbeef', '正文'), 'unverifiable', '旧格式 ⇒ 不可验证（不算通过）')
  assert.equal(verifyChecksum('', '正文'), 'unverifiable', '空值 ⇒ 不可验证（也不算通过）')
})

// ── 写入即算 ───────────────────────────────────────────────────────

test('G3：新写条目 checksum 非空且立刻验得过（写入即算）', () => {
  const { root, cleanup } = emptyLib()
  try {
    const c = new MemoryContainer(root)
    c.load()
    c.addEntryFile({ id: 'l01', layer: 'longterm', frontmatter: baseFm('l01'), content: '第一条正文' })
    c.saveIndex()

    const fm = bodyOf(root, 'l01')
    const recorded = /^checksum: "?(v4:[0-9a-f]{16})"?$/m.exec(fm)
    assert.ok(recorded, `写入必须算出 v4 校验和，实际：${fm.split('\n').find((l) => l.startsWith('checksum'))}`)

    const c2 = new MemoryContainer(root)
    c2.load({ verify: true })
    const s = c2.checksumStatus()
    assert.equal(s.mismatch.length, 0, '刚写完不该有不符')
    assert.equal(s.verified, 1, '刚写完的条目必须**验得过**（而不是"不可验证"）')
  } finally { cleanup() }
})

test('G3：内容补丁 ⇒ 重算（新值能验过；不置空、不留旧值）', () => {
  const { root, cleanup } = emptyLib()
  try {
    const c = new MemoryContainer(root)
    c.load()
    c.addEntryFile({ id: 'l01', layer: 'longterm', frontmatter: baseFm('l01'), content: '原始正文' })
    c.saveIndex()
    const before = /^checksum: "?(v4:[0-9a-f]{16})"?$/m.exec(bodyOf(root, 'l01'))[1]

    c.updateEntry('l01', { content: '改过的正文' })
    c.saveIndex()
    const after = /^checksum: "?(v4:[0-9a-f]{16})"?$/m.exec(bodyOf(root, 'l01'))[1]
    assert.notEqual(before, after, '正文变了 ⇒ 校验和必须跟着变')
    assert.equal(verifyChecksum(after, '改过的正文'), 'ok', '新值必须对得上新正文')
  } finally { cleanup() }
})

// ── 最要紧的一条：touch 不许洗白 ───────────────────────────────────

test('G3：⛔ 篡改后 touch（stampV12Fields）不许把校验和洗白 —— 证据必须留得住', () => {
  const { root, cleanup } = emptyLib()
  try {
    const c = new MemoryContainer(root)
    c.load()
    c.addEntryFile({ id: 'l01', layer: 'longterm', frontmatter: baseFm('l01'), content: '原始正文' })
    c.saveIndex()

    // 绕过写入路径直接改盘
    const file = fileOf(root, 'l01')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace('原始正文', '被人改过的正文'), 'utf-8')
    const c2 = new MemoryContainer(root)
    c2.load({ verify: true })
    assert.equal(c2.checksumStatus().mismatch.length, 1, '先确认篡改被看见')

    // 路由 touch：只写 V1.2 字段，**不许碰 checksum**
    const c3 = new MemoryContainer(root)
    c3.load()
    c3.stampV12Fields('l01', { last_accessed: new Date().toISOString(), access_count: 1 }, { saveIndex: false })
    const recorded = /^checksum: "?(v4:[0-9a-f]{16})"?$/m.exec(bodyOf(root, 'l01'))[1]
    assert.equal(verifyChecksum(recorded, '被人改过的正文'), 'mismatch', 'touch 之后仍必须是不符 —— 洗白就失去证据价值')

    const c4 = new MemoryContainer(root)
    c4.load({ verify: true })
    assert.equal(c4.checksumStatus().mismatch.length, 1, 'touch 不许把不符变成通过')
  } finally { cleanup() }
})

// ── 只报不拦 + 读数分开 ────────────────────────────────────────────

test('G3：篡改不许拦启动（C3），且三个读数一起报、不可验证单独计', () => {
  const { root, cleanup } = emptyLib()
  try {
    const c = new MemoryContainer(root)
    c.load()
    c.addEntryFile({ id: 'l01', layer: 'longterm', frontmatter: baseFm('l01'), content: 'A 正文' })
    c.addEntryFile({ id: 'l02', layer: 'longterm', frontmatter: baseFm('l02'), content: 'B 正文' })
    c.saveIndex()

    // l01：绕过写入路径改盘 ⇒ mismatch
    const f = fileOf(root, 'l01')
    fs.writeFileSync(f, fs.readFileSync(f, 'utf-8').replace('A 正文', 'A 正文（被改）'), 'utf-8')
    // l02：把 checksum 换成旧格式（模拟 v3 时代的存量文件）⇒ unverifiable
    const f2 = fileOf(root, 'l02')
    fs.writeFileSync(f2, fs.readFileSync(f2, 'utf-8').replace(/^checksum: .*$/m, 'checksum: "v3:deadbeefdeadbeef"'), 'utf-8')

    const c2 = new MemoryContainer(root)
    assert.doesNotThrow(() => c2.load({ verify: true }), '验不过不许拦启动（容器不能被自己的校验写死）')
    const s = c2.checksumStatus()
    assert.equal(s.mismatch.length, 1, '改过的那条要报')
    assert.ok(s.mismatch[0].startsWith('l01'), '要报出是哪一条')
    assert.equal(s.unverifiable, 1, 'v3 旧格式单独计 —— ⛔ 不许混进通过或失败')
    assert.equal(s.verified, 0)
  } finally { cleanup() }
})

test('G3：新建条目时**调用方给的 checksum 不作数**（容器按实际写入的正文重算）', () => {
  const { root, cleanup } = emptyLib()
  try {
    const c = new MemoryContainer(root)
    c.load()
    // 故意给一个"描述别的内容"的校验和 —— 它必然是错的，不许原样落盘
    c.addEntryFile({
      id: 'l01', layer: 'longterm',
      frontmatter: baseFm('l01', { checksum: computeChecksum('这段内容根本不在文件里') }),
      content: '真正文',
    })
    c.saveIndex()
    const recorded = /^checksum: "?(v4:[0-9a-f]{16})"?$/m.exec(bodyOf(root, 'l01'))[1]
    assert.equal(verifyChecksum(recorded, '真正文'), 'ok', '落盘的必须是对得上真正文的值')
    assert.notEqual(recorded, computeChecksum('这段内容根本不在文件里'), '⛔ 不许把调用方给的旧值原样落盘')
  } finally { cleanup() }
})

test('G3：零额外 I/O —— 校验复用启动那一趟读盘（verify:false 快档不做校验）', () => {
  const { root, cleanup } = emptyLib()
  try {
    const c = new MemoryContainer(root)
    c.load()
    c.addEntryFile({ id: 'l01', layer: 'longterm', frontmatter: baseFm('l01'), content: 'A' })
    c.saveIndex()
    const f = fileOf(root, 'l01')
    fs.writeFileSync(f, fs.readFileSync(f, 'utf-8').replace('A', 'B'), 'utf-8')

    const quick = new MemoryContainer(root)
    quick.load({ verify: false })   // 写事务快档：不读文件 ⇒ 也不该报校验结论
    assert.equal(quick.checksumStatus().verified, 0)
    assert.equal(quick.checksumStatus().mismatch.length, 0)
    assert.equal(quick.checksumStatus().unverifiable, 0, '快档不读文件 ⇒ 三个数都该是 0（没验就是没验，不许假装验过）')
  } finally { cleanup() }
})
