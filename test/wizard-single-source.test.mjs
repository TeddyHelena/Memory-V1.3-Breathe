/**
 * 【2026-10-14】向导的选项内容**只许有一个来源**（`onboarding-options.ts` 的 `OPTS`）。
 *
 * ## 为什么要有这条
 * 原型的 `OPTS` 是本仓向导选项的**唯一真源**，而 `OnboardingWizard.tsx` 里曾经
 * 把 `coWork` / `values` / `axes` 三组**又手抄了一遍**字面量。
 * 当时两份是**一致的**（所以不是 bug），但它是**将来错位**的入口 ——
 * `onboarding-options.ts` 的文件头自己写着："前面两轮就是因为**手抄 / 找错地方**"。
 *
 * ⇒ 这条判据把"⛔ 不许手抄"从口号变成**约束**：
 *    凡是在 `OPTS` 里出现过的选项文案，**不许**再作为字面量出现在向导源码里。
 *
 * ⚠️ 反向也要留活口：向导**自己独有**的选项（性别 / 身份 / 自学习开关，原型没有）
 *    允许是字面量 —— 判据只查 **`OPTS` 里有的那些**。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join(ROOT, 'src', 'client', 'OnboardingWizard.tsx')

/** 把 `OPTS` 里所有选项文案摊平（含"每题两选项"结构的 a/b 两枝） */
function optionLabels(source) {
  const labels = []
  for (const m of source.matchAll(/\{\s*k:\s*'[^']*',\s*(?:b|t):\s*'([^']*)'/g)) labels.push(m[1])
  for (const m of source.matchAll(/\{\s*k:\s*'[^']*',\s*t:\s*'([^']*)',\s*d:/g)) labels.push(m[1])
  return [...new Set(labels)].filter((x) => x.length > 3)
}

test('向导选项不许手抄：OPTS 里有的文案，不许再作为字面量出现在向导源码里', () => {
  const optsSrc = fs.readFileSync(path.join(ROOT, 'src', 'client', 'onboarding-options.ts'), 'utf-8')
  const wizardSrc = fs.readFileSync(SRC, 'utf-8')
  const labels = optionLabels(optsSrc)
  assert.ok(labels.length >= 20, `抽取源里的选项文案太少（${labels.length}），判据可能失效`)
  const copied = labels.filter((t) => wizardSrc.includes(`'${t}'`))
  assert.deepEqual(
    copied, [],
    `⛔ 向导源码里仍然手抄了 ${copied.length} 条抽取源已有的文案（会与 OPTS 漂开）：\n`
    + copied.map((t) => `   · ${t}`).join('\n')
    + '\n⇒ 改为引用 OPTS（见文件里的 pairOf / OPTS.values.map 写法）',
  )
})

test('向导允许有自己的字面量选项（性别 / 身份 / 自学习开关 —— 原型里没有）', () => {
  // ⛔ 反向判据：别把"合法独有"也一起禁掉（那会逼着人造假来源）
  const wizardSrc = fs.readFileSync(SRC, 'utf-8')
  for (const own of ['女', '男', '不设定']) {
    assert.ok(wizardSrc.includes(`'${own}'`), `向导自己的"${own}"不该被删掉`)
  }
})
