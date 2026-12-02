/**
 * 内容兼容性检查：只允许 Obsidian 和站点都原生支持的 Markdown 子集。
 *
 * 这不是完整的 Markdown 解析器，而是发布前的「契约守卫」：
 * - frontmatter 只允许单行标量；
 * - 正文不允许 wikilink / embed / callout / highlight / comment / block id / inline tag / 原始 HTML；
 * - 图片和站内 .md 链接必须存在；
 * - 单换行只提示，因为 Obsidian 的 Strict line breaks 会把它对齐成 CommonMark。
 *
 * 运行：bun run check:content
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'

const root = process.cwd()
const postsDir = resolve(root, 'content/posts')
const contentDir = resolve(root, 'content')

const ALLOWED_KEYS = new Set(['title', 'publishedAt', 'summary', 'draft', 'slug'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif'])

type Level = 'error' | 'warn' | 'info'

interface Message {
  level: Level
  file: string
  line?: number
  text: string
}

const messages: Message[] = []

function report(level: Level, file: string, text: string, line?: number): void {
  messages.push({ level, file, text, ...(line ? { line } : {}) })
}

function unquote(value: string): string {
  return value.replace(/^['"](.*)['"]$/s, '$1')
}

function splitFrontmatter(source: string): { raw: string; body: string; bodyLineOffset: number } | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)
  if (!match) return null
  return {
    raw: match[1] ?? '',
    body: source.slice(match[0].length),
    // body 第一行在文件中的行号 = frontmatter 占用的行数 + 1。
    bodyLineOffset: match[0].split('\n').length - 1,
  }
}

/**
 * 把代码、行内代码和公式替换成等长空白，保留行号；这样检查只扫正文。
 */
function maskCodeAndMath(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, (text) => text.replace(/[^\n]/g, ' '))
    .replace(/```[\s\S]*$/g, (text) => text.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (text) => ' '.repeat(text.length))
    .replace(/\$\$[\s\S]*?\$\$/g, (text) => text.replace(/[^\n]/g, ' '))
    .replace(/\$[^$\n]+\$/g, (text) => ' '.repeat(text.length))
}

function isExternalLink(link: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(link) || link.startsWith('data:') || link.startsWith('mailto:')
}

function resolveAsset(postPath: string, link: string): string | null {
  let clean = link.replace(/^<|>$/g, '')
  try {
    clean = decodeURI(clean)
  } catch {
    // 非法编码留给下面的存在性检查报错。
  }
  if (isExternalLink(clean)) return null
  return clean.startsWith('/')
    ? join(contentDir, clean.slice(1))
    : resolve(dirname(postPath), clean)
}

function checkFrontmatter(file: string, raw: string): Record<string, string> {
  const fields: Record<string, string> = {}

  for (const [index, line] of raw.split(/\r?\n/).entries()) {
    const lineNo = index + 2
    if (!line.trim()) continue

    if (/^\s*-\s/.test(line)) {
      report('error', file, 'frontmatter 不允许 YAML 列表/序列；只保留单行标量', lineNo)
      continue
    }
    if (/^\s+\S/.test(line)) {
      report('error', file, 'frontmatter 不允许缩进续行；把值写成一行，或删掉多余行', lineNo)
      continue
    }

    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!pair) {
      report('error', file, `无法解析的 frontmatter 行：${line}`, lineNo)
      continue
    }

    const key = pair[1]!
    const value = pair[2]!.trim()
    if (key === 'draft' && /^['"]/.test(value)) {
      report('warn', file, 'draft 用布尔值 true / false；Obsidian 会把它显示成复选框', lineNo)
    }
    if (!ALLOWED_KEYS.has(key)) {
      report('error', file, `frontmatter 字段 "${key}" 站点不支持；可用字段：${[...ALLOWED_KEYS].join(', ')}`, lineNo)
      continue
    }
    if (value.startsWith('[') || value.startsWith('{')) {
      report('error', file, `字段 "${key}" 只能是标量，不能是列表/对象`, lineNo)
      continue
    }
    fields[key] = unquote(value)
  }

  return fields
}

function checkBody(file: string, body: string, lineOffset: number): void {
  const masked = maskCodeAndMath(body)
  const lines = masked.split('\n')

  const comment = /%%[\s\S]*?%%/.exec(masked)
  if (comment) {
    const lineNo = masked.slice(0, comment.index).split('\n').length + lineOffset
    report('error', file, 'Obsidian 注释（%%...%%）站点会显示原文；请删掉', lineNo)
  }

  if (/^```mermaid\b/m.test(body)) {
    report('error', file, 'Mermaid 代码块在 Obsidian 是图，在站点是代码；请改用图片')
  }

  for (const [index, line] of lines.entries()) {
    const lineNo = index + 1 + lineOffset

    if (line.includes('[[')) {
      report('error', file, 'wikilink/embed（[[...]] / ![[...]]）站点不渲染；改用标准 Markdown 链接或图片', lineNo)
    }
    if (/^>\s*\[!/.test(line)) {
      report('error', file, 'Obsidian callout（> [!note]）站点不渲染；改用普通引用', lineNo)
    }
    if (/==[^=\n]+==/.test(line)) {
      report('error', file, 'Obsidian 高亮（==...==）站点不渲染；改用加粗或删除强调', lineNo)
    }
    if (/^\s*\^[A-Za-z][A-Za-z0-9-]*\s*$/.test(line) || /\s\^[A-Za-z][A-Za-z0-9-]*\s*$/.test(line)) {
      report('error', file, 'Obsidian block id（^id）站点会显示原文；请删掉', lineNo)
    }
    if (/(?:^|\s)#[A-Za-z][\w/-]*/.test(line) && !/^\s*#{1,6}\s/.test(line) && !/https?:/.test(line)) {
      report('warn', file, '行内 tag（#tag）在 Obsidian 是标签，在站点只是文本；建议去掉', lineNo)
    }
    if (/<\/?[a-z][^>]*>/i.test(line) && !/<(?:https?:\/\/|mailto:)/i.test(line)) {
      report('error', file, '正文原始 HTML 在 Obsidian 和站点的渲染可能不同；请改用 Markdown', lineNo)
    }
  }

  // 图片：存在、扩展名、alt。
  const imagePattern = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g
  for (const match of masked.matchAll(imagePattern)) {
    const alt = match[1] ?? ''
    const link = match[2] ?? ''
    const target = resolveAsset(file, link)
    if (!target) continue
    if (!existsSync(target)) {
      report('error', file, `图片不存在：${link}`)
      continue
    }
    const extension = extname(target).toLowerCase()
    if (!IMAGE_EXTENSIONS.has(extension)) {
      report('error', file, `图片格式 ${extension || '(无扩展名)'} 站点可能无法显示；用 png/jpg/webp/gif/svg/avif`)
    }
    if (!alt.trim()) {
      report('warn', file, `图片缺少 alt：${link}`)
    }
  }

  // 站内 .md 链接：必须存在；暂不支持 heading 锚点。
  const linkPattern = /(?<!!)\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+\.mdx?(?:#[^)]*)?)\s*\)/g
  for (const match of masked.matchAll(linkPattern)) {
    const link = match[2] ?? ''
    if (isExternalLink(link)) continue
    const [pathPart, hash] = link.split('#', 2)
    const target = resolveAsset(file, pathPart ?? '')
    if (!target) continue
    if (!existsSync(target)) {
      report('error', file, `站内链接目标不存在：${link}`)
    } else if (hash) {
      report('warn', file, `站内 heading 链接暂不支持：${link}`)
    }
    const targetRelative = relative(postsDir, target)
    if (targetRelative.startsWith('..') || targetRelative.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) {
      report('warn', file, `站内链接指向 posts/ 之外，站点不会发布：${link}`)
    }
  }
}

/** 只提示：Strict line breaks 开启后，单换行会按 CommonMark 变成空格。 */
function softBreakCount(body: string): number {
  const lines = body.split('\n')
  let inFence = false
  let count = 0

  const blockStart = (line: string) =>
    /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|\$\$|!\[|<\/?[a-z])/i.test(line)

  for (let index = 0; index < lines.length - 1; index++) {
    const line = lines[index] ?? ''
    const next = lines[index + 1] ?? ''
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence || !line.trim() || !next.trim()) continue
    if (blockStart(line) || blockStart(next)) continue
    if (line.endsWith('  ') || line.endsWith('\\')) continue
    count++
  }

  return count
}

const files = readdirSync(postsDir)
  .filter((name) => ['.md', '.mdx'].includes(extname(name)))
  .sort()

for (const name of files) {
  const file = join(postsDir, name)
  const source = readFileSync(file, 'utf8')
  const frontmatter = splitFrontmatter(source)

  if (!frontmatter) {
    report('error', file, '缺少 frontmatter（--- 开头）')
    continue
  }

  const fields = checkFrontmatter(file, frontmatter.raw)
  const draft = fields.draft === 'true'

  if (!fields.title?.trim()) report('error', file, '缺少 title')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.publishedAt ?? '')) {
    report('error', file, 'publishedAt 必须是 YYYY-MM-DD')
  }
  if (!fields.summary?.trim()) {
    report(draft ? 'info' : 'warn', file, draft ? '草稿可以后补 summary' : 'summary 为空；列表页和搜索结果会少一句介绍')
  }
  if (fields.draft && fields.draft !== 'true' && fields.draft !== 'false') {
    report('error', file, 'draft 只能是 true 或 false')
  }
  if (fields.slug && /\s/.test(fields.slug)) {
    report('error', file, 'slug 不能包含空白')
  }

  checkBody(file, frontmatter.body, frontmatter.bodyLineOffset)

  const soft = softBreakCount(frontmatter.body)
  if (soft > 0) {
    report('info', file, `${soft} 处单换行；已用 Strict line breaks 对齐为 CommonMark 的空格`)
  }
}

const errors = messages.filter((message) => message.level === 'error')
const warnings = messages.filter((message) => message.level === 'warn')
const infos = messages.filter((message) => message.level === 'info')

for (const message of [...errors, ...warnings, ...infos]) {
  const location = relative(root, message.file) + (message.line ? `:${message.line}` : '')
  const label = message.level === 'error' ? 'ERROR' : message.level === 'warn' ? 'WARN ' : 'INFO '
  console.log(`${label} ${location}  ${message.text}`)
}

console.log(`\n检查 ${files.length} 篇：${errors.length} errors, ${warnings.length} warnings, ${infos.length} notes`)
if (errors.length > 0) process.exit(1)
