import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const script = fileURLToPath(new URL('../scripts/injection-quality.mjs', import.meta.url))
const at = Date.parse('2026-12-06T16:00:00Z')
const analyze = (root) => JSON.parse(execFileSync(process.execPath, [
  script, '--container', root, '--since', '2026-12-07', '--until', '2026-12-08', '--json',
], { encoding: 'utf8' }))
const row = (turn, selectedIds, topicOverlap = 1) => ({
  at: at + turn, schemaVersion: 1, batch: 'process', assemblySession: 'A', assemblyTurn: turn,
  turnStartSeq: turn * 3, sourceSeq: turn * 3 - 1, queryTermCount: 4,
  firstTrustedSample: true, sampleStatus: 'trusted', selectedIds, topicOverlap, relatedSelectedCount: selectedIds.length,
})

test('V1.4 报告分开计装配、可信轮次、缺口、空集和历史无字段', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-injection-quality-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'events'))
  const ledger = [
    { face: 'route', at: new Date(at - 1).toISOString(), ids: ['out'] },
    { face: 'route', at, session: 'A', turn: 1, ids: ['a', 'b'] },
    { face: 'route', at, session: 'A', turn: 1, ids: ['b', 'a'] },
    { face: 'hot', at, session: 'A', turn: 1, ids: ['hot'] },
    { face: 'route', at, session: 'A', turn: 2, ids: ['a', 'c'] },
  ]
  fs.writeFileSync(path.join(root, 'injection-ledger.jsonl'), `${ledger.map((entry) => JSON.stringify(entry)).join('\n')}\n{broken\n`)
  const candidates = [
    { at, main: 1, ids: ['candidate'] },
    ...Array.from({ length: 10 }, (_, i) => row(i + 1, ['a', 'b'])),
    row(11, ['b', 'c'], 0), row(12, ['b', 'c']), row(13, ['b', 'c']),
    row(15, []), row(15, []),
  ]
  fs.writeFileSync(path.join(root, 'events/candidates.jsonl'), candidates.map((entry) => JSON.stringify(entry)).join('\n'))
  const report = analyze(root)
  assert.equal(report.routeCombos.rows, 3)
  assert.equal(report.routeCombos.consecutiveRepeatRate, 0.5)
  assert.equal(report.routeCombos.adjacentHostPairs, 1)
  assert.equal(report.observations.legacyRows, 1)
  assert.equal(report.observations.trustedRounds, 14)
  assert.equal(report.observations.duplicateKeys, 1)
  assert.equal(report.observations.emptySelected, 1)
  assert.equal(report.inputs.ledger.badRows, 1)
  assert.equal(report.inputs.ledger.outsideWindow, 1)
  assert.equal(report.baseline.S1.passed, 1)
  assert.equal(report.baseline.S2.passed, 1)
  assert.equal(report.baseline.discontinuities, 1)
})
