/** 【扫描互斥 · 2026-10-26】同一容器同一时刻只允许一个 runDueSweep。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runDueSweep, runSweep, rollbackBatch } from '../lib/decay-sweep.js'
import { acquireWriteLock } from '../lib/lock.js'

test('sweep 锁：另一个 scan 持锁时直接 LOCK_BUSY，不排队、不写第二份日志', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-sweep-lock-'))
  try {
    const held = acquireWriteLock(root, { lockFile: '.sweep.lock', holder: 'test', staleMs: 60_000 })
    try {
      assert.throws(
        () => runDueSweep({ root, entries: [], relocate: () => {} }),
        (e) => e?.code === 'LOCK_BUSY' || /LOCK_BUSY|占用/.test(String(e?.message)),
      )
      assert.throws(
        () => runSweep({ root, entries: [], relocate: () => {}, force: true }),
        (e) => e?.code === 'LOCK_BUSY' || /LOCK_BUSY|占用/.test(String(e?.message)),
        '手动 force 也必须拿同一把锁',
      )
      assert.throws(
        () => rollbackBatch({ root, batch: 'x', relocate: () => {} }),
        (e) => e?.code === 'LOCK_BUSY' || /LOCK_BUSY|占用/.test(String(e?.message)),
        '手动回滚也必须拿同一把锁',
      )
    } finally { held.release() }
    assert.equal(fs.existsSync(path.join(root, '.sweep.lock')), false, '释放后锁文件必须消失')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
