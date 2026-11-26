import {
  App,
  Editor,
  MarkdownFileInfo,
  MarkdownView,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  normalizePath,
} from 'obsidian'
import {
  imageSlug,
  postFileName,
  postFrontmatter,
  relativeVaultPath,
  today,
} from '../../src/content/post-template'

interface BlogAuthorSettings {
  /** 文章目录（相对 vault 根）。 */
  postsFolder: string
  /** 图片目录（相对 vault 根），构建时映射成站点的 /images/。 */
  imagesFolder: string
  /** `bun run dev` 的地址，「打开本地预览」用它拼文章 URL。 */
  previewBaseUrl: string
}

const DEFAULT_SETTINGS: BlogAuthorSettings = {
  postsFolder: 'posts',
  imagesFolder: 'images',
  previewBaseUrl: 'http://localhost:5173',
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
}

const CHECK_ICONS = { ok: '✓', warn: '!', error: '✕' } as const
type CheckLevel = keyof typeof CHECK_ICONS

interface CheckItem {
  level: CheckLevel
  text: string
}

function isImage(file: File): boolean {
  return file.type.startsWith('image/')
}

function imageExtension(file: File): string {
  const byMime = IMAGE_EXTENSIONS[file.type]
  if (byMime) return byMime
  const byName = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]
  return byName ? byName.toLowerCase() : 'png'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function frontmatterOf(app: App, file: TFile): Record<string, unknown> | undefined {
  return app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined
}

function isDraft(frontmatter: Record<string, unknown> | undefined): boolean {
  return frontmatter?.draft === true || frontmatter?.draft === 'true'
}

/** 相对文章解析图片路径；手写 norm 因为插件的移动端构建不保证有 node:path。 */
function resolveVaultPath(file: TFile, link: string): string {
  const raw = link.startsWith('/') ? link.slice(1) : `${file.parent?.path ?? ''}/${link}`
  const parts: string[] = []
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return normalizePath(parts.join('/'))
}

/** 正文里指向本地 vault 的图片链接，解析成 vault 路径。 */
function localImagePaths(file: TFile, text: string): string[] {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  const paths: string[] = []

  for (const match of body.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)/g)) {
    const link = match[1]?.replace(/^<|>$/g, '')
    if (!link || /^(?:[a-z]+:)?\/\//i.test(link) || link.startsWith('data:')) continue
    paths.push(resolveVaultPath(file, link))
  }
  return paths
}

/** 中文按字、英文按词估算阅读时间；只用于状态栏，不需要精确。 */
function readingStats(text: string): { chars: number; minutes: number } {
  const body = text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')

  const cjk = (body.match(/[\u3400-\u9fff]/g) ?? []).length
  const words = (body.match(/[A-Za-z0-9]+/g) ?? []).length
  return {
    chars: cjk + words,
    minutes: Math.max(1, Math.round(cjk / 300 + words / 200)),
  }
}

/**
 * 写作插件：新建文章、粘贴图片落盘、草稿开关、发布前检查、本地预览。
 *
 * 图片链接写成相对路径（`../images/<slug>/x.png`），Obsidian 能直接预览；
 * 站点构建时由 `src/content/image-path.ts` 归一成 `/images/…`。
 */
export default class BlogAuthorPlugin extends Plugin {
  settings: BlogAuthorSettings = { ...DEFAULT_SETTINGS }
  private statusEl: HTMLElement | null = null
  private statusTimer = 0

  async onload(): Promise<void> {
    // 兼容遗留的 .mdx：注册后这类文件也能按 Markdown 打开，而不是交给系统。
    this.registerExtensions(['mdx'], 'markdown')
    await this.loadSettings()
    this.addSettingTab(new BlogAuthorSettingTab(this.app, this))

    this.addCommand({
      id: 'new-post',
      name: '新建博客文章',
      callback: () => new NewPostModal(this.app, this).open(),
    })
    this.addCommand({
      id: 'toggle-draft',
      name: '切换草稿状态（发布 / 撤回）',
      callback: () => {
        const file = this.activePost()
        if (!file) return new Notice('请先打开 posts/ 下的一篇文章')
        void this.toggleDraft(file)
      },
    })
    this.addCommand({
      id: 'check-post',
      name: '检查当前文章',
      callback: () => {
        const file = this.activePost()
        if (!file) return new Notice('请先打开 posts/ 下的一篇文章')
        new CheckPostModal(this.app, this, file).open()
      },
    })
    this.addCommand({
      id: 'open-preview',
      name: '打开本地预览',
      callback: () => {
        const file = this.activePost()
        if (!file) return new Notice('请先打开 posts/ 下的一篇文章')
        this.openPreview(file)
      },
    })

    this.registerEvent(
      this.app.workspace.on('editor-paste', (event, editor, info) => {
        void this.handlePaste(event, editor, info)
      }),
    )
    this.registerEvent(
      this.app.workspace.on('editor-drop', (event, editor, info) => {
        void this.handleDrop(event, editor, info)
      }),
    )

    this.statusEl = this.addStatusBarItem()
    this.statusEl.addClass('blog-author-status')
    this.registerEvent(this.app.workspace.on('file-open', () => this.scheduleStatus()))
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.scheduleStatus()))
    this.registerEvent(this.app.workspace.on('editor-change', () => this.scheduleStatus()))
    this.register(() => window.clearTimeout(this.statusTimer))
    this.scheduleStatus()
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData())
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings)
  }

  isPostFile(file: TFile): boolean {
    const folder = normalizePath(this.settings.postsFolder)
    return (file.extension === 'md' || file.extension === 'mdx') && file.path.startsWith(`${folder}/`)
  }

  activePost(): TFile | null {
    const file = this.app.workspace.getActiveFile()
    return file && this.isPostFile(file) ? file : null
  }

  slugFor(file: TFile): string {
    const slug = frontmatterOf(this.app, file)?.slug
    return typeof slug === 'string' && slug.trim() ? slug.trim() : file.basename
  }

  /** 创建文章并返回相对路径；失败时提示并返回 null。 */
  async createPost(input: {
    title: string
    summary: string
    draft: boolean
  }): Promise<string | null> {
    const folder = normalizePath(this.settings.postsFolder)
    await this.ensureFolder(folder)

    const base = postFileName(input.title).replace(/\.md$/, '')
    let path = normalizePath(`${folder}/${base}.md`)
    for (let index = 2; this.app.vault.getAbstractFileByPath(path); index++) {
      path = normalizePath(`${folder}/${base}-${index}.md`)
    }

    try {
      await this.app.vault.create(
        path,
        postFrontmatter({
          title: input.title,
          summary: input.summary,
          date: today(),
          draft: input.draft,
        }),
      )
      return path
    } catch (error) {
      new Notice(`创建文章失败：${errorMessage(error)}`)
      return null
    }
  }

  async toggleDraft(file: TFile): Promise<void> {
    let next = false
    await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
      next = !isDraft(frontmatter)
      if (next) frontmatter.draft = true
      else delete frontmatter.draft
    })
    new Notice(next ? '已标记为草稿，不会出现在站点里' : '已发布：下次构建会出现在列表和 RSS 里')
    this.scheduleStatus()
  }

  previewUrl(file: TFile): string {
    const base = this.settings.previewBaseUrl.trim().replace(/\/+$/, '')
    return `${base}/blog/${encodeURIComponent(this.slugFor(file))}`
  }

  openPreview(file: TFile): void {
    const draft = isDraft(frontmatterOf(this.app, file))
    window.open(this.previewUrl(file), '_blank')
    new Notice(
      draft
        ? '草稿也能在本地 dev 里预览；如果打不开，先在终端运行 bun run dev'
        : '已打开本地预览；如果打不开，先在终端运行 bun run dev',
    )
  }

  /** 发布前检查：标题、摘要、日期、图片是否存在、草稿状态。 */
  async checkPost(file: TFile): Promise<CheckItem[]> {
    const frontmatter = frontmatterOf(this.app, file)
    const items: CheckItem[] = []
    const text = await this.app.vault.read(file)

    if (!frontmatter?.title || !String(frontmatter.title).trim()) {
      items.push({ level: 'error', text: '缺少标题（frontmatter.title）' })
    } else {
      items.push({ level: 'ok', text: `标题：${String(frontmatter.title)}` })
    }

    if (!frontmatter?.summary || !String(frontmatter.summary).trim()) {
      items.push({ level: 'warn', text: '摘要为空；列表页和搜索结果会少一句介绍' })
    } else {
      items.push({ level: 'ok', text: '摘要已填写' })
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(frontmatter?.publishedAt ?? ''))) {
      items.push({ level: 'warn', text: '发布日期格式不是 YYYY-MM-DD' })
    }

    items.push(
      isDraft(frontmatter)
        ? { level: 'warn', text: '当前是草稿：不会进入列表、RSS、sitemap' }
        : { level: 'ok', text: '已发布：构建后会进入站点' },
    )

    const images = localImagePaths(file, text)
    const missing = images.filter((path) => !this.app.vault.getAbstractFileByPath(path))
    if (missing.length > 0) {
      for (const path of missing) items.push({ level: 'error', text: `图片不存在：${path}` })
    } else if (images.length > 0) {
      items.push({ level: 'ok', text: `${images.length} 张本地图片都能找到` })
    } else {
      items.push({ level: 'ok', text: '正文没有本地图片' })
    }

    const { chars, minutes } = readingStats(text)
    items.push({ level: 'ok', text: `${chars.toLocaleString('zh-CN')} 字，约 ${minutes} 分钟阅读` })

    return items
  }


  private scheduleStatus(): void {
    window.clearTimeout(this.statusTimer)
    this.statusTimer = window.setTimeout(() => this.updateStatusBar(), 150)
  }

  private updateStatusBar(): void {
    if (!this.statusEl) return
    const view = this.app.workspace.getActiveViewOfType(MarkdownView)
    const file = view?.file
    if (!view || !file || !this.isPostFile(file)) {
      this.statusEl.setText('')
      this.statusEl.removeAttribute('aria-label')
      return
    }

    const { chars, minutes } = readingStats(view.editor.getValue())
    const draft = isDraft(frontmatterOf(this.app, file))
    const text = `${draft ? '草稿 · ' : ''}${chars.toLocaleString('zh-CN')} 字 · 约 ${minutes} 分钟`
    this.statusEl.setText(text)
    this.statusEl.setAttribute('aria-label', `当前文章：${text}`)
  }

  private async handlePaste(
    event: ClipboardEvent,
    editor: Editor,
    info: MarkdownView | MarkdownFileInfo,
  ): Promise<void> {
    if (event.defaultPrevented) return
    const files = Array.from(event.clipboardData?.files ?? []).filter(isImage)
    if (files.length === 0 || !info.file) return

    event.preventDefault()
    await this.saveImages(files, info.file, editor)
  }

  private async handleDrop(
    event: DragEvent,
    editor: Editor,
    info: MarkdownView | MarkdownFileInfo,
  ): Promise<void> {
    if (event.defaultPrevented) return
    const files = Array.from(event.dataTransfer?.files ?? []).filter(isImage)
    if (files.length === 0 || !info.file) return

    event.preventDefault()
    await this.saveImages(files, info.file, editor)
  }

  /** 保存图片并插入链接；公开出来便于在 Obsidian 里直接验证。 */
  async saveImages(files: File[], note: TFile, editor: Editor): Promise<string[]> {
    const slug = imageSlug(note.basename)
    const folder = normalizePath(`${this.settings.imagesFolder}/${slug}`)
    await this.ensureFolder(folder)

    const stamp = today().replace(/-/g, '') + '-' + Date.now().toString(36).slice(-5)
    const saved: string[] = []

    for (const [index, file] of files.entries()) {
      const extension = imageExtension(file)
      const stem = `${slug}-${stamp}${index === 0 ? '' : `-${index + 1}`}`
      let path = normalizePath(`${folder}/${stem}.${extension}`)
      for (let suffix = 2; this.app.vault.getAbstractFileByPath(path); suffix++) {
        path = normalizePath(`${folder}/${stem}-${suffix}.${extension}`)
      }

      try {
        await this.app.vault.createBinary(path, await file.arrayBuffer())
        const link = relativeVaultPath(note.path, path)
        editor.replaceSelection(`![](${link})`)
        // 单张图时把光标放进 `[]`，可以直接补一句图片描述（alt 对 SEO 和无障碍都有用）。
        if (files.length === 1) {
          const cursor = editor.getCursor()
          editor.setCursor({ line: cursor.line, ch: cursor.ch - (link.length + 3) })
        }
        saved.push(path)
      } catch (error) {
        new Notice(`图片保存失败：${errorMessage(error)}`)
      }
    }

    if (saved.length === 1) new Notice('已插入图片，可在方括号里补一句描述')
    else if (saved.length > 1) new Notice(`已插入 ${saved.length} 张图片`)
    return saved
  }

  private async ensureFolder(path: string): Promise<void> {
    const segments = normalizePath(path).split('/')
    let current = ''
    for (const segment of segments) {
      if (!segment) continue
      current = current ? `${current}/${segment}` : segment
      if (this.app.vault.getAbstractFileByPath(current)) continue
      try {
        await this.app.vault.createFolder(current)
      } catch (error) {
        // 并发创建时可能已存在，忽略这种情况。
        if (!this.app.vault.getAbstractFileByPath(current)) throw error
      }
    }
  }
}

class NewPostModal extends Modal {
  private title = ''
  private summary = ''
  private draft = true

  constructor(
    app: App,
    private readonly plugin: BlogAuthorPlugin,
  ) {
    super(app)
  }

  onOpen(): void {
    this.titleEl.setText('新建博客文章')

    new Setting(this.contentEl).setName('标题').addText((text) => {
      text.setPlaceholder('文章标题')
      text.onChange((value) => (this.title = value))
      text.inputEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          void this.create()
        }
      })
      window.setTimeout(() => text.inputEl.focus(), 0)
    })

    new Setting(this.contentEl)
      .setName('摘要')
      .setDesc('列表页与搜索结果里显示的一句话，可以稍后补。')
      .addText((text) => {
        text.setPlaceholder('可选')
        text.onChange((value) => (this.summary = value))
      })

    new Setting(this.contentEl)
      .setName('先存为草稿')
      .setDesc('草稿不会进入列表、RSS 和 sitemap；本地预览仍能看到，完成后用「切换草稿状态」发布。')
      .addToggle((toggle) =>
        toggle.setValue(this.draft).onChange((value) => (this.draft = value)),
      )

    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText('创建').setCta().onClick(() => void this.create()))
      .addButton((button) => button.setButtonText('取消').onClick(() => this.close()))
  }

  private async create(): Promise<void> {
    const title = this.title.trim()
    if (!title) {
      new Notice('标题不能为空')
      return
    }

    const path = await this.plugin.createPost({
      title,
      summary: this.summary.trim(),
      draft: this.draft,
    })
    if (!path) return

    this.close()
    const file = this.app.vault.getAbstractFileByPath(path)
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf(true).openFile(file)
      window.setTimeout(() => this.focusBody(path), 50)
      new Notice(
        this.draft
          ? '已创建草稿；写完后运行「切换草稿状态」发布'
          : '已创建文章，下次构建会出现在站点里',
      )
    }
  }

  /** 打开后把光标放到 frontmatter 之后，直接开始写正文。 */
  private focusBody(path: string): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView)
    if (!view || view.file?.path !== path) return
    const editor = view.editor
    const last = editor.lineCount() - 1
    editor.setCursor({ line: last, ch: editor.getLine(last).length })
    editor.focus()
  }

  onClose(): void {
    this.contentEl.empty()
  }
}

class CheckPostModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: BlogAuthorPlugin,
    private readonly file: TFile,
  ) {
    super(app)
  }

  async onOpen(): Promise<void> {
    this.titleEl.setText(`检查文章：${this.file.basename}`)
    const items = await this.plugin.checkPost(this.file)
    const hasError = items.some((item) => item.level === 'error')
    const draft = isDraft(frontmatterOf(this.app, this.file))

    for (const item of items) {
      const row = this.contentEl.createDiv({ cls: 'blog-author-check' })
      row.createSpan({
        cls: `blog-author-check-icon is-${item.level}`,
        text: CHECK_ICONS[item.level],
        attr: { 'aria-hidden': 'true' },
      })
      row.createSpan({ text: item.text })
    }

    new Setting(this.contentEl).addButton((button) =>
      button
        .setButtonText(draft ? '发布文章' : '撤回为草稿')
        .setCta()
        .onClick(async () => {
          await this.plugin.toggleDraft(this.file)
          this.close()
        }),
    )

    this.contentEl.createEl('p', {
      cls: 'blog-author-check-note',
      text: hasError ? '有错误项先处理，再发布。' : '没有阻塞项，可以切换草稿状态发布。',
    })
  }

  onClose(): void {
    this.contentEl.empty()
  }
}

class BlogAuthorSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: BlogAuthorPlugin,
  ) {
    super(app, plugin)
  }

  display(): void {
    const { containerEl } = this
    containerEl.empty()

    new Setting(containerEl)
      .setName('文章目录')
      .setDesc('相对 vault 根目录。vault 指向 content/ 时就是 posts。')
      .addText((text) =>
        text.setValue(this.plugin.settings.postsFolder).onChange(async (value) => {
          this.plugin.settings.postsFolder = value.trim() || DEFAULT_SETTINGS.postsFolder
          await this.plugin.saveSettings()
        }),
      )

    new Setting(containerEl)
      .setName('图片目录')
      .setDesc('相对 vault 根目录。vault 指向 content/ 时就是 images；构建时映射成 /images/。')
      .addText((text) =>
        text.setValue(this.plugin.settings.imagesFolder).onChange(async (value) => {
          this.plugin.settings.imagesFolder = value.trim() || DEFAULT_SETTINGS.imagesFolder
          await this.plugin.saveSettings()
        }),
      )

    new Setting(containerEl)
      .setName('本地预览地址')
      .setDesc('「打开本地预览」用它拼文章 URL，默认是 bun run dev 的地址。')
      .addText((text) =>
        text.setValue(this.plugin.settings.previewBaseUrl).onChange(async (value) => {
          this.plugin.settings.previewBaseUrl = value.trim() || DEFAULT_SETTINGS.previewBaseUrl
          await this.plugin.saveSettings()
        }),
      )
  }
}
