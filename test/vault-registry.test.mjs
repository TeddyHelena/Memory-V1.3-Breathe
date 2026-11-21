import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadVaultRegistry, parseRegistryMarkdown, scoreRegistry } from '../lib/vault-registry.js'

// ════════════════════════════════════════════════════════════
// 登记表解析
// ════════════════════════════════════════════════════════════

const SAMPLE = `# 库登记表

> 说明行，不该被认成条目。

| id | 路径 | 字符 | tags | 一句话 |
|---|---|---|---|---|
| \`m-pg-01\` | 02_方法论/人格图谱框架/0_框架总览.md | 2,667 | \`methodology/framework\` | 人格图谱的五件套总览 |
| \`i-01\` | 01_身份与设定/01_身份设定.md | 1,033 | \`identity/method\` | 名字：Helena杨瑾 |

## 二、别的段落

| 不是条目 | 没有md后缀 | |
`

test('解析：认得条目行，跳过表头/分隔行/说明', () => {
  const rows = parseRegistryMarkdown(SAMPLE)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((r) => r.id), ['m-pg-01', 'i-01'])
})

test('解析：反引号可省、千分位逗号能读、tags 去反引号', () => {
  const rows = parseRegistryMarkdown(SAMPLE)
  assert.equal(rows[0].size, 2667)
  assert.equal(rows[0].tags, 'methodology/framework')
  assert.equal(rows[1].size, 1033)
})

test('解析：没有 .md 后缀的行不认（防把普通表格当条目）', () => {
  const rows = parseRegistryMarkdown('| x-01 | 某个不是文件的东西 | 100 | a/b | 备注 |')
  assert.deepEqual(rows, [])
})

test('解析：空文本 → 空数组，不抛', () => {
  assert.deepEqual(parseRegistryMarkdown(''), [])
})

// ════════════════════════════════════════════════════════════
// 读表（含副作用边界）
// ════════════════════════════════════════════════════════════

test('读表：文件不存在时返回空 + problem，不抛', () => {
  const r = loadVaultRegistry('/nonexistent/表.md', '/tmp')
  assert.deepEqual(r.entries, [])
  assert.match(r.problem ?? '', /不存在/)
})

test('读表：补出的 abs 是 vaultRoot 下的路径', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-reg-'))
  try {
    const f = path.join(dir, '表.md')
    fs.writeFileSync(f, SAMPLE)
    const r = loadVaultRegistry(f, dir)
    assert.equal(r.entries.length, 2)
    assert.equal(r.entries[0].abs, `${dir}/02_方法论/人格图谱框架/0_框架总览.md`)
    assert.equal(r.problem, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('读表：vaultRoot 末尾有斜杠时不产生双斜杠', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-reg2-'))
  try {
    const f = path.join(dir, '表.md')
    fs.writeFileSync(f, SAMPLE)
    const r = loadVaultRegistry(f, dir + '/')
    assert.equal(r.entries[0].abs.includes('//'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ════════════════════════════════════════════════════════════
// 打分
// ════════════════════════════════════════════════════════════

const E = [
  { id: 'm-pg-01', path: 'a.md', size: 0, tags: 'methodology/framework', note: '人格图谱的五件套总览', abs: '' },
  { id: 'o-cad-01', path: 'b.md', size: 0, tags: 'ops/method', note: 'CAD 出图与三维建模', abs: '' },
  { id: 'i-01', path: 'c.md', size: 0, tags: 'identity/method', note: '取名 Helena 杨瑾', abs: '' },
]

test('打分：命中 note 的条目排前', () => {
  const hits = scoreRegistry(E, 'CAD 建模', 3)
  assert.equal(hits[0].id, 'o-cad-01')
})

test('打分：命中 tags 也算（按两维度检索是主要用法）', () => {
  // 只有 m-pg-01 带 methodology 域；i-01 是 identity —— 按域过滤应当只回一条
  const hits = scoreRegistry(E, 'methodology', 5)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].id, 'm-pg-01')
})

test('打分：同一域多条时全回（identity 域有 1 条）', () => {
  const hits = scoreRegistry(E, 'identity', 5)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].id, 'i-01')
})

test('打分：无命中 → 空数组', () => {
  assert.deepEqual(scoreRegistry(E, 'zzz不存在zzz', 5), [])
})

test('打分：空查询 → 空数组（不返回全部）', () => {
  assert.deepEqual(scoreRegistry(E, '   ', 5), [])
})

test('打分：topK 生效', () => {
  const hits = scoreRegistry(E, 'method', 2)
  assert.ok(hits.length <= 2)
})

// ════════════════════════════════════════════════════════════
// 🔴 回归：合并结果必须是 lossless JSON（宿主会当场拒收）
// ════════════════════════════════════════════════════════════

/**
 * 这条锁的是一个**实测踩到的坑**（2026-09-30）：
 *   合并容器命中与库命中时，若给容器条目补一个 `path: undefined`，
 *   宿主返回 `tool returned invalid output: value is not lossless JSON`，**工具直接失败**。
 *
 * 教训：`{ ...obj, path: undefined }` 会**留下这个键**（值是 undefined），
 *   而不是像 `delete` 那样抹掉它。跨工具边界传对象时，这两个不是一回事。
 */
test('🔴 回归：合并结果不得含 undefined（否则宿主拒收）', () => {
  const containerHits = [
    { id: 'l04', title: '决策史', score: 2.1, snippet: '…' },
  ]
  const vaultHits = [
    { id: 'o-cad-01', title: 'CAD 出图', score: 1.9, snippet: '…', where: 'vault', path: 'a/b.md' },
  ]
  // 复刻 index.ts 里的合并写法
  const merged = [
    ...containerHits.map((h) => ({ ...h, where: 'container' })),
    ...vaultHits,
  ].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))

  // 断言 1：没有任何值为 undefined 的键
  for (const hit of merged) {
    for (const [k, v] of Object.entries(hit)) {
      assert.notEqual(v, undefined, `${hit.id} 的字段 ${k} 是 undefined —— 会让宿主拒收`)
    }
  }
  // 断言 2：JSON 往返无损（undefined 会被 JSON.stringify 丢掉，往返就不等了）
  assert.deepEqual(JSON.parse(JSON.stringify(merged)), merged)
})

// ════════════════════════════════════════════════════════════
// 🔴 回归：vault 根靠**上溯找**，不能假设"containerRoot 的上一级"
// ════════════════════════════════════════════════════════════

/**
 * 这条锁的是一个**实测踩到的坑**（2026-09-30）：
 *   实配是 `<vault>/00_记忆系统/dsh-memory-container` —— vault 在**上两级**。
 *   原来写 `resolve(containerRoot, '..')` 会算到 `<vault>/00_记忆系统`，
 *   登记表找不到 → 静默空集 → **检索一条库命中都没有，而且不报错**。
 *
 * 修法：从 containerRoot 逐级上溯，找到含登记表的那个目录才算 vault 根。
 */
test('🔴 回归：vault 根在上两级时也能找到（不能假设只上一级）', () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-deep-'))
  try {
    // 造出 <vault>/00_记忆系统/dsh-memory-container 的层级
    const deep = path.join(vault, '00_记忆系统', 'dsh-memory-container')
    fs.mkdirSync(deep, { recursive: true })
    fs.mkdirSync(path.join(vault, '_index'), { recursive: true })
    fs.writeFileSync(path.join(vault, '_index', '库登记表.md'), SAMPLE)

    const registryFile = '_index/库登记表.md'
    // 复刻 index.ts 的 findVaultRoot
    let dir = path.resolve(deep)
    let found = null
    for (let i = 0; i < 4; i++) {
      const parent = path.resolve(dir, '..')
      if (fs.existsSync(path.resolve(parent, registryFile))) { found = parent; break }
      if (parent === dir) break
      dir = parent
    }
    assert.equal(found, vault, '上溯应当找到 vault 根')
    assert.equal(loadVaultRegistry(path.resolve(found, registryFile), found).entries.length, 2)
  } finally {
    fs.rmSync(vault, { recursive: true, force: true })
  }
})

test('上溯：登记表在上一级时也找得到（两种层级都兼容）', () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-shallow-'))
  try {
    const container = path.join(vault, 'container')
    fs.mkdirSync(container, { recursive: true })
    fs.writeFileSync(path.join(vault, '表.md'), SAMPLE)
    const registryFile = '表.md'
    let dir = path.resolve(container)
    let found = null
    for (let i = 0; i < 4; i++) {
      const parent = path.resolve(dir, '..')
      if (fs.existsSync(path.resolve(parent, registryFile))) { found = parent; break }
      if (parent === dir) break
      dir = parent
    }
    assert.equal(found, vault)
  } finally {
    fs.rmSync(vault, { recursive: true, force: true })
  }
})

// ════════════════════════════════════════════════════════════
// 🔴 回归：路径校验的两种形状（两次静默丢行换来的）
// ════════════════════════════════════════════════════════════

/**
 * 这条锁的是**同一天踩两次**的坑（2026-09-30），两次都**静默丢行、不报错**：
 *   ① 只认 `\.md$` → 档案按组登记的路径以「（N 篇）」收尾 → 12 条整批被丢；
 *   ② 改成「含 / 且不含空格」→ 根目录的 `README_知识库索引.md`（不含 /）
 *      与带空格的组路径又被误杀。
 * 最终口径：**以 .md 结尾，或含 /**，二者满足其一。
 */
test('🔴 回归：根目录的 .md（不含 /）要认', () => {
  const rows = parseRegistryMarkdown('| `r-root-01` | README_知识库索引.md | 2,608 | `research/method` | 库索引 |')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, 'r-root-01')
})

test('🔴 回归：按组登记的档案路径（不以 .md 结尾、含 /）要认', () => {
  const rows = parseRegistryMarkdown(
    '| `a-tr-202609` | 06_对话档案/transcripts/2026-09·42篇 | 8,188,582 | `project/transcript` | 2026-09 对话记录 42 篇；主题：缓存命中率下降 |',
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, 'a-tr-202609')
  assert.equal(rows[0].size, 8188582)
})

test('两种形状混在同一张表里都要能解析（真实表的形态）', () => {
  const rows = parseRegistryMarkdown(
    '| `i-01` | 01_身份与设定/01_身份设定.md | 1,033 | `identity/method` | 名字 |\n' +
      '| `r-root-01` | README_知识库索引.md | 2,608 | `research/method` | 索引 |\n' +
      '| `a-ar-01` | 99_归档/ | 17,898 | `ops/index` | 历史归档 |',
  )
  assert.deepEqual(rows.map((r) => r.id), ['i-01', 'r-root-01', 'a-ar-01'])
})

test('挡得住普通表格（既不以 .md 结尾、也不含 /）', () => {
  assert.deepEqual(parseRegistryMarkdown('| 不是条目 | 随便什么 | 100 | a/b | 备注 |'), [])
})
