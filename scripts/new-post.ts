/**
 * 新建文章脚手架：
 *   bun run new "文章标题" [--summary "一句话摘要"] [--publish]
 *
 * 默认创建草稿；加 --publish 直接创建已发布状态。
 * 文件名与 frontmatter 规则与 Obsidian 插件共用 `src/content/post-template.ts`。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { postFileName, postFrontmatter, today } from '../src/content/post-template.ts'

const argv = process.argv.slice(2)
const titleParts: string[] = []
let summary = ''
let draft = true

for (let index = 0; index < argv.length; index++) {
  const arg = argv[index]!
  if (arg === '--summary' || arg === '-s') {
    summary = argv[++index] ?? ''
    continue
  }
  if (arg === '--publish') {
    draft = false
    continue
  }
  titleParts.push(arg)
}

const title = titleParts.join(' ').trim()
if (!title) {
  console.error('用法：bun run new "文章标题" [--summary "一句话摘要"] [--publish]')
  process.exit(1)
}

const postsDir = resolve('content/posts')
mkdirSync(postsDir, { recursive: true })

const fileName = postFileName(title)
const base = fileName.replace(/\.md$/, '')
let file = resolve(postsDir, fileName)
for (let index = 2; existsSync(file); index++) {
  file = resolve(postsDir, `${base}-${index}.md`)
}

mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, postFrontmatter({ title, summary, date: today(), draft }))
console.log(`${draft ? '已创建草稿' : '已创建文章'}：${file}`)
if (draft) console.log('写完后删掉 frontmatter 里的 draft，或运行 bun run new --publish 新建已发布文章。')
