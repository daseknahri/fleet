#!/usr/bin/env node
// i18n key-parity check for Gestion Auto.
//
// Why a real tokenizer: Arabic blocks in admin/frontend pack many keys
// per line (`KEY: '...', KEY2: '...'`), so a line-anchored grep counts
// only the first key of each line and reports hundreds of phantom
// "missing" Arabic keys (2026-12-15 gap hunt: 396 reported, see
// hardening-r29 record). This script tokenizes strings, template
// literals (including ${...} expressions) and comments, then parses
// the LocalizedStrings object / backend `export const xx = {...}`
// object properly, so inline keys count.
//
// Usage: node scripts/check-i18n-parity.mjs [repoRoot]
// Exit 1 if any language is missing a key present in another, if a
// value is an empty string, or if {placeholder} sets differ per key.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LANGS = ['fr', 'en', 'ar', 'es']

function tokenize(src) {
  const tokens = []
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i += 1; continue }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i += 1; continue }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1; i += 2; continue }
    if (c === "'" || c === '"') {
      const quote = c; i += 1; let value = ''
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') { value += src[i + 1] ?? ''; i += 2 } else { value += src[i]; i += 1 }
      }
      i += 1
      tokens.push({ type: 'string', value })
      continue
    }
    if (c === '`') {
      i += 1; let value = ''
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') { value += src[i + 1] ?? ''; i += 2; continue }
        if (src[i] === '$' && src[i + 1] === '{') {
          // Skip the ${...} expression, balancing braces and strings.
          let depth = 1; i += 2
          while (i < n && depth > 0) {
            const d = src[i]
            if (d === "'" || d === '"' || d === '`') {
              const q = d; i += 1
              while (i < n && src[i] !== q) { if (src[i] === '\\') i += 1; i += 1 }
              i += 1; continue
            }
            if (d === '{') depth += 1
            if (d === '}') depth -= 1
            i += 1
          }
          value += '${}'
          continue
        }
        value += src[i]; i += 1
      }
      i += 1
      tokens.push({ type: 'string', value })
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j += 1
      tokens.push({ type: 'ident', value: src.slice(i, j) })
      i = j
      continue
    }
    tokens.push({ type: 'punct', value: c })
    i += 1
  }
  return tokens
}

// Parse an object literal starting at tokens[start] === '{'.
// Returns { entries: Map<key, {value:string|null, object:Map|null}>, next }
function parseObject(tokens, start) {
  const entries = new Map()
  let i = start + 1
  while (i < tokens.length) {
    const t = tokens[i]
    if (t.type === 'punct' && t.value === '}') return { entries, next: i + 1 }
    if (t.type === 'punct' && t.value === ',') { i += 1; continue }
    if (t.type !== 'ident' && t.type !== 'string') { i += 1; continue }
    const key = t.value
    i += 1
    if (!(tokens[i]?.type === 'punct' && tokens[i]?.value === ':')) continue
    i += 1 // skip ':'
    if (tokens[i]?.type === 'punct' && tokens[i]?.value === '{') {
      const sub = parseObject(tokens, i)
      entries.set(key, { value: null, object: sub.entries })
      i = sub.next
    } else {
      // Expression value: collect string parts until ',' or '}' at depth 0.
      let value = ''
      let sawString = false
      let depth = 0
      while (i < tokens.length) {
        const v = tokens[i]
        if (depth === 0 && v.type === 'punct' && (v.value === ',' || v.value === '}')) break
        if (v.type === 'punct' && '([{'.includes(v.value)) depth += 1
        if (v.type === 'punct' && ')]}'.includes(v.value)) depth -= 1
        if (v.type === 'string') { value += v.value; sawString = true }
        i += 1
      }
      entries.set(key, { value: sawString ? value : null, object: null })
    }
  }
  return { entries, next: i }
}

function langBlocksFromFile(file) {
  const tokens = tokenize(fs.readFileSync(file, 'utf8'))
  // admin/frontend: new LocalizedStrings({ fr: {...}, ... })
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type === 'ident' && tokens[i].value === 'LocalizedStrings'
      && tokens[i + 1]?.type === 'punct' && tokens[i + 1]?.value === '('
      && tokens[i + 2]?.type === 'punct' && tokens[i + 2]?.value === '{') {
      const open = i + 2
      const { entries } = parseObject(tokens, open)
      const blocks = {}
      for (const lang of LANGS) {
        if (entries.has(lang) && entries.get(lang).object) blocks[lang] = entries.get(lang).object
      }
      return Object.keys(blocks).length ? blocks : null
    }
  }
  // frontend sentence tables: Record<DisclosureLanguage, {...}>
  // shaped as { fr: {...}, ar: {...}, en: {...}, es: {...} }
  // (analyticsDisclosure.ts, R33) - same parity contract.
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type === 'punct' && tokens[i].value === '{') {
      const { entries } = parseObject(tokens, i)
      const blocks = {}
      for (const lang of LANGS) {
        if (entries.has(lang) && entries.get(lang).object) blocks[lang] = entries.get(lang).object
      }
      if (Object.keys(blocks).length === LANGS.length) return blocks
    }
  }
  // backend: export const fr = { ... } (one language per file)
  const base = path.basename(file, '.ts')
  if (LANGS.includes(base)) {
    const eq = tokens.findIndex((t) => t.type === 'punct' && t.value === '=')
    const open = tokens.findIndex((t, j) => j > eq && t.type === 'punct' && t.value === '{')
    if (open !== -1) return { [base]: parseObject(tokens, open).entries }
  }
  return null
}

function placeholders(value) {
  if (typeof value !== 'string') return null
  return [...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]).sort().join(',')
}

export function checkParity(root) {
  const groups = [
    { name: 'admin', dir: path.join(root, 'admin/src/lang'), perFile: true },
    { name: 'frontend', dir: path.join(root, 'frontend/src/lang'), perFile: true },
    { name: 'backend', dir: path.join(root, 'backend/src/lang'), perFile: false },
  ]
  const problems = []
  const summary = {}
  for (const group of groups) {
    if (!fs.existsSync(group.dir)) { problems.push(`${group.name}: lang dir missing: ${group.dir}`); continue }
    const files = fs.readdirSync(group.dir).filter((f) => f.endsWith('.ts')).sort()
    // backend: merge the four per-language files into one comparison.
    const units = []
    if (group.perFile) {
      for (const f of files) {
        const blocks = langBlocksFromFile(path.join(group.dir, f))
        if (blocks) units.push({ label: `${group.name}/${f}`, blocks })
        else problems.push(`${group.name}/${f}: no LocalizedStrings language blocks parsed (skipped file would hide missing keys)`)
      }
    } else {
      const blocks = {}
      for (const f of files) {
        const b = langBlocksFromFile(path.join(group.dir, f))
        if (b) Object.assign(blocks, b)
      }
      if (Object.keys(blocks).length) units.push({ label: group.name, blocks })
    }
    summary[group.name] = { files: units.length, keys: {}, missing: 0 }
    for (const lang of LANGS) summary[group.name].keys[lang] = 0
    for (const unit of units) {
      const union = new Set()
      for (const lang of LANGS) {
        const block = unit.blocks[lang]
        if (!block) { problems.push(`${unit.label}: language '${lang}' block missing entirely`); continue }
        summary[group.name].keys[lang] += block.size
        for (const k of block.keys()) union.add(k)
      }
      for (const lang of LANGS) {
        const block = unit.blocks[lang]
        if (!block) continue
        for (const key of union) {
          if (!block.has(key)) {
            problems.push(`${unit.label}: '${lang}' missing key ${key}`)
            summary[group.name].missing += 1
          }
        }
        for (const [key, entry] of block) {
          if (entry.value === ''
            && !LANGS.every((l) => unit.blocks[l]?.get(key)?.value === '')) {
            problems.push(`${unit.label}: '${lang}' key ${key} is an empty string`)
          }
        }
      }
      // Placeholder parity vs the first language that has the key.
      for (const key of union) {
        let reference = null
        for (const lang of LANGS) {
          const entry = unit.blocks[lang]?.get(key)
          if (!entry || entry.value === null) continue
          const ph = placeholders(entry.value)
          if (reference === null) reference = { lang, ph }
          else if (ph !== reference.ph) {
            problems.push(`${unit.label}: key ${key} placeholders differ: ${reference.lang}={${reference.ph}} ${lang}={${ph}}`)
          }
        }
      }
    }
  }
  return { problems, summary }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
if (isMain) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const { problems, summary } = checkParity(root)
  for (const [name, s] of Object.entries(summary)) {
    console.log(`${name}: ${s.files} unit(s), keys fr=${s.keys.fr} en=${s.keys.en} ar=${s.keys.ar} es=${s.keys.es}, missing=${s.missing}`)
  }
  if (problems.length) {
    console.error(`\ni18n parity FAILED (${problems.length} problem(s)):`)
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log('i18n parity OK: fr/en/ar/es key sets, empty values and {placeholders} all match.')
}
