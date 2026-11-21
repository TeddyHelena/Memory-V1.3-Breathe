import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendEvent, readEvents, missingEventKinds, EVENT_KINDS } from '../lib/event-log.js'

test('P1 事件日志：追加/读取/缺失自检', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evt-'))
  try {
    assert.equal(appendEvent(root, 'mention', { subject: 's1', questionForm: false }), true)
    assert.equal(appendEvent(root, 'mention', { subject: 's1', questionForm: true }), true)
    const rows = readEvents(root, 'mention')
    assert.equal(rows.length, 2)
    assert.ok(rows.every((r) => typeof r.at === 'number'))
    assert.equal(rows[1].questionForm, true)
    const missing = missingEventKinds(root)
    assert.equal(missing.length, EVENT_KINDS.length - 1)
    assert.ok(!missing.includes('mention'))
    assert.ok(missing.includes('activation'))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('P1 事件日志：写不进去返回 false 且不抛', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evt-blocked-'))
  try {
    // 不依赖运行用户是否为 root：把 root 参数指向普通文件，events 子目录必然无法创建。
    const blocker = path.join(root, 'not-a-directory')
    fs.writeFileSync(blocker, 'x', 'utf-8')
    const ok = appendEvent(blocker, 'render', {})
    assert.equal(ok, false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
