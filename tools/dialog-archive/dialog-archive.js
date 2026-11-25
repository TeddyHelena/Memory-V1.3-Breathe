#!/usr/bin/env node
/**
 * Helena 对话全量归档（增量版）
 * 扫描 ~/.dsh/sessions 下所有工作区的会话原始日志（session.jsonl.zstd），
 *  1. raw/       —— 原始 zstd 原样复制，一字不改（用户硬要求：全部保留）
 *  2. transcripts/ —— 解码成人话版 md，逐条消息完整保留（非摘要）
 *  3. INDEX.md   —— 全量索引表
 * 增量依据：zstd 文件的 (mtimeMs, size)，记录在状态文件，变了才处理。
 */
const { zstdDecompressSync } = require('node:zlib')
const fs = require('fs')
const path = require('path')

const HOME = process.env.HOME || '/Users/admin'
const SESSIONS_ROOT = path.join(HOME, '.dsh/sessions')
const VAULT = path.join(HOME, 'Documents/Obsidian Vault')
const OUT_ROOT = path.join(VAULT, '06_对话档案')
const STATE_FILE = path.join(__dirname, '.archive-state.json')
const LOG_FILE = path.join(__dirname, 'archive.log')
const EXCLUDE_FILE = path.join(__dirname, '.archive-exclude.txt')

/**
 * 排除名单：按会话 ID 整条跳过归档（一行一个；# 开头是注释）。
 *
 * 为什么要有（2026-11-25 加）：有些对话是**未定型的探讨**，用户明确要求"先不要
 * 放在记忆里"。但归档任务是全量扫描 ~/.dsh/sessions，没有这层就会照收。
 *
 * 纪律：命中的会话**不写 raw、不写 transcript、也不记 state**——
 *   不记 state 是有意的：将来把它从名单里删掉，下一轮还能补档，不会变成永久黑洞。
 */
function loadExcludes() {
  const set = new Set()
  try {
    for (const line of fs.readFileSync(EXCLUDE_FILE, 'utf8').split('\n')) {
      const v = line.trim()
      if (!v || v.startsWith('#')) continue
      set.add(v)
    }
  } catch { /* 没有名单文件 = 不排除任何人 */ }
  return set
}

function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`
  fs.appendFileSync(LOG_FILE, line + '\n')
  console.log(line)
}

/** 解码 zstd 帧拼接 + jsonl 解析（复用原 extract.js 逻辑） */
function scanFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset + 4 <= buffer.length) {
    const start = offset
    if (buffer.readUInt32LE(offset) !== 0xFD2FB528) throw new Error('bad magic at ' + offset)
    offset += 4
    const descriptor = buffer.readUInt8(offset); offset += 1
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    for (;;) {
      const blockHeader = buffer.readUIntLE(offset, 3); offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) offset += 4
    frames.push({ start, end: offset })
  }
  return frames
}

function decodeFile(file) {
  const buf = fs.readFileSync(file)
  const frames = scanFrames(buf)
  let out = Buffer.alloc(0)
  for (const f of frames) out = Buffer.concat([out, zstdDecompressSync(buf.subarray(f.start, f.end))])
  return out.toString('utf8').split('\n').filter(l => l.trim()).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

function contentText(c) {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map(s => {
    if (typeof s === 'string') return s
    if (s && s.type === 'text') return s.text || ''
    if (s && s.text) return s.text
    if (s && s.type === 'tool_call') return `[工具调用 ${s.name || s.tool_name || ''}]`
    if (s && s.type === 'tool_result') return `[工具结果]`
    return ''
  }).filter(Boolean).join('\n')
  if (c && c.text) return c.text
  return JSON.stringify(c)
}

function extractDialogue(events) {
  const out = []
  let title = null, createdAt = null, preset = null
  for (const e of events) {
    if (e.type === 'session') { createdAt = e.createdAt; preset = e.agentPreset }
    if (e.type === 'session/title') title = e.title || (e.data && e.data.title) || (e.data && e.data.text)
    if (e.type === 'user/message') {
      const text = contentText(e.data ? e.data.content : e.content)
      if (text && text.trim()) out.push({ role: 'user', text })
    }
    if (e.type === 'assistant/message') {
      const d = e.data
      const text = contentText(d ? (d.message ? d.message.content : d.content) : e.content)
      if (text && text.trim()) out.push({ role: 'assistant', text })
    }
  }
  return { title, createdAt, preset, msgs: out }
}

/** 工作区目录名 → 可读名：优先查 DSH workspace 注册表，兜底启发式 */
let WS_TABLE = null
function loadWsTable() {
  if (WS_TABLE) return WS_TABLE
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(HOME, '.dsh/storages/workspace.json'), 'utf8'))
    const map = {}
    for (const w of Object.values(raw.tables.workspaces || {})) {
      const enc = '--' + w.path.replace(/^\//, '').replaceAll('/', '-').replaceAll(' ', '~0020') + '--'
      map[enc] = w.title || w.path.split('/').pop()
    }
    WS_TABLE = map
  } catch { WS_TABLE = {} }
  return WS_TABLE
}

function wsName(dir) {
  const table = loadWsTable()
  if (table[dir]) return table[dir]
  // 兜底：去掉首尾 --，~0020 还原空格，- 当路径分隔取最后一段
  const pathStr = dir.replace(/^--/, '').replace(/--$/, '').replace(/~0020/g, ' ')
  return pathStr.replaceAll('-', '/').split('/').filter(Boolean).pop() || pathStr
}

function fmt(ts) {
  if (!ts) return null
  const d = new Date(ts)
  if (isNaN(d.getTime())) return null
  return d
}

function fmtLocal(ts) {
  const d = fmt(ts)
  if (!d) return '?'
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 标题清洗为文件名安全片段 */
function safeTitle(t, max = 40) {
  if (!t) return '无标题'
  const s = String(t).replace(/[\\/:*?"<>|\s]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
  return s.slice(0, max) || '无标题'
}

function main() {
  fs.mkdirSync(path.join(OUT_ROOT, 'raw'), { recursive: true })
  fs.mkdirSync(path.join(OUT_ROOT, 'transcripts'), { recursive: true })
  const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {}
  const EXCLUDE = loadExcludes()
  const indexRows = []
  let newCount = 0, rawCount = 0

  for (const dir of fs.readdirSync(SESSIONS_ROOT)) {
    const sdir = path.join(SESSIONS_ROOT, dir)
    let st
    try { st = fs.statSync(sdir) } catch { continue }
    if (!st.isDirectory()) continue
    const wname = wsName(dir)
    for (const s of fs.readdirSync(sdir)) {
      const file = path.join(sdir, s)
      let zstdFile = null
      try {
        if (fs.statSync(file).isDirectory()) {
          const inner = fs.readdirSync(file).find(f => f.endsWith('.zstd'))
          if (!inner) continue
          zstdFile = path.join(file, inner)
        } else if (file.endsWith('.zstd')) {
          zstdFile = file
        } else continue
      } catch { continue }
      if (!zstdFile) continue

      const fst = fs.statSync(zstdFile)
      const key = zstdFile
      const prev = state[key]
      if (prev && prev.mtimeMs === fst.mtimeMs && prev.size === fst.size) continue // 未变化，跳过

      // 0) 排除名单：整条跳过（不写 raw、不写 transcript、不记 state）
      const sessionId = path.basename(path.dirname(zstdFile))
      if (EXCLUDE.has(sessionId)) { log('跳过（排除名单）:', sessionId); continue }

      // 1) raw 原样复制（全量保留）
      const rawDir = path.join(OUT_ROOT, 'raw', wname)
      fs.mkdirSync(rawDir, { recursive: true })
      fs.copyFileSync(zstdFile, path.join(rawDir, `${sessionId}.jsonl.zstd`))
      rawCount++

      // 2) 解码 + transcript
      let events
      try { events = decodeFile(zstdFile) } catch (e) {
        log('解码失败，仅存 raw:', sessionId, e.message)
        state[key] = { mtimeMs: fst.mtimeMs, size: fst.size }
        continue
      }
      const d = extractDialogue(events)
      const ctime = fmt(d.createdAt)
      if (!d.msgs.length) { state[key] = { mtimeMs: fst.mtimeMs, size: fst.size }; continue } // 空会话只留 raw
      const datePart = ctime ? `${ctime.getFullYear()}${String(ctime.getMonth() + 1).padStart(2, '0')}${String(ctime.getDate()).padStart(2, '0')}` : '未知日期'
      const timePart = ctime ? `${String(ctime.getHours()).padStart(2, '0')}${String(ctime.getMinutes()).padStart(2, '0')}` : ''
      const monthDir = ctime ? `${ctime.getFullYear()}-${String(ctime.getMonth() + 1).padStart(2, '0')}` : '未知'
      const tDir = path.join(OUT_ROOT, 'transcripts', monthDir)
      fs.mkdirSync(tDir, { recursive: true })

      let fname = `${datePart}_${timePart}_${safeTitle(d.title)}.md`
      let n = 1
      while (fs.existsSync(path.join(tDir, fname))) fname = `${datePart}_${timePart}_${safeTitle(d.title)}_${++n}.md`

      const md = [
        `# ${d.title || sessionId}`,
        `- 会话ID: ${sessionId}`,
        `- 工作区: ${wname}`,
        `- 时间: ${fmtLocal(ctime)}`,
        `- 预设: ${d.preset || '?'}`,
        `- 消息数: ${d.msgs.length}`,
        `- 原始文件: raw/${wname}/${sessionId}.jsonl.zstd`,
        '',
        '---',
        ''
      ]
      let lastRole = null
      for (const m of d.msgs) {
        if (m.role === lastRole) md.push('')
        md.push(`### ${m.role === 'user' ? '👤 用户' : '🤖 助手'}`)
        md.push('')
        md.push(m.text)
        md.push('')
        lastRole = m.role
      }
      fs.writeFileSync(path.join(tDir, fname), md.join('\n'))

      indexRows.push({
        time: fmtLocal(ctime),
        month: monthDir,
        file: `${monthDir}/${fname}`,
        title: d.title || '(无)',
        preset: d.preset || '-',
        userMsgs: d.msgs.filter(m => m.role === 'user').length,
        totalMsgs: d.msgs.length,
        ws: wname
      })
      newCount++
      state[key] = { mtimeMs: fst.mtimeMs, size: fst.size }
    }
  }

  // 3) 全量重建 INDEX.md
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))
  // 读已有 transcripts 补全索引（含历史未入库的）
  const known = new Set(indexRows.map(r => r.file))
  const tRoot = path.join(OUT_ROOT, 'transcripts')
  for (const month of fs.readdirSync(tRoot)) {
    const mdir = path.join(tRoot, month)
    if (!fs.statSync(mdir).isDirectory()) continue
    for (const f of fs.readdirSync(mdir)) {
      if (!f.endsWith('.md')) continue
      const rel = `${month}/${f}`
      if (known.has(rel)) continue
      const head = fs.readFileSync(path.join(mdir, f), 'utf8').split('\n').slice(0, 6)
      const title = (head[0] || '').replace(/^#\s*/, '') || f
      const timeL = head.find(l => l.startsWith('- 时间:')) || ''
      const totalL = head.find(l => l.startsWith('- 消息数:')) || ''
      indexRows.push({
        time: (timeL || '- 时间: ?').replace('- 时间:', '').trim(),
        month,
        file: rel,
        title,
        preset: (head.find(l => l.startsWith('- 预设:')) || '').replace('- 预设:', '').trim() || '-',
        userMsgs: '?',
        totalMsgs: (totalL || '').replace('- 消息数:', '').trim() || '?',
        ws: (head.find(l => l.startsWith('- 工作区:')) || '').replace('- 工作区:', '').trim() || '-'
      })
    }
  }
  indexRows.sort((a, b) => a.time.localeCompare(b.time))
  const idx = [
    '# Helena 对话全量档案索引',
    '',
    '> 原始对话全量归档（raw 原样保留 + transcripts 人话版），由定时任务自动维护。',
    '> 更新: ' + new Date().toISOString(),
    '',
    '| 时间 | 工作区 | 标题 | 预设 | 用户 | 总消息 | 文件 |',
    '|---|---|---|---|---|---|---|'
  ]
  for (const r of indexRows) idx.push(`| ${r.time} | ${r.ws} | ${r.title} | ${r.preset} | ${r.userMsgs} | ${r.totalMsgs} | [[${r.file.replace(/\.md$/, '')}]] |`)
  fs.writeFileSync(path.join(OUT_ROOT, 'INDEX.md'), idx.join('\n'))

  log(`归档完成：新增 raw ${rawCount} 个，新增 transcript ${newCount} 个，索引共 ${indexRows.length} 条`)
}

main()
