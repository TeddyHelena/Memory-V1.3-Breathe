/** 【半批对账 · 2026-10-26】启动期必须看见“有 begin 没 commit/abort”的扫描事务。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readIncompleteSweeps } from '../lib/decay-log.js'

test('半批：begin 无 commit 必须被报出来，不自动补 commit', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-incomplete-'))
  try {
    fs.writeFileSync(path.join(root, '.sweep-log.jsonl'), [
      JSON.stringify({ txn: 'sweep-a', seq: 0, phase: 'begin', at: 1 }),
      JSON.stringify({ txn: 'sweep-a', seq: 1, phase: 'commit', at: 2, moved: 0, blocked: 0, archived: [] }),
      JSON.stringify({ txn: 'sweep-b', seq: 0, phase: 'begin', at: 3 }),
    ].join('\n') + '\n', 'utf-8')
    const r = readIncompleteSweeps(root)
    assert.deepEqual(r.txns, ['sweep-b'])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('半批：没有日志时为空，不抛', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-incomplete-'))
  try { assert.deepEqual(readIncompleteSweeps(root).txns, []) } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
