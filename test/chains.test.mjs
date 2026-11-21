import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawn } from 'node:child_process'

import { ChainRegistryError, ChainStore } from '../lib/chains.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'breathe-chains-'))
}

function storeAt(root) { return new ChainStore(root) }

test('chain registry migrates six legacy groups once and preserves legacy labels', () => {
  const root = tempRoot()
  try {
    const store = storeAt(root)
    assert.equal(store.list().length, 6)
    assert.deepEqual(store.resolveMatches(['版本']).map((c) => c.name), ['沿革'])
    assert.deepEqual(store.resolveMatches(['技术']).map((c) => c.name), ['沿革'])
    assert.deepEqual(store.resolveMatches(['测试']).map((c) => c.name), ['Vigil'])
    assert.equal(store.readAudit()[0].action, 'migrate')
    const second = storeAt(root)
    assert.equal(second.list().length, 6)
    assert.equal(second.readAudit().filter((r) => r.action === 'migrate').length, 1)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('create validates name/tag, rejects duplicates and reports all tag aliases in registry order', () => {
  const root = tempRoot()
  try {
    const store = storeAt(root)
    const breathe = store.list().find((c) => c.name === 'Breathe')
    const lite = store.list().find((c) => c.name === 'Lite')
    const created = store.create('Research', 'ResearchTag')
    assert.match(created.id, /^chain-[a-f0-9]{12}$/)
    assert.equal(store.assignment(['Breathe', 'Lite']).id, breathe.id)
    assert.deepEqual(store.resolveMatches(['Breathe', 'Lite']).map((c) => c.id), [breathe.id, lite.id])
    assert.throws(() => store.create('research'), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CONFLICT')
    assert.throws(() => store.create('Another', 'Breathe'), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CONFLICT')
    assert.throws(() => store.create(''), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_INVALID')
    assert.throws(() => store.create('x'.repeat(41)), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_INVALID')
    assert.equal(store.list().some((c) => c.id === created.id), true)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('rename changes display name only; canonical tag and aliases remain stable', () => {
  const root = tempRoot()
  try {
    const store = storeAt(root)
    const created = store.create('Research', 'ResearchTag')
    const renamed = store.rename(created.id, 'Research Notes')
    assert.equal(renamed.name, 'Research Notes')
    assert.equal(renamed.canonicalTag, 'ResearchTag')
    assert.deepEqual(renamed.aliases, ['ResearchTag'])
    assert.equal(store.assignment(['ResearchTag']).id, created.id)
    assert.equal(store.assignment(['Research Notes']), null)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('delete unregisters a chain without touching any memory entry files or tags', () => {
  const root = tempRoot()
  try {
    const memoryPath = path.join(root, 'memory-test.md')
    const original = '---\nid: m1\ntags: [ResearchTag, keep]\n---\nbody\n'
    fs.writeFileSync(memoryPath, original)
    const store = storeAt(root)
    const created = store.create('Research', 'ResearchTag')
    store.delete(created.id)
    assert.equal(store.assignment(['ResearchTag']), null)
    assert.equal(fs.readFileSync(memoryPath, 'utf8'), original)
    assert.equal(store.list().some((c) => c.id === created.id), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('rollback restores the prior registry snapshot and does not roll forward entries', () => {
  const root = tempRoot()
  try {
    const store = storeAt(root)
    const before = store.list()
    const created = store.create('Rollback Me', 'RollbackTag')
    const batch = store.readAudit().at(-1).batch
    store.rollback(batch)
    assert.deepEqual(store.list(), before)
    assert.throws(() => store.rollback(batch), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CONFLICT')
    assert.equal(store.readAudit().at(-1).action, 'rollback')
    assert.equal(store.readAudit().at(-1).rollbackOf, batch)
    assert.ok(created.id)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('consecutive operations survive restart and audit snapshots remain continuous', () => {
  const root = tempRoot()
  try {
    const store = storeAt(root)
    const created = store.create('Persistent', 'PersistentTag')
    store.rename(created.id, 'Persistent Chain')
    store.delete(created.id)
    const reopened = storeAt(root)
    assert.equal(reopened.list().some((c) => c.id === created.id), false)
    assert.deepEqual(reopened.readAudit().map((r) => r.action), ['migrate', 'create', 'rename', 'delete'])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('corrupt registry or audit fails closed and is not overwritten', () => {
  const rootA = tempRoot()
  const rootB = tempRoot()
  try {
    fs.writeFileSync(path.join(rootA, 'chains.json'), '{broken')
    assert.throws(() => storeAt(rootA), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CORRUPT')
    assert.equal(fs.readFileSync(path.join(rootA, 'chains.json'), 'utf8'), '{broken')

    const good = storeAt(rootB)
    good.create('Audit Test', 'AuditTest')
    fs.appendFileSync(path.join(rootB, '.manual-chains-audit.jsonl'), '{bad json}\n')
    assert.throws(() => storeAt(rootB), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CORRUPT')
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true })
    fs.rmSync(rootB, { recursive: true, force: true })
  }
})

test('registry without audit history fails closed rather than accepting untracked state', () => {
  const root = tempRoot()
  try {
    fs.writeFileSync(path.join(root, 'chains.json'), JSON.stringify({ version: 1, chains: [] }))
    assert.throws(() => storeAt(root), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CORRUPT')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})


test('valid-looking external registry edits are detected against the audit tail', () => {
  const root = tempRoot()
  try {
    const store = storeAt(root)
    const registryPath = path.join(root, 'chains.json')
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'))
    registry.chains[0].name = 'Tampered Breathe'
    fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2) + '\n')
    assert.throws(() => store.list(), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CORRUPT')
    assert.throws(() => store.readAudit(), (e) => e instanceof ChainRegistryError && e.code === 'CHAIN_CORRUPT')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('two processes creating chains concurrently do not lose either update', async () => {
  const root = tempRoot()
  const script = `import { ChainStore } from './lib/chains.js'; const s=new ChainStore(process.argv[1]); s.create(process.argv[2], process.argv[3]);`
  const run = (name, tag) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, root, name, tag], { cwd: process.cwd(), stdio: 'ignore' })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`${name} child exited ${code}`)))
  })
  try {
    await Promise.all([run('Concurrent A', 'ConcurrentA'), run('Concurrent B', 'ConcurrentB')])
    const store = storeAt(root)
    assert.ok(store.list().some((c) => c.name === 'Concurrent A'))
    assert.ok(store.list().some((c) => c.name === 'Concurrent B'))
    assert.equal(store.readAudit().filter((r) => r.action === 'create').length, 2)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
