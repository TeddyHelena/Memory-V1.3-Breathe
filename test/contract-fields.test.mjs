/**
 * contract-fields.test.mjs —— 双真源字段契约（V1.3-A · G1）
 *
 * 对应施工单 G1 的判据：
 *   J1 单一判据可指认（消费方共用同一处实现，⛔ 不许各写一份）
 *   J2 删索引字段 → 判漂移并出现在出口；恢复后消失
 *   J4 V1.0 旧容器加载不报错，且被识别为"旧条目"而不是"损坏"
 *   J5 新增字段未在注册表登记 → 测试必须**红**（这是防未来漂移的那道闸）
 *
 * 另加两条本版实测踩出来的回归：
 *   · 解析器补的默认值**不许**被当成"文件里有"（否则造假漂移 + 掩盖真漂移）
 *   · 数据缺口与真漂移**必须分开报**（混在一起报就没人看得懂）
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const SRC = path.join(REPO, 'src')

const { MemoryContainer } = await import(path.join(REPO, 'lib/container.js'))
const { FIELD_REGISTRY, MIRROR_FIELD_NAMES, INDEX_ONLY_FIELDS, diffEntryFields, listFallbackFields, REAL_DRIFT_KINDS } =
  await import(path.join(REPO, 'lib/contract/fields.js'))

/** 造一个最小容器（一条 longterm 条目 + 一份索引），返回 { root, cleanup } */
function makeLibrary({ fileFm, indexEntry }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-fields-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.writeFileSync(path.join(root, 'longterm', 'l01.md'), `---\n${fileFm}\n---\n\n正文\n`, 'utf-8')
  fs.writeFileSync(
    path.join(root, 'index.json'),
    JSON.stringify({
      schema: 'harness-memory-container/v1',
      generated_at: '',
      source_root: root,
      entry_count: 1,
      entries: [{ file: 'longterm/l01.md', ...indexEntry }],
      hot_order: [],
      archive_index: {},
      longterm_tags: {},
    }, null, 2) + '\n',
    'utf-8',
  )
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

const BASE_FILE_FM = [
  'id: "l01"', 'layer: "longterm"', 'title: "x"', 'tags: ["a"]',
  'priority: 50', 'updated: "2026-10-09"', 'summary: "x"', 'status: "active"', 'scope: "global"', 'source: "测试"',
].join('\n')

const BASE_INDEX = {
  id: 'l01', layer: 'longterm', title: 'x', tags: ['a'], priority: 50,
  updated: '2026-10-09', summary: 'x', status: 'active', scope: 'global', source: '测试',
}

// ── J1 · 单一判据 ──────────────────────────────────────────────────

test('J1：漂移判据只有一处实现，各消费方都从它取（⛔ 不许各写一份字段表）', () => {
  // ① 注册表自己不许出现重复字段名（写重了后面所有计数都会翻倍且看不出来）
  const names = FIELD_REGISTRY.map((f) => f.name)
  assert.equal(new Set(names).size, names.length, `注册表里有重复字段名：${names.filter((n, i) => names.indexOf(n) !== i)}`)

  // ② 四个消费方都必须 import 契约模块（文本级检查：比"我读过代码"硬）
  const consumers = [
    'container.ts',
    'api.ts',
    path.join('..', 'scripts', 'drift-audit.mjs'),
    path.join('..', 'scripts', 'repair-index-projection.mjs'),
  ]
  for (const rel of consumers) {
    const abs = rel.startsWith('..') ? path.join(SRC, rel) : path.join(SRC, rel)
    const text = fs.readFileSync(abs, 'utf-8')
    assert.match(text, /contract\/fields\.js'/, `${rel} 没有从 contract/fields.js 取判据`)
  }

  // ③ 反例守卫：`/list` 那段"硬编码两个字段名"的老写法不许复活
  const api = fs.readFileSync(path.join(SRC, 'api.ts'), 'utf-8')
  assert.doesNotMatch(api, /e\.scope === undefined \|\| e\.status === undefined/, '/list 又硬编码了字段名')
})

// ── J2 · 删字段 → 报漂移；恢复 → 消失 ──────────────────────────────

test('J2：索引里删掉一个镜像字段 → 判为漂移；补回 → 漂移消失', () => {
  const { root, cleanup } = makeLibrary({
    fileFm: `${BASE_FILE_FM}\ndecay_type: "recent"`,
    indexEntry: { ...BASE_INDEX },   // 索引里**没有** decay_type
  })
  try {
    const c = new MemoryContainer(root)
    c.load({ verify: true })
    const drift = c.getProjectionDrift()
    assert.ok(drift.some((d) => d.startsWith('l01.decay_type')), `应报 l01.decay_type 漂移，实际 ${JSON.stringify(drift)}`)

    // 补回索引字段（索引 = 文件的镜像）→ 必须归零
    const idxPath = path.join(root, 'index.json')
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf-8'))
    idx.entries[0].decay_type = 'recent'
    fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2) + '\n')

    const c2 = new MemoryContainer(root)
    c2.load({ verify: true })
    assert.deepEqual(c2.getProjectionDrift(), [], '补回后不许再报漂移')
  } finally { cleanup() }
})

// ── 回归①：解析器补的默认值不许被当成"文件里有" ────────────────────

test('回归：文件没写 scope（解析器会补 global）—— ⛔ 不许报成漂移，只要两边都没写就一致', () => {
  const { root, cleanup } = makeLibrary({
    // ⚠️ 文件里**故意不写** scope；parseFrontmatter 会补 'global'
    fileFm: BASE_FILE_FM.split('\n').filter((l) => !l.startsWith('scope:')).join('\n'),
    indexEntry: { ...BASE_INDEX, scope: undefined },   // 索引也没写
  })
  try {
    const c = new MemoryContainer(root)
    c.load({ verify: true })
    // 这条正是 S1 那条负控测试抓出来的形态：拿"补过默认的视图"对账 → 假漂移。
    assert.deepEqual(c.getProjectionDrift(), [], '两边都没写 = 一致；解析器补的默认值不算"文件里有"')

    // 反向：文件**真写了** scope、索引没有 ⇒ 这才是漂移（不能被默认值掩盖掉）
    const idxPath = path.join(root, 'index.json')
    const idx = JSON.parse(fs.readFileSync(idxPath, 'utf-8'))
    idx.entries[0].scope = undefined
    fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2) + '\n')
    fs.writeFileSync(path.join(root, 'longterm', 'l01.md'), `---\n${BASE_FILE_FM}\n---\n\n正文\n`, 'utf-8')

    const c2 = new MemoryContainer(root)
    c2.load({ verify: true })
    assert.ok(c2.getProjectionDrift().some((d) => d.startsWith('l01.scope')), '文件真写了 scope 而索引没有 = 真漂移，必须报')
  } finally { cleanup() }
})

// ── 回归②：数据缺口与真漂移必须分开 ───────────────────────────────

test('回归：两侧都缺 = 数据缺口（data_missing），不是漂移（projection_drift）', () => {
  const { root, cleanup } = makeLibrary({
    fileFm: BASE_FILE_FM,                          // 文件没有 decay_type
    indexEntry: { ...BASE_INDEX },                 // 索引也没有
  })
  try {
    const c = new MemoryContainer(root)
    c.load({ verify: true })
    assert.deepEqual(c.getProjectionDrift(), [], '两侧都缺不许算漂移')
    assert.ok(c.getDataMissing().some((d) => d.startsWith('l01.decay_type')), 'decay_type 两侧都缺 ⇒ 必须进数据缺口')
  } finally { cleanup() }
})

// ── 回归③：登记默认值 ⇒ 索引有、文件没有，也算一致 ─────────────────

test('回归：索引写了登记默认值（status=active）而文件没写 —— 不算漂移，也不算缺口', () => {
  const { root, cleanup } = makeLibrary({
    fileFm: BASE_FILE_FM.split('\n').filter((l) => !l.startsWith('status:')).join('\n'),
    indexEntry: { ...BASE_INDEX },   // 索引里 status='active'（登记默认）
  })
  try {
    const c = new MemoryContainer(root)
    c.load({ verify: true })
    assert.deepEqual(c.getProjectionDrift(), [], '索引值等于登记默认值 ⇒ 合法派生，不是漂移')
    assert.ok(!c.getDataMissing().some((d) => d.startsWith('l01.status')), '有登记默认 ⇒ status 不算缺口')
    assert.ok(!c.getDataMissing().some((d) => d.startsWith('l01.scope')), '有登记默认 ⇒ scope 不算缺口')
  } finally { cleanup() }
})

// ── 追刀：新写条目不许造出投影漂移（2026-10-09 实测到的真 bug）────────

test('G1 追刀：新写条目按注册表一次补齐镜像字段 —— ⛔ 不许造出投影漂移', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g1-addentry-'))
  try {
    fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
    fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
      schema: 'harness-memory-container/v1', generated_at: '', source_root: root,
      entry_count: 0, entries: [], hot_order: [], archive_index: {}, longterm_tags: {},
    }, null, 2) + '\n', 'utf-8')

    const c = new MemoryContainer(root)
    c.load()
    // 写**全字段**的条目：凡注册表标了 mirror 的都必须进索引
    c.addEntryFile({
      id: 'l01', layer: 'longterm', content: '新写一条',
      frontmatter: {
        id: 'l01', layer: 'longterm', title: '新条', source: 'memory 2.0 写入（remember）',
        tags: ['t'], priority: 60, updated: '2026-10-09', checksum: '', summary: 's',
        scope: 'global', decay_type: 'recent', last_accessed: '2026-10-09T00:00:00.000Z',
        access_count: 0, lifecycle: 'active', operator: 'model', operation: 'remember', memory_type: 'world',
      },
    })
    c.saveIndex()

    const c2 = new MemoryContainer(root)
    c2.load({ verify: true })
    // ⚠️ 这条是**实测 bug 的守门员**：修前 `addEntryFile` 的手写清单漏了 `source`，
    //    于是每写一条新记忆就造一处索引陈旧（文件有、索引没有），而旧的 8 字段投影表看不见它
    //    —— 梯子（drift-ladder）@2000 一跑就是 **24 处投影不符**，修后 0。
    assert.deepEqual(c2.getProjectionDrift(), [], '新写条目不许造出任何投影漂移')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

// ── J5 · 新增字段没登记 → 必须红 ───────────────────────────────────

test('J5：新增一个字段却没在注册表登记 → 这条测试必须红', () => {
  const types = fs.readFileSync(path.join(SRC, 'types.ts'), 'utf-8')

  const iface = (name) => {
    const m = types.match(new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`))
    assert.ok(m, `找不到 interface ${name}`)
    return [...m[1].matchAll(/^ {2}([a-z_][a-zA-Z0-9_]*)\??:/gm)].map((x) => x[1])
  }

  const frontmatterFields = iface('EntryFrontmatter')
  const indexFields = iface('ContainerEntry')
  const registered = new Set(FIELD_REGISTRY.map((f) => f.name))

  // ① EntryFrontmatter 里每个字段都必须在注册表里（漏登记 ⇒ 红）
  const unregistered = frontmatterFields.filter((f) => !registered.has(f))
  assert.deepEqual(unregistered, [], `这些 frontmatter 字段没进注册表：${unregistered} —— 去 src/contract/fields.ts 登记`)

  // ② 注册表标了 mirror 的字段，索引类型里必须真的有（否则"镜像"是假的）
  const indexSet = new Set(indexFields)
  const fakeMirror = MIRROR_FIELD_NAMES.filter((f) => !indexSet.has(f))
  assert.deepEqual(fakeMirror, [], `这些字段登记为 mirror，但 ContainerEntry 里没有：${fakeMirror}`)

  // ③ 索引类型里除"索引独有"外，每个字段都得在注册表里（索引偷偷多带字段也要红）
  const unknownIndexFields = indexFields.filter((f) => !registered.has(f) && !INDEX_ONLY_FIELDS.includes(f))
  assert.deepEqual(unknownIndexFields, [], `索引里这些字段注册表不认识：${unknownIndexFields}`)
})

// ── 判据本身的行为（纯函数级）──────────────────────────────────────

test('判据行为：index-stale / index-extra / value-mismatch / both-missing 四类分得开', () => {
  const spec = { title: 'a' }
  assert.equal(diffEntryFields('x', {}, spec)[0].kind, 'index-stale', '文件有、索引没有 ⇒ index-stale')

  const extra = diffEntryFields('x', { access_count: 5 }, {})
  assert.equal(extra.find((d) => d.field === 'access_count').kind, 'index-extra', '索引有、文件没有（非登记默认）⇒ index-extra')

  assert.equal(diffEntryFields('x', { title: 'b' }, { title: 'a' })[0].kind, 'value-mismatch', '两侧不一致 ⇒ value-mismatch')

  const missing = diffEntryFields('x', {}, {})
  assert.equal(missing.find((d) => d.field === 'decay_type').kind, 'both-missing', '两侧都缺 ⇒ both-missing')

  // 三档分开：真漂移 / 可回填缺口 / 不可重建遗留（各有各的动作，混一起就没人看得懂）
  const allKinds = [...diffEntryFields('x', {}, { title: 'a' }), ...diffEntryFields('x', {}, {})]
  const n = (k) => allKinds.filter((d) => d.kind === k).length
  assert.equal(n('index-stale') + n('index-extra') + n('value-mismatch'), 1, '真漂移只数三类')
  assert.equal(n('both-missing'), 4, '缺口只数登记为 gap 的字段（decay_type / last_accessed = 2 × 2 次）')
  assert.equal(n('legacy-missing'), 4, '不可重建的单独计数（source / summary = 2 × 2 次）')
  assert.equal(allKinds.length, 9, '三档相加应等于全部条目 —— 一个都不许漏')
})

test('回退判据：只有"必须回退"的字段缺了才回退，且判据来自注册表（不读文件）', () => {
  assert.deepEqual(listFallbackFields({ scope: 'global', status: 'active' }), [], '都齐 ⇒ 不回退')
  assert.deepEqual(listFallbackFields({ status: 'active' }), ['scope'], '缺 scope ⇒ 回退（安全边界）')
  assert.deepEqual(listFallbackFields({ scope: 'global' }), ['status'], '缺 status ⇒ 回退（状态标签）')
  assert.deepEqual(listFallbackFields({ scope: 'project' }), ['scope_id', 'status'], 'scope=project 时 scope_id 才有意义，缺它要回退')
  // ⛔ 这两条是防"O(n) 读盘又回来"的守卫：常年缺席的可选字段**不许**触发逐条读盘
  assert.deepEqual(listFallbackFields({ scope: 'global', status: 'active', valid_to: undefined, expires: undefined }), [],
    'valid_to / expires 常年缺席 ⇒ 不许触发回退')
  assert.deepEqual(listFallbackFields({ scope: 'global', status: 'active', decay_type: undefined }), [],
    'decay_type 缺失由加载期判据抓 ⇒ 不许触发回退')
})

// ── J4 · 旧容器兼容 ────────────────────────────────────────────────

test('J4：旧条目（无 V1.2 五字段）加载不报错，被识别为"数据缺口"而非"损坏/漂移"', () => {
  const legacyFm = ['id: "l01"', 'layer: "longterm"', 'title: "旧条目"', 'tags: []', 'priority: 50', 'summary: "老"'].join('\n')
  const { root, cleanup } = makeLibrary({
    fileFm: legacyFm,
    indexEntry: { id: 'l01', layer: 'longterm', title: '旧条目', tags: [], priority: 50, summary: '老' },
  })
  try {
    const c = new MemoryContainer(root)
    assert.doesNotThrow(() => c.load({ verify: true }), '旧容器必须能加载（C4：不许借契约收紧既有容器的合法性）')
    assert.deepEqual(c.getProjectionDrift(), [], '旧条目不是漂移')
    const missing = c.getDataMissing()
    assert.ok(missing.some((d) => d.startsWith('l01.decay_type')), '应被识别为数据缺口')
    assert.ok(REAL_DRIFT_KINDS.every((k) => typeof k === 'string'))
  } finally { cleanup() }
})
