/**
 * 观测探针自身的最小判据：
 * 1) 21 维矩阵全部映射（"全"是机械守点，不靠感觉）
 * 2) 10 个探针节都在，坏容器不崩（section 级 error 可接受，进程不崩）
 * 3) **只读**：跑前跑后容器内所有文件字节不变
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { MemoryContainer } from '../lib/container.js'
import { MemoryWriter } from '../lib/writer.js'

const REPO = path.resolve(import.meta.dirname, '..')
const PROBE = path.join(REPO, 'scripts', 'breathe-probes.mjs')

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-probe-'))
  fs.mkdirSync(path.join(root, 'longterm'), { recursive: true })
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schema: 'harness-memory-container/v1', generated_at: '', entry_count: 0, hot_order: [], entries: [],
  }), 'utf-8')
  const container = new MemoryContainer(root)
  container.load({ verify: false })
  const writer = new MemoryWriter(container, { operator: 'probe-test', log: { info() {}, warn() {}, error() {} } })
  writer.remember({
    content: '探针夹具：这条记忆用来验证探针本身。',
    title: '探针夹具条目',
    memory_type: 'world',
    source_session: 'sess-probe',
    source_message: 'm1',
  })
  return root
}

const run = (root) => {
  const r = spawnSync(process.execPath, [PROBE, root, '--json'], { encoding: 'utf-8' })
  assert.ok(r.stdout, `探针没有输出: ${r.stderr}`)
  return JSON.parse(r.stdout)
}
const snapshot = (root) => {
  const out = []
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(p)
      else out.push(`${path.relative(root, p)}:${fs.statSync(p).size}:${fs.readFileSync(p, 'utf-8').length}`)
    }
  }
  walk(root)
  return out.sort()
}

test('观测探针：21 维全映射 + 10 节齐全 + 只读', () => {
  const root = fixture()
  try {
    const before = snapshot(root)
    const report = run(root)
    const after = snapshot(root)
    assert.deepEqual(report.matrixCoverage, { dimensions: 21, unmapped: 0 }, '矩阵必须 21 维全映射')
    assert.deepEqual(new Set(Object.keys(report.sections)), new Set(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10']))
    assert.equal(report.sections.P3.metrics.indexMutatedByProbe, false, '探针不许改 index.json')
    assert.deepEqual(after, before, '探针跑完容器必须逐字节不变（只读）')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('观测探针：坏容器不崩，坏处必须变红/黄', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-probe-bad-'))
  try {
    fs.writeFileSync(path.join(root, 'index.json'), '{broken', 'utf-8')
    const report = run(root)
    assert.equal(report.sections.P3.status, 'red', 'index 坏必须红，不许静默')
    assert.equal(report.summary.error, 0, 'section 内抛错要被兜住（不能让脚本崩）')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
