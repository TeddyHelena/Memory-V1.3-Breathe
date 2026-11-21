/**
 * assert-backfill.test.mjs —— 「断言回填」门（V1.3-A · G4）
 *
 * 判据（施工单 G4）：
 *   · **阳性对照**：三类坏样本（死指针 / 死 id / 作废未标注）**必须报红**
 *   · 喂"已处置"样本 → **退出 0**
 *   · **改尺子要证明尺子还准**：Audit 那轮修过的抽取器缺陷形态（`.md` 裸基名、
 *     `[VERIFICATION.md`、`详见《…`、破折号切断）**不许**再被报成指空 ——
 *     这条守的是"别让第四份手写抽取器复活"（我第一版自写的抽取器在这批形态上吐了 229 处假阳）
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
const GATE = path.join(REPO, 'scripts', 'assert-backfill-audit.mjs')

/** 造一个最小"库"：docs/ + 容器（一条真条目 + 一条 pending） */
function makeLib() {
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'g4-lib-'))
  fs.mkdirSync(path.join(lib, 'docs'), { recursive: true })
  const cont = path.join(lib, 'dsh-memory-container')
  fs.mkdirSync(cont, { recursive: true })
  fs.writeFileSync(path.join(cont, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', source_root: cont,
    entry_count: 1, entries: [{ id: 'l70', layer: 'longterm', title: '真条目', file: 'longterm/l70.md', tags: [], priority: 60, updated: '2026-10-09', summary: 's' }],
    hot_order: [], archive_index: {}, longterm_tags: {},
  }, null, 2) + '\n', 'utf-8')
  fs.mkdirSync(path.join(cont, 'longterm'), { recursive: true })
  fs.writeFileSync(path.join(cont, 'longterm', 'l70.md'),
    '---\nid: "l70"\nlayer: "longterm"\ntitle: "真条目"\ntags: []\npriority: 60\nupdated: "2026-10-09"\nsummary: "s"\n---\n\n正文\n', 'utf-8')
  return { lib, docs: path.join(lib, 'docs'), cleanup: () => fs.rmSync(lib, { recursive: true, force: true }) }
}

function runGate(docs, container, extra = []) {
  try {
    const out = execFileSync('node', [GATE, '--docs', path.dirname(docs), '--container', container, '--all', ...extra],
      { encoding: 'utf-8', cwd: REPO })
    return { code: 0, out, err: '' }
  } catch (err) {
    // ⚠️ stdout / stderr **分开放**：--json 契约是"stdout 只有 JSON，人话走 stderr"。
    //    拼在一起就会逼调用方去解析人话——Audit 那轮正是这么取到了报告另一侧的数。
    return { code: err.status ?? -1, out: String(err.stdout ?? ''), err: String(err.stderr ?? '') }
  }
}

const readJsonOut = (r) => JSON.parse(r.out)

// ── 阳性对照：三类坏样本 ────────────────────────────────────────────

test('G4 阳性对照：死指针 / 死 id / 作废未标注 —— 三类必须全报红', () => {
  const { lib, docs, cleanup } = makeLib()
  try {
    fs.writeFileSync(path.join(docs, '坏样本.md'), [
      '# 坏样本',
      '',
      '见 `根本不存在的报告_99999999.md`。',      // ① 死指针
      '',
      '旧结论见 `l99`。',                          // ② 死 id（容器里只有 l70）
      '',
      '本条口径已作废。',                          // ③ 作废但无 时间/版本/替代物
    ].join('\n'), 'utf-8')

    const r = runGate(docs, path.join(lib, 'dsh-memory-container'), ['--json'])
    assert.equal(r.code, 2, '有坏样本必须非零退出')
    const rep = readJsonOut(r)
    assert.ok(rep.pointer.ran && rep.pointer.bad > 0, `① 死指针必须报出，实际 bad=${rep.pointer.bad}`)
    assert.equal(rep.deadIds.length, 1, '② 死 id 必须报出')
    assert.equal(rep.deadIds[0].what, 'l99')
    assert.equal(rep.unmarkedVoid.length, 1, '③ 作废未标注必须报出')
    assert.equal(rep.passed, false)
  } finally { cleanup() }
})

test('G4：喂"已处置"样本 → 退出 0（判据不能被噪声拖着永远红）', () => {
  const { lib, docs, cleanup } = makeLib()
  try {
    fs.writeFileSync(path.join(docs, '已处置.md'), [
      '# 已处置',
      '',
      '见 `已处置.md`（指向自己，真实存在）。',              // ① 指针存在
      '',
      '旧结论见 `l70`。',                                    // ② 真 id
      '',
      '本条口径已作废（作废于 2026-10-09，改用见 `已处置.md`）。',   // ③ 带时间 + 替代物
    ].join('\n'), 'utf-8')

    const r = runGate(docs, path.join(lib, 'dsh-memory-container'))
    assert.equal(r.code, 0, `干净样本必须退出 0，实际 ${r.code}\n${r.out}`)
  } finally { cleanup() }
})

// ── 分位数不是记忆 id（第一版把 p50/p90 全报成死的）────────────────

test('G4：分位数 p50/p90/p95/p99 与 P0 级标记 ⛔ 不许被当成死 id', () => {
  const { lib, docs, cleanup } = makeLib()
  try {
    fs.writeFileSync(path.join(docs, '分位数.md'), [
      '# 性能读数',
      '',
      '写入 @2000 的 p50 = 7.89ms，p90 = 9.1ms，p95/p99 同量级。',
      '这是 P0 级问题（优先级标记，不是记忆 id）。',
    ].join('\n'), 'utf-8')

    const r = runGate(docs, path.join(lib, 'dsh-memory-container'), ['--json'])
    const rep = readJsonOut(r)
    assert.deepEqual(rep.deadIds, [], `分位数/优先级标记不许报成死 id，实际：${JSON.stringify(rep.deadIds)}`)
  } finally { cleanup() }
})

// ── 尺子还准：Audit 修过的抽取器缺陷形态不许复活 ───────────────────

test('G4：Audit 修过的四种形态 ⛔ 不许被报成死指针（尺子没退化的守卫）', () => {
  const { lib, docs, cleanup } = makeLib()
  try {
    // 这四种形态全部出自 A-3 指针体检的修正记录（实证：p26:35、l48:66、README_交付版:426…）
    fs.writeFileSync(path.join(docs, '形态样本.md'), [
      '# 形态样本（全部是"引用示例 / 包外件"，不是指向性指针）',
      '',
      '1. 裸基名：写法示例 —— 上面的 `.md` 指的是包外件。',
      '2. 左括号形态：举例 `[VERIFICATION.md` 这种写法会被抽错。',
      '3. 书名号形态：模板占位 `详见《某文档.md` 是写法示例。',
      '4. 破折号切断：例：`Memory-S2-Scoped-验收报告.md` 这种长名。',
    ].join('\n'), 'utf-8')

    const r = runGate(docs, path.join(lib, 'dsh-memory-container'), ['--json'])
    const rep = readJsonOut(r)
    assert.equal(rep.pointer.ran, true, '指针体检必须真的跑起来（⛔ 不许"未运行"混过去）')
    assert.equal(rep.pointer.bad, 0, `这四种形态都在豁免/已修范围内，不许报指空，实际 bad=${rep.pointer.bad}`)
  } finally { cleanup() }
})

test('G4：--skip-pointer ⛔ 不许把"未运行"算成通过', () => {
  const { lib, docs, cleanup } = makeLib()
  try {
    fs.writeFileSync(path.join(docs, '坏路径.md'), '# 坏\n\n见 `不存在_88888888.md`。\n', 'utf-8')
    const r = runGate(docs, path.join(lib, 'dsh-memory-container'), ['--skip-pointer', '--json'])
    const rep = readJsonOut(r)
    assert.equal(rep.pointer.ran, false, '跳过了就该如实标未运行')
    assert.equal(rep.pointer.bad, null, '未运行 ⇒ 没有读数（不是 0）')
  } finally { cleanup() }
})
