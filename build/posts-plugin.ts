import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import type { Plugin } from 'vite'
import { siteImagePath } from '../src/content/image-path.ts'

const VIRTUAL_ID = 'virtual:posts'
const RESOLVED_ID = '\0' + VIRTUAL_ID

function parseFrontmatter(source: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)
  if (!match) return {}

  const data: Record<string, string> = {}
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line)
    if (!pair) continue
    data[pair[1]] = pair[2].trim().replace(/^['"](.*)['"]$/, '$1')
  }
  return data
}

export interface PostIndexEntry {
  slug: string
  title: string
  date: string
  summary: string
  image?: string
  /** 社交平台不认 AVIF，有同名 PNG 时用它做 og:image。 */
  socialImage?: string
  modulePath: string
}

/**
 * 正文首图现在多是 AVIF，分享卡片却只被 WebP/JPEG/PNG 支持。
 * 转换时保留的同名 PNG 正好可以复用；没有就交给页面的默认预览图。
 */
function socialImageFor(image: string): string | undefined {
  const png = image.replace(/\.(?:avif|webp)$/i, '.png')
  if (png === image) return image
  return existsSync(resolve(process.cwd(), 'content', png.replace(/^\//, ''))) ? png : undefined
}

export function readIndex(dir: string, options: { includeDrafts?: boolean } = {}): PostIndexEntry[] {
  return readdirSync(dir)
    .filter((file) => ['.md', '.mdx'].includes(extname(file)))
    .flatMap<PostIndexEntry>((file) => {
      const source = readFileSync(resolve(dir, file), 'utf8')
      const frontmatter = parseFrontmatter(source)
      // 草稿留在仓库里但不进索引，因此不会出现在列表、RSS、sitemap 和静态路由里。
      if (!options.includeDrafts && frontmatter.draft === 'true') return []
      const slug = frontmatter.slug || basename(file, extname(file))
      // Obsidian 里写的是 `../images/…`（预览能看），统一归一成站点用的 `/images/…`。
      const image = [...source.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)/g)]
        .map((match) => siteImagePath(match[1]))
        .find((path) => path.startsWith('/images/'))
      const socialImage = image ? socialImageFor(image) : undefined
      return [{
        slug,
        title: frontmatter.title || slug,
        date: frontmatter.publishedAt || '',
        summary: frontmatter.summary || '',
        ...(image ? { image } : {}),
        ...(socialImage ? { socialImage } : {}),
        modulePath: `/content/posts/${file}`,
      }]
    })
    .sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * 构建期读取文章 frontmatter，产出 `virtual:posts` 索引。
 * 正文不在这里读取，由 `import.meta.glob('?raw')` 按需懒加载。
 */
export function posts(dir = 'content/posts'): Plugin {
  const absolute = resolve(process.cwd(), dir)
  // 开发服务器把草稿也放进索引，作者才能预览还没发布的文章；生产构建仍排除。
  let includeDrafts = false
  return {
    name: 'blog:posts',
    configResolved(config) {
      includeDrafts = config.command === 'serve'
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, context) {
        const bundle = context.bundle
        const posts = readIndex(absolute, { includeDrafts })
        const routePath = (slug: string) => encodeURI(`/blog/${slug}`)
        const findChunk = (sourcePath: string, base: string) =>
          bundle &&
          Object.values(bundle).find(
            (entry) =>
              entry.type === 'chunk' &&
              (Object.keys(entry.modules).some((id) => id.split('?')[0]?.endsWith(sourcePath)) ||
                entry.name === base ||
                entry.fileName.split('/').at(-1)?.startsWith(`${base}-`)),
          )
        const imageByPath = Object.fromEntries(
          posts
            .filter((post) => post.image)
            .map((post) => [routePath(post.slug), post.image]),
        )
        const postRouteChunk = findChunk('/src/routes/post.tsx', 'post')
        const chunkByPath: Record<string, string[]> = {}
        const addChunks = (path: string, chunks: Array<string | undefined>) => {
          const files = chunks.filter((file): file is string => Boolean(file))
          if (files.length) chunkByPath[path] = files
        }
        for (const [path, file] of [
          ['/', 'blog'],
          ['/blog', 'blog'],
          ['/projects', 'projects'],
          ['/about', 'about'],
        ]) {
          const chunk = findChunk(`/src/routes/${file}.tsx`, file)
          addChunks(path, [chunk ? `/${chunk.fileName}` : undefined])
        }
        for (const post of posts) {
          const file = post.modulePath.split('/').at(-1)
          if (!file) continue
          const base = file.replace(/\.(md|mdx)$/, '')
          const bodyChunk = findChunk(`/content/posts/${file}`, base)
          addChunks(routePath(post.slug), [
            postRouteChunk ? `/${postRouteChunk.fileName}` : undefined,
            bodyChunk ? `/${bodyChunk.fileName}` : undefined,
          ])
        }
        const script = `(()=>{const images=${JSON.stringify(imageByPath)};const chunks=${JSON.stringify(chunkByPath)};const path=location.pathname.replace(/\\/$/,'')||'/';const image=images[path];if(image){const link=document.createElement('link');link.rel='preload';link.as='image';link.href=image;link.setAttribute('fetchpriority','high');link.dataset.postImagePreload='';document.head.append(link)}for(const chunk of chunks[path]||[]){const link=document.createElement('link');link.rel='modulepreload';link.href=chunk;document.head.append(link)}})()`
        return [{ tag: 'script', children: script, injectTo: 'head' }]
      },
    },
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_ID
      return null
    },
    load(id) {
      if (id !== RESOLVED_ID) return null
      return `export const posts = ${JSON.stringify(readIndex(absolute, { includeDrafts }))}`
    },
  }
}
