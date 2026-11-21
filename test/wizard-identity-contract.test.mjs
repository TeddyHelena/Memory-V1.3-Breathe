/**
 * 【2026-10-14 对抗验证 F 修】向导的产出**必须与落库契约对齐**。
 *
 * ## 那个 bug（产品级、静默）
 * 向导第 6 步（共事三题）与第 8 步（四道轴）交出去的 key 是 `teamwork1/2/3`、`axisIE/NS/TF/JP`，
 * 而 `IDENTITY_FIELDS` 白名单里写的是**聚合名** `teamwork` / `aspiration` ⇒
 * 7 个键全在白名单外 ⇒ `writeIdentity` **静默丢弃**（只在返回体 `droppedKeys` 留痕，向导没看）。
 * 而那两步**不是必填** ⇒ 最省事的走法正好是跳过 ⇒ 用户填了、界面高亮了，**容器里一个字节没有**。
 *
 * ## 判据
 * ① 向导源码里出现的**每个** `key:` 都必须在 `IDENTITY_FIELDS` 里（白名单与真实载荷对齐）
 * ② 真行为：拿向导的载荷过一次 `writeIdentity` ⇒ **一个都不许被丢**
 * ③ 源码级：落库后必须检查 `droppedKeys`（⛔ 丢弃不许静默）；那句假的 voice.md 承诺不许回来
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { IDENTITY_FIELDS, writeIdentity } from '../lib/identity.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const WIZ = () => fs.readFileSync(path.join(ROOT, 'src', 'client', 'OnboardingWizard.tsx'), 'utf-8')
const PANEL = () => fs.readFileSync(path.join(ROOT, 'src', 'client', 'MemoryPanel.tsx'), 'utf-8')

/** 向导真正交出去的答案 key */
const wizardKeys = () => [...new Set([...WIZ().matchAll(/key:\s*'([a-zA-Z0-9_]+)'/g)].map((m) => m[1]))]

test('F-① 向导的每个答案 key 都必须在 IDENTITY_FIELDS 白名单里', () => {
  const keys = wizardKeys()
  assert.ok(keys.length >= 15, `抽到的 key 太少（${keys.length}）—— 判据可能失效`)
  const outside = keys.filter((k) => !IDENTITY_FIELDS.includes(k))
  assert.deepEqual(outside, [],
    `⛔ 这些 key 在白名单外，会被 writeIdentity **静默丢弃**：${outside.join(', ')}\n`
    + `⇒ 要么把它们加进 src/identity.ts 的 IDENTITY_FIELDS，要么改向导用白名单里的名字。\n`
    + `（⛔ 别在契约里留一个"设想中的聚合名"——白名单必须与**真实载荷**对齐）`)
})

test('F-② 真行为：向导载荷过 writeIdentity ⇒ 一个字段都不许被丢', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ident-'))
  // 按向导的真实形状造一份载荷（含 toContract 之后的样子）
  const payload = {
    name: '小林', callName: '小林', notCallName: '', gender: '',
    relation: '同行者', role: 'peer', tone: 'short', traits: 'cold', thinking: ['abduct'],
    teamwork1: 'plan', teamwork2: 'speak', teamwork3: 'yes',
    redlines: ['v1', 'v2'], axisIE: 'I', axisNS: 'N', axisTF: 'T', axisJP: 'J',
    selfGrow: true,
    avatar: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
  }
  const prof = writeIdentity(root, payload)
  assert.deepEqual(prof.droppedKeys, [], `⛔ 被丢弃的字段：${prof.droppedKeys.join(', ')}`)
  // 再读回来也要一个不少
  for (const k of Object.keys(payload)) {
    if (payload[k] === '') continue   // 空串按契约 = 删字段，不算丢
    assert.ok(k in prof.fields, `${k} 没存进去`)
  }
  assert.equal(prof.fields.teamwork1, 'plan', 'teamwork1 必须存下来')
  assert.equal(prof.fields.axisJP, 'J', 'axisJP 必须存下来')
  assert.ok(String(prof.fields.avatar ?? '').startsWith('data:image/'), 'avatar 必须存下来（本轮加上：向导也能产头像）')
})

/**
 * 剥掉注释（判据只盯**代码**；注释里会引用那句错话来说明它错在哪）。
 * ⚠️ 必须连**块注释**一起剥：JSX 注释的**续行**不以 `//` 或 `*` 开头
 *    —— 第一版只按行首过滤 ⇒ 被自己注释里的引用句误伤（假红）。
 */
const strip = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')          // /* … */（含 JSX 的 {/* … */}）
  .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')

test('F-③ 源码级：丢弃必须可见 + 那句假的 voice.md 承诺不许回来', () => {
  const panel = strip(PANEL())
  assert.match(panel, /droppedKeys/, '⛔ 落库后必须检查 droppedKeys —— 不然丢弃就是静默的')
  const wiz = strip(WIZ())
  assert.ok(!/声音层另存一份/.test(wiz), '⛔ "声音层另存一份 voice.md" 是**假的**（全仓 voiceFile 只有读、没有写入口）')
  assert.match(wiz, /手写维护/, '要把 voice.md 的真实关系写清楚（手写维护 + 每轮现读）')
  assert.match(wiz, /toContract/, 'selfGrow/gender 的形状归一化不许丢')
})
