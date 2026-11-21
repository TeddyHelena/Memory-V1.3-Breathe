import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

/**
 * 扫描器自己的测试。
 *
 * 为什么要给它上测试：这个工具自己就被抓出过三个 bug，其中两个会**报假绿**
 * （注释冒充调用方、`export {}` 子句漏采）。一个会漏报的纪律执行器，比没有执行器更坏：
 * 它让人以为"扫过了、没问题"。
 */

const SCANNER = path.join(import.meta.dirname, '..', 'scripts', 'dead-exports.mjs')

function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dead-exports-'))
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content)
  }
  return root
}

function run(root) {
  try {
    const out = execFileSync(process.execPath, [SCANNER, '--root', root, '--json'], { encoding: 'utf-8' })
    return { code: 0, report: JSON.parse(out) }
  } catch (error) {
    return { code: error.status ?? 1, report: JSON.parse(error.stdout || '{}') }
  }
}

const deadNames = (report) => (report.dead ?? []).map((d) => d.name).sort()

test('零调用点被报出；有生产调用方的不报', () => {
  const root = makeRepo({
    'src/a.ts': 'export function usedByOther() { return 1 }\nexport function nobodyCalls() { return 2 }\n',
    'src/b.ts': "import { usedByOther } from './a.js'\nexport const callIt = usedByOther()\n",
  })
  const { code, report } = run(root)
  assert.equal(code, 1, '有零调用点必须非零退出')
  // callIt 自己也是零调用点（b.ts 导出的，没人用）—— 扫描器报两条才是对的
  assert.deepEqual(deadNames(report), ['callIt', 'nobodyCalls'])
  fs.rmSync(root, { recursive: true, force: true })
})

test('注释里提到的名字不算调用方（坑①：会报假绿）', () => {
  const root = makeRepo({
    'src/a.ts': 'export function onlyMentionedInComment() { return 1 }\n',
    'src/b.ts': '// onlyMentionedInComment 以后要接线\nexport const x = 1\n',
  })
  const { report } = run(root)
  assert.ok(deadNames(report).includes('onlyMentionedInComment'), '注释不是调用方')
  fs.rmSync(root, { recursive: true, force: true })
})

test('export { ... } 子句被认成导出面（坑②：整个宿主接口面消失）', () => {
  const root = makeRepo({
    'src/entry.ts': "const name = 'probe'\nexport { name }\n",
  })
  const { report } = run(root)
  assert.ok(deadNames(report).includes('name'), 'export 子句必须被采到，否则漏报整个契约面')
  fs.rmSync(root, { recursive: true, force: true })
})

test('x.name 这种属性访问不算引用该导出', () => {
  const root = makeRepo({
    'src/a.ts': 'export const name = 1\n',
    'src/b.ts': "const obj = { name: 'other' }\nexport const got = obj.name\n",
  })
  const { report } = run(root)
  assert.ok(deadNames(report).includes('name'), 'obj.name 与导出的 name 是两回事')
  fs.rmSync(root, { recursive: true, force: true })
})

test('白名单写明原因后放行；漏写原因也放行但标注出来', () => {
  const root = makeRepo({
    'src/entry.ts': "const name = 'probe'\nexport { name }\n",
    'scripts/dead-exports.allow.json': JSON.stringify({ allow: [{ file: 'src/entry.ts', name: 'name', reason: '宿主契约' }] }),
  })
  const { code, report } = run(root)
  assert.equal(code, 0, '白名单内的零调用点不算失败')
  assert.equal(report.summary.dead, 0)
  assert.equal(report.exempted[0].reason, '宿主契约')
  fs.rmSync(root, { recursive: true, force: true })
})

test('模板字符串不许截流：反引号后面的引用照样要数到（坑④，会报假死）', () => {
  const root = makeRepo({
    // 引用出现在模板字符串**之后** —— 裸 scanner 扫到反引号就停，会把活函数判成死的
    'src/a.ts': 'export function laterUsed() { return 1 }\n',
    'src/b.ts': "const t = `模板 ${1 + 1}`\nexport const used = laterUsed()\n",
  })
  const { report } = run(root)
  assert.ok(!deadNames(report).includes('laterUsed'), '模板字符串之后的引用必须被数到')
  assert.equal(report.summary.used >= 1, true)
  fs.rmSync(root, { recursive: true, force: true })
})

test('仅测试引用单独统计：进 testOnly，不进 dead（两个集合必须互斥）', () => {
  const root = makeRepo({
    'src/a.ts': 'export function forTestsOnly() { return 1 }\n',
    'test/a.test.mjs': "import { forTestsOnly } from '../src/a.ts'\nforTestsOnly()\n",
  })
  const { report } = run(root)
  assert.equal(deadNames(report).includes('forTestsOnly'), false, '只在测试里用 ≠ 零调用点')
  assert.equal(report.testOnly[0].name, 'forTestsOnly')
  assert.equal(report.summary.dead, 0)
  assert.equal(report.summary.testOnly, 1)
  fs.rmSync(root, { recursive: true, force: true })
})
