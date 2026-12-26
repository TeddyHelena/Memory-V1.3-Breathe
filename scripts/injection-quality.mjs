#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { dayKey, parseInstant } from '../lib/day-boundary.js'

const { values } = parseArgs({ options: {
  container: { type: 'string' }, since: { type: 'string' }, until: { type: 'string' },
  'time-zone': { type: 'string', default: 'Asia/Shanghai' }, json: { type: 'boolean', default: false },
} })
const timeZone = values['time-zone']
const since = values.since ? parseInstant(values.since, false, timeZone) : -Infinity
const until = values.until ? parseInstant(values.until, false, timeZone) : Infinity
if (!values.container || since === null || until === null || since >= until) {
  throw new Error('用法：node scripts/injection-quality.mjs --container <目录> [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--time-zone 时区] [--json]')
}
dayKey(new Date(), timeZone)

const canonical = (ids) => JSON.stringify([...new Set(ids)].sort())
const validId = (id) => typeof id === 'string' && id.length > 0
const validIds = (ids) => Array.isArray(ids) && ids.every(validId)
const validSeq = (value) => Number.isSafeInteger(value) && value >= 0
const validTurn = (value) => validSeq(value) && value > 0
const ratio = (part, total) => total === 0 ? null : part / total
const sampleKey = (row) => JSON.stringify([row.assemblySession, row.assemblyTurn, row.turnStartSeq])

async function scan(file, consume) {
  const filename = path.join(values.container, file)
  const stats = { exists: fs.existsSync(filename), rows: 0, badRows: 0, outsideWindow: 0 }
  if (!stats.exists) return stats
  const lines = createInterface({ input: fs.createReadStream(filename), crlfDelay: Infinity })
  for await (const line of lines) {
    if (!line.trim()) continue
    let row, at
    try {
      row = JSON.parse(line)
      at = typeof row?.at === 'number' ? row.at : Date.parse(row?.at)
      if (!Number.isFinite(at)) throw new Error('invalid timestamp')
    } catch {
      stats.badRows += 1
      continue
    }
    if (at < since || at >= until) {
      stats.outsideWindow += 1
      continue
    }
    stats.rows += 1
    consume(row, at, stats)
  }
  return stats
}

const combos = new Set()
const perId = new Map()
const historical = new Map()
let routeRows = 0, rawRepeated = 0, missingLedgerKey = 0
let lastKey
const ledger = await scan('injection-ledger.jsonl', (row, _at, stats) => {
  if (row.face !== 'route') return
  if (!validIds(row.ids)) { stats.badRows += 1; return }
  routeRows += 1
  const combo = canonical(row.ids)
  if (combo === lastKey) rawRepeated += 1
  lastKey = combo
  combos.add(combo)
  for (const id of new Set(row.ids)) perId.set(id, (perId.get(id) ?? 0) + 1)
  if (!validId(row.session) || !validTurn(row.turn)) { missingLedgerKey += 1; return }
  const turns = historical.get(row.session) ?? new Map()
  historical.set(row.session, turns)
  const group = turns.get(row.turn) ?? { first: combo, last: combo, combos: new Set(), rows: 0 }
  turns.set(row.turn, group)
  group.last = combo
  group.combos.add(combo)
  group.rows += 1
})

const pairs = Math.max(0, routeRows - 1)
const routeCombos = {
  rows: routeRows, distinct: combos.size, consecutiveRepeated: rawRepeated, consecutivePairs: pairs,
  consecutiveRepeatRate: ratio(rawRepeated, pairs), missingLedgerKey, hostKeys: 0,
  repeatedHostKeys: 0, hostKeysWithMultipleCombos: 0, adjacentHostPairs: 0, firstSame: 0, lastSame: 0,
}
for (const turns of historical.values()) {
  for (const [turn, group] of turns) {
    routeCombos.hostKeys += 1
    if (group.rows > 1) routeCombos.repeatedHostKeys += 1
    if (group.combos.size > 1) routeCombos.hostKeysWithMultipleCombos += 1
    const previous = turns.get(turn - 1)
    if (!previous) continue
    routeCombos.adjacentHostPairs += 1
    if (previous.first === group.first) routeCombos.firstSame += 1
    if (previous.last === group.last) routeCombos.lastSame += 1
  }
}

const sampleReasons = new Map()
const canonicalSamples = new Map()
const duplicateSamples = new Set()
const conflictingSamples = new Set()
let legacyRows = 0
const candidates = await scan('events/candidates.jsonl', (row, at, stats) => {
  if (row.schemaVersion !== 1) { legacyRows += 1; return }
  if (typeof row.sampleStatus !== 'string') { stats.badRows += 1; return }
  sampleReasons.set(row.sampleStatus, (sampleReasons.get(row.sampleStatus) ?? 0) + 1)
  if (row.sampleStatus !== 'trusted' || row.firstTrustedSample !== true) return
  if (!validId(row.assemblySession) || !validId(row.batch) || !validTurn(row.assemblyTurn) || !validSeq(row.turnStartSeq)
      || !validSeq(row.sourceSeq) || !validSeq(row.queryTermCount) || !validIds(row.selectedIds)) {
    stats.badRows += 1
    return
  }
  const key = sampleKey(row)
  const previous = canonicalSamples.get(key)
  if (previous) {
    duplicateSamples.add(key)
    if (previous.sourceSeq !== row.sourceSeq || JSON.stringify(previous.selectedIds) !== JSON.stringify(row.selectedIds)) {
      conflictingSamples.add(key)
    }
    return
  }
  canonicalSamples.set(key, { ...row, at })
})

function seriesRows(entries) {
  const grouped = new Map()
  for (const row of entries) {
    const key = JSON.stringify([row.batch, row.assemblySession])
    const series = grouped.get(key) ?? []
    grouped.set(key, series)
    series.push(row)
  }
  return [...grouped.values()].map((series) => series.sort((a, b) => a.turnStartSeq - b.turnStartSeq))
}

function topicMetrics(series, idsOf, relatedOf) {
  const S1 = { windows: 0, passed: 0, changes: {} }
  const S2 = { shifts: 0, measured: 0, passed: 0, gaps: 0, emptyBefore: 0, emptyAfter: 0, terminalPassed: 0 }
  const S3 = { measured: 0, totalRelated: 0, belowThree: 0, shortSets: 0, lowInformation: 0 }
  let adjacentPairs = 0, discontinuities = 0
  for (const rows of series) {
    let stableRun = []
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index], previous = rows[index - 1], ids = idsOf(row)
      const related = relatedOf(row)
      if (row.queryTermCount < 3) S3.lowInformation += 1
      if (Number.isInteger(related) && related >= 0 && related <= ids.length) {
        S3.measured += 1
        S3.totalRelated += related
        if (related < 3) S3.belowThree += 1
        if (ids.length < 6) S3.shortSets += 1
      }
      const adjacent = previous && previous.assemblyTurn + 1 === row.assemblyTurn
      if (previous && !adjacent) discontinuities += 1
      if (adjacent) adjacentPairs += 1
      const overlap = adjacent && previous.queryTermCount >= 3 && row.queryTermCount >= 3 ? row.topicOverlap : null
      if (typeof overlap === 'number' && overlap >= 0.6 && overlap <= 1) {
        stableRun.push(Number(canonical(ids) !== canonical(idsOf(previous))))
        if (stableRun.length === 9) {
          const changes = stableRun.reduce((sum, value) => sum + value, 0)
          S1.windows += 1
          S1.changes[changes] = (S1.changes[changes] ?? 0) + 1
          if (changes <= 1) S1.passed += 1
          stableRun.shift()
        }
      } else {
        stableRun = []
      }
      if (typeof overlap !== 'number' || overlap < 0 || overlap >= 0.2) continue
      S2.shifts += 1
      const before = new Set(idsOf(previous))
      if (before.size === 0) { S2.emptyBefore += 1; continue }
      const after = rows.slice(index, index + 3)
      if (after.length !== 3 || after.some((item, offset) => item.assemblyTurn !== row.assemblyTurn + offset)) {
        S2.gaps += 1
        continue
      }
      S2.measured += 1
      if (after.some((item) => idsOf(item).length === 0)) S2.emptyAfter += 1
      const replacements = after.map((item) => {
        const next = new Set(idsOf(item))
        const exits = [...before].filter((id) => !next.has(id)).length
        const arrivals = [...next].filter((id) => !before.has(id)).length
        return Math.min(exits, arrivals) / before.size
      })
      if (Math.max(...replacements) >= 0.5) S2.passed += 1
      if (replacements[2] >= 0.5) S2.terminalPassed += 1
    }
  }
  return { S1: { ...S1, passRate: ratio(S1.passed, S1.windows) },
    S2: { ...S2, passRate: ratio(S2.passed, S2.measured) },
    S3: { ...S3, meanRelated: ratio(S3.totalRelated, S3.measured) }, adjacentPairs, discontinuities }
}

const trusted = [...canonicalSamples.entries()].filter(([key]) => !conflictingSamples.has(key)).map(([, row]) => row)
const sampleDays = new Set(trusted.map((row) => dayKey(new Date(row.at), timeZone)))
const baseline = trusted.length === 0 ? null : topicMetrics(seriesRows(trusted), (row) => row.selectedIds, (row) => row.relatedSelectedCount)
const report = {
  timeZone, since: values.since ?? null, until: values.until ?? null,
  inputs: { ledger, candidates }, routeCombos,
  perIdTop20: [...perId].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 20),
  observations: { legacyRows, reasons: Object.fromEntries(sampleReasons), trustedRounds: trusted.length,
    duplicateKeys: duplicateSamples.size, conflictingKeys: conflictingSamples.size,
    emptySelected: trusted.filter((row) => row.selectedIds.length === 0).length, activeDays: [...sampleDays].sort() },
  baseline, baselineUnavailableReason: baseline ? null : 'no trusted route observations in the selected window',
  S4: { available: false, reason: 'requires historical container views' },
}

if (!values.json) {
  console.table([routeCombos, { trustedRounds: trusted.length, observedDays: sampleDays.size }])
  if (baseline) console.table({ S1: baseline.S1, S2: baseline.S2, S3: baseline.S3 })
  else console.log(`S1–S3: ${report.baselineUnavailableReason}`)
}
console.log(JSON.stringify(report, null, 2))
