import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LIB = path.join(import.meta.dirname, '..', '..', 'lib')

export async function loadLib() {
  const container = await import(`${LIB}/container.js`)
  const writer = await import(`${LIB}/writer.js`)
  const search = await import(`${LIB}/search.js`)
  return { MemoryContainer: container.MemoryContainer, MemoryWriter: writer.MemoryWriter, searchLongterm: search.searchLongterm, tokenize: search.tokenize }
}

/**
 * 造一个最小容器：spec = [{id, layer, title, tags, content, status?, memory_type?, extra?}]
 * hot_order = spec 里 hotOrder 指定的 id 列表
 */
export function makeContainer({ entries, hotOrder = [], extraIndex = {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-probe-'))
  const layers = new Set(entries.map((e) => e.layer))
  for (const l of layers) fs.mkdirSync(path.join(root, l), { recursive: true })
  const metas = []
  for (const e of entries) {
    const file = `${e.layer}/${e.id}_${(e.title || e.id).replace(/[\/\\:*?"<>|\s]/g, '-').slice(0, 40)}.md`
    const fm = [
      '---',
      `id: ${e.id}`,
      `layer: ${e.layer}`,
      `title: ${e.title ?? e.id}`,
      `source: probe`,
      `source_session: probe`,
      `source_message: probe-msg`,
      `created_at: 2026-09-15T00:00:00.000Z`,
      `scope: global`,
      `tags: [${(e.tags ?? ['probe']).join(', ')}]`,
      `priority: 60`,
      `updated: 2026-09-15`,
      `checksum: ""`,
      `summary: ${(e.summary ?? (e.content ?? '').slice(0, 40))}`,
      `status: ${e.status ?? 'active'}`,
      ...(e.memory_type ? [`memory_type: ${e.memory_type}`] : []),
      ...(e.extraFm ? Object.entries(e.extraFm).map(([k, v]) => `${k}: ${v}`) : []),
      '---',
      '',
      e.content ?? '正文',
      '',
    ].join('\n')
    fs.writeFileSync(path.join(root, file), fm)
    metas.push({
      id: e.id, layer: e.layer, title: e.title ?? e.id, file,
      tags: e.tags ?? ['probe'], priority: 60, updated: '2026-09-15',
      summary: e.summary ?? (e.content ?? '').slice(0, 40), status: e.status ?? 'active',
      scope: 'global',
      ...(e.memory_type ? { memory_type: e.memory_type } : {}),
      ...(e.extraMeta ?? {}),
    })
  }
  const idx = {
    schema: 'harness-memory-container/v1',
    generated_at: new Date().toISOString(),
    source_root: root,
    entry_count: metas.length,
    entries: metas,
    hot_order: hotOrder,
    archive_index: {},
    longterm_tags: {},
    ...extraIndex,
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify(idx, null, 2) + '\n')
  return { root, metas }
}

export function readIndex(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf-8'))
}

export function readFileSafe(p) {
  try { return fs.readFileSync(p, 'utf-8') } catch { return null }
}

export function cleanup(root) { fs.rmSync(root, { recursive: true, force: true }) }

export function log(...args) { console.log(...args) }
