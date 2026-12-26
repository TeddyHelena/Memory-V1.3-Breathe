import assert from 'node:assert/strict'
import test from 'node:test'

import { AUTO_PROMOTE_DAILY_CAP, selectPromotable, summarizeAutoPromoteAudit } from '../lib/promotion.js'

const dayOf = (at) => typeof at === 'string' ? at.slice(0, 10) : ''
const today = '2026-12-26'

test('P8 R6：当日转正/拦截原因/配额/最近批次 before-after/审计健康都可读', () => {
  const rows = [
    { batch: 'b-old', at: '2026-12-25T08:00:00.000Z', id: 'p70', action: 'blocked', reason: 'missing-chain-fields', before: { layer: 'pending' } },
    { batch: 'b-now', at: '2026-12-26T01:00:00.000Z', id: 'p71', action: 'blocked', reason: 'missing-chain-fields', before: { layer: 'pending' } },
    { batch: 'b-now', at: '2026-12-26T02:00:00.000Z', id: 'p72', action: 'promoted', operator: 'auto', before: { layer: 'pending', about: ['Breathe'] }, after: { layer: 'longterm', about: ['Breathe'] }, reason: 'chain-qualified' },
    { batch: 'b-now', at: '2026-12-26T03:00:00.000Z', id: 'p73', action: 'blocked', reason: 'quota', before: { layer: 'pending' } },
  ]
  const s = summarizeAutoPromoteAudit(rows, { badLines: 1, error: null, enabled: true, today, dayOf, state: { day: today, count: 1 } })
  assert.equal(s.enabled, true)
  assert.equal(s.todayPromoted, 1)
  assert.equal(s.todayBlocked, 2)
  assert.deepEqual(s.blockedByReason, { 'missing-chain-fields': 1, quota: 1 })
  assert.deepEqual(s.quota, { cap: 3, used: 1, remaining: 2 })
  assert.equal(s.lastBatch, 'b-now')
  assert.equal(s.lastBatchRows.length, 3)
  assert.deepEqual(s.lastBatchRows.find((r) => r.id === 'p72')?.after, { layer: 'longterm', about: ['Breathe'] })
  assert.equal(s.lastBatchRows.find((r) => r.id === 'p72')?.action, 'promoted')
  assert.deepEqual(s.audit, { lines: 5, validLines: 4, badLines: 1, lastWriteAt: '2026-12-26T03:00:00.000Z', error: null })
})

test('P8 R6：审计读失败必须显形，不伪装成零；配额取落盘计数与审计较大者', () => {
  const broken = summarizeAutoPromoteAudit([], { error: 'EACCES: denied', enabled: true, today, dayOf, state: { day: today, count: 0 } })
  assert.equal(broken.audit.error, 'EACCES: denied')
  assert.equal(broken.audit.validLines, 0)
  const used = summarizeAutoPromoteAudit([], { enabled: true, today, dayOf, state: { day: today, count: 3 } })
  assert.deepEqual(used.quota, { cap: AUTO_PROMOTE_DAILY_CAP, used: 3, remaining: 0 })
  assert.deepEqual(selectPromotable([{ id: 'x', source_session: 's1' }], 3), [])
  const nextDay = summarizeAutoPromoteAudit([], { enabled: false, today, dayOf, state: { day: '2026-12-25', count: 3 } })
  assert.deepEqual(nextDay.quota, { cap: 3, used: 0, remaining: 3 })
  assert.equal(nextDay.enabled, false)
})
