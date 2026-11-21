import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { markOnboarded, onboardingState } from '../lib/onboarding.js'

// 文件名不导出（内部件）⇒ 判据里写死，钉住的是『它在容器根、叫 .onboarded』这个事实
const ONBOARDING_FILE = '.onboarded'
import { IDENTITY_FIELDS, readIdentity, writeIdentity } from '../lib/identity.js'

/**
 * C-0 · H1「认识一下」状态 + H2 身份档案。
 *
 * 判据重点是**四种情形必须分开**（需求 §5.5 把两件事说成了一件）：
 *   · 文件不存在 = 真·首次安装 ⇒ **要弹**（并进"读不到"的话，向导永远不会出现）；
 *   · 版本不同 ⇒ 要弹；版本相同 ⇒ 不弹；
 *   · 文件在但读不动 ⇒ **不弹**（⛔ 这才是"宁可少弹一次也不白屏"那条纪律管的情形）。
 */

const V = 'MemoryV1.3-A.1'
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mc-c0-'))

test('H1① 文件不存在 ⇒ 首次安装，**要弹**（不许并进"读不到"）', () => {
  const root = tmpRoot()
  const s = onboardingState(root, V)
  assert.equal(s.reason, 'first-install')
  assert.equal(s.needed, true, '真首次安装必须弹 —— 按"读不到就不弹"处理的话向导永远不会出现')
})

test('H1② 记下之后 ⇒ 同版本不再弹；版本变了再弹', () => {
  const root = tmpRoot()
  markOnboarded(root, V)
  assert.equal(onboardingState(root, V).needed, false)
  assert.equal(onboardingState(root, V).reason, 'same-version')
  const next = onboardingState(root, 'MemoryV1.3-B')
  assert.equal(next.needed, true, '版本更新要再走一遍（这就是用版本号不用布尔的原因）')
  assert.equal(next.reason, 'version-changed')
})

test('H1③ 文件在但读不动 ⇒ **不弹**（白屏纪律）且不抛错', () => {
  const root = tmpRoot()
  fs.writeFileSync(path.join(root, ONBOARDING_FILE), '{ 这不是 JSON')
  let s
  assert.doesNotThrow(() => { s = onboardingState(root, V) })
  assert.equal(s.needed, false, '读不动时宁可少弹一次，也绝不许白屏')
  assert.equal(s.reason, 'unreadable')
})

test('H1④ 没有可比版本 ⇒ 不弹（no-version），且拒绝写入空版本', () => {
  const root = tmpRoot()
  assert.equal(onboardingState(root, '').reason, 'no-version')
  assert.equal(onboardingState(root, '').needed, false)
  assert.throws(() => markOnboarded(root, ''), /currentVersion 为空/)
})

test('H1⑤ 原子写：写完后目录里不许留 .tmp 残渣', () => {
  const root = tmpRoot()
  markOnboarded(root, V)
  const leftovers = fs.readdirSync(root).filter((f) => f.includes('.tmp-'))
  assert.deepEqual(leftovers, [], 'tmp 文件必须已被 rename 掉')
})

test('H2① 读不到 ⇒ 空档案（不抛错）；写入后读得回', () => {
  const root = tmpRoot()
  assert.deepEqual(readIdentity(root).fields, {})
  writeIdentity(root, { name: '小林', callName: '阿青', relation: '同行者' })
  const back = readIdentity(root)
  assert.equal(back.fields.name, '小林')
  assert.equal(back.fields.relation, '同行者')
  assert.ok(back.updatedAt, '要有更新时间')
})

test('H2② 白名单：名单外的键**丢弃并留痕**（⛔ 不许静默接受）', () => {
  const root = tmpRoot()
  const p = writeIdentity(root, { name: '小林', 恶意字段: 'x', apiToken: 'y' })
  assert.deepEqual(p.droppedKeys.sort(), ['apiToken', '恶意字段'].sort())
  assert.equal(readIdentity(root).fields.apiToken, undefined)
})

test('H2③ 清空语义：给空串 = 删掉那个字段（不是写空串）', () => {
  const root = tmpRoot()
  writeIdentity(root, { callName: '哥' })
  writeIdentity(root, { callName: '' })
  assert.equal(readIdentity(root).fields.callName, undefined)
})

test('H2④ 白名单是**唯一的字段契约**（新增字段只改一处）', () => {
  // 这条挡的是老病：各处自己塞字段 ⇒ "两处要同步"
  for (const f of ['name', 'callName', 'gender', 'relation', 'avatar', 'tone', 'selfGrow']) {
    assert.ok(IDENTITY_FIELDS.includes(f), `${f} 必须在白名单里`)
  }
  const root = tmpRoot()
  writeIdentity(root, { avatar: 'data:image/png;base64,AAA' })
  assert.equal(readIdentity(root).fields.avatar, 'data:image/png;base64,AAA')
})
