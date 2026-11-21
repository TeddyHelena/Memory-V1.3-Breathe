import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AssemblyLedger,
  CHANNEL_CONTRACT,
  auditContract,
  cacheUnit,
  validateDeclaration,
} from '../lib/injection.js'

// ════════════════════════════════════════════════════════════
// 判据一：缓存单元 = 整条系统提示词
// ════════════════════════════════════════════════════════════

test('判据一：缓存单元是整条 system message，不是某一段 section', () => {
  assert.equal(cacheUnit().unit, 'systemMessage')
})

// ════════════════════════════════════════════════════════════
// 判据二：任何新增注入必须回答两个问题
// ════════════════════════════════════════════════════════════

test('判据二：两个问题都答了才放行', () => {
  assert.deepEqual(validateDeclaration({ cacheUnit: '整条系统提示词', changesEveryTurn: false }), [])
  assert.deepEqual(validateDeclaration({ cacheUnit: '整条系统提示词', changesEveryTurn: true }), [])
})

test('判据二：缺任一问题都拦下', () => {
  assert.deepEqual(validateDeclaration({ changesEveryTurn: true }), ['未声明「改的是哪个缓存单元」'])
  assert.deepEqual(validateDeclaration({ cacheUnit: 'x' }), ['未声明「是否每轮变化」'])
  assert.deepEqual(validateDeclaration({}), ['未声明「改的是哪个缓存单元」', '未声明「是否每轮变化」'])
  assert.deepEqual(validateDeclaration({ cacheUnit: '   ', changesEveryTurn: false }), [
    '未声明「改的是哪个缓存单元」',
  ])
})

// ════════════════════════════════════════════════════════════
// 契约表自检
// ════════════════════════════════════════════════════════════

test('契约表自检：现役三段的声明全部合格', () => {
  assert.deepEqual(auditContract(), [])
})

test('契约表自检：volatile 内容走系统提示词 → 必须报出来（这就是 V1.2 那次事故的形状）', () => {
  const bad = [
    {
      name: 'fake:route-in-system-prompt',
      channel: 'systemPrompt',
      stability: 'volatile',
      changeTriggers: ['每轮用户输入'],
      mutatesCacheUnit: '整条系统提示词',
      order: 50,
      onMissing: '-',
    },
  ]
  const issues = auditContract(bad)
  assert.equal(issues.length, 1)
  assert.match(issues[0], /volatile 内容走 systemPrompt 通道/)
})

test('契约表自检：非 volatile 却没有任何批准的变化条件 → 报出', () => {
  const bad = [
    {
      name: 'fake:stable-no-trigger',
      channel: 'systemPrompt',
      stability: 'stable',
      changeTriggers: [],
      mutatesCacheUnit: '整条系统提示词',
      order: 10,
      onMissing: '-',
    },
  ]
  assert.match(auditContract(bad)[0], /没写任何批准的变化触发条件/)
})

test('契约表自检：重名 → 报出', () => {
  const one = CHANNEL_CONTRACT[0]
  assert.match(auditContract([one, one])[0], /重名契约/)
})

// ════════════════════════════════════════════════════════════
// 记账本
// ════════════════════════════════════════════════════════════

test('记账：稳定段字节不变时不记变化', () => {
  const l = new AssemblyLedger()
  l.observe('hot', { chars: 8625, expected: false })
  l.observe('hot', { chars: 8625, expected: false })
  l.observe('hot', { chars: 8625, expected: false })
  const s = l.snapshot()
  assert.deepEqual(s.channels.hot, { observations: 3, changes: 0, violations: 0, lastChars: 8625 })
  assert.deepEqual(s.violations, [])
})

test('记账：稳定段无登记原因变化 → 记违规，且违规文案只留一条（不刷屏）', () => {
  const l = new AssemblyLedger()
  l.observe('hot', { chars: 8625, expected: false })
  l.observe('hot', { chars: 20_000, expected: false }) // 无登记原因 → 违规
  l.observe('hot', { chars: 21_000, expected: false }) // 再违规
  const s = l.snapshot()
  assert.equal(s.channels.hot.changes, 2)
  assert.equal(s.channels.hot.violations, 2)
  assert.equal(s.violations.length, 1, '违规文案只留首次一条')
  assert.match(s.violations[0], /契约违反：hot 在未登记原因的情况下变化/)
})

test('记账：有登记原因的变化不算违规（写入置脏后重算就是合法的）', () => {
  const l = new AssemblyLedger()
  l.observe('hot', { chars: 8625, expected: false })
  l.observe('hot', { chars: 9000, expected: true }) // 写入置脏 → 合法
  const s = l.snapshot()
  assert.equal(s.channels.hot.changes, 1)
  assert.equal(s.channels.hot.violations, 0)
})

test('记账：volatile 段每轮变是职责，不算违规', () => {
  const l = new AssemblyLedger()
  for (const n of [1500, 1620, 1400, 1700]) l.observe('route', { chars: n, expected: true })
  const s = l.snapshot()
  assert.equal(s.channels.route.changes, 3)
  assert.equal(s.channels.route.violations, 0)
})

test('记账：快照里**不含**整条系统提示词字节数（插件侧拿不到，宁可不写）', () => {
  const s = new AssemblyLedger().snapshot()
  assert.equal('systemPromptChars' in s, false)
})

test('记账：reset 清空全部状态', () => {
  const l = new AssemblyLedger()
  l.observe('hot', { chars: 100, expected: false })
  l.reset()
  const s = l.snapshot()
  assert.deepEqual(s.channels, {})
  assert.deepEqual(s.violations, [])
})
