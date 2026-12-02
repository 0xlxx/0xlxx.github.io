# Bjorn Li 的博客

中文技术博客，纯静态站点 + 客户端路由。

## 技术栈

| 关注点 | 选型 |
| --- | --- |
| UI | [octane](https://github.com/octanejs/octane) —— React 编程模型，编译期渲染，无虚拟 DOM |
| 构建 | Vite 8 + `@octanejs/vite-plugin` |
| 样式 | StyleX（`@octanejs/stylex`）+ CSS design token（`src/styles/tokens.css`） |
| 正文 | `@tanstack/markdown` 的 octane 适配器；公式用自定义扩展 + 按需加载的 KaTeX |
| 部署 | Cloudflare Workers Static Assets |

没有外部 UI 组件库：组件用原生 HTML 元素加现代 CSS（`color-mix()`、容器查询、`clamp()`、逻辑属性）搭出来。

`react` / `react-dom` 只作为 octane 与 `@tanstack/markdown` 的 peer 依赖待在
`devDependencies` 里，不参与渲染，构建产物里也没有它们 —— octane 是唯一的 UI 运行时。

## 命令

```bash
bun run dev        # 开发服务器（Vite，默认 http://localhost:5173）
bun run build      # 生产构建，产物在 dist/，并写出 sitemap.xml / rss.xml / robots.txt
bun run build:pages # 构建 GitHub Pages 版本（路由写成目录下的 index.html）
bun run preview    # 预览构建产物
bun run check:content # 检查 frontmatter / Obsidian 专有语法 / 图片与链接
bun run typecheck  # tsc --noEmit
bun run deploy     # 构建并发布到 Cloudflare
bun run new "标题" # 新建草稿（可加 --summary "摘要" / --publish 直接发布）
bun run fonts:subset # 手动重生成字体子集（不参与构建）
bun run fonts:check  # 校验已提交的字体子集是否最新
bun run plugin:build   # 构建 Obsidian 插件
bun run plugin:install # 装进 content/ vault（可传 vault 路径）
```

## 字体

正文与代码字体是自托管的 Newsreader / JetBrains Mono 子集，按站点实际用到的字符裁剪：

- `src/styles/fonts.css`、`src/assets/fonts/subset-manifest.json` 和四个 `*.woff2`
  都由 `scripts/subset-fonts.py` 生成，不要手改。
- 每个字族拆成 core / extended 两个文件：core 在 `index.html` 里 preload；
  extended 用 `unicode-range` 按需请求，只有页面真的出现其中字符时才会下载。
- 保留 ASCII、Latin-1、Latin Extended-A 与站点用到的标点；中文继续交给系统字体。
- 构建不会跑字体处理。新增文章或界面文案用到新字符后手动运行
  `bun run fonts:subset`；否则新字符会落在 extended 文件里（仍能显示，只是多一次请求）。
- `bun run fonts:check` 用于确认提交的字体与脚本输出一致。

## 目录

```text
build/            Vite 插件：文章索引（virtual:posts）与 sitemap / rss / robots
content/          写作 vault：posts/ 文章源文件、images/ 文章图片
public/           站点静态资源（favicon、og.jpg、_headers）
obsidian-plugin/  Obsidian 插件源码与构建产物（main.js）
src/
  app.tsx         站点外壳与路由分发
  router.ts       pushState 路由
  store.ts        useSyncExternalStore 状态容器
  theme.ts        明暗主题
  seo.ts          页面级 SEO 元数据（标题、canonical、og、JSON-LD），运行时与构建期共用
  head.ts         客户端把 seo.ts 的取值写进 <head>
  site.ts         站点级常量（域名、标题、描述）
  components/     共享组件
  routes/         home / blog / post / about / not-found
  content/        virtual:posts 索引、项目数据、模板与图片路径规则
  markdown/       markdown 公式扩展与 KaTeX 适配层
  styles/         design token、reset、正文排版
```

## 写新文章

三种方式，frontmatter 与文件名规则只在 `src/content/post-template.ts` 实现一次：

```bash
bun run new "文章标题" --summary "列表页显示的一句话摘要"   # 默认草稿；加 --publish 直接发布
```

也可以在 Obsidian 里用插件（见下），或手写文件：

```md
---
title: 文章标题
publishedAt: 2026-01-01
summary: 列表页显示的一句话摘要
slug: 可选的-url-slug
---

正文……
```

`slug` 缺省时用文件名。文章索引在构建期生成，正文在打开文章时才下载。
默认创建的稿子带 `draft: true`：留在仓库但不发布（不进列表、RSS、sitemap 和静态路由），
`bun run dev` 的本地预览仍能看到；写完后删掉这行，或用插件里的「切换草稿状态」发布。

发布前跑一次内容检查：

```bash
bun run check:content
```

它只放行 Obsidian 和站点都原生支持的语法：标准 Markdown/GFM、表格、引用、代码、公式、脚注、
图片和链接；会拦下 `[[wikilink]]`、`![[embed]]`、callout、`==高亮==`、`%%注释%%`、`^block-id`、
行内 tag、Mermaid、原始 HTML，以及 frontmatter 里的列表/缩进续行。CI 也会在构建前跑这一步。

Obsidian 侧建议打开 **设置 → 编辑器 → Strict line breaks**，让单换行按 CommonMark 变成空格；
否则 Obsidian 默认会把单换行显示成 `<br>`，而站点会合并成一行。

公式支持行内 `$…$` 与块级 `$$…$$`：KaTeX 只在文章真的含公式时才会被加载。

### Obsidian 插件（推荐）

插件在 `obsidian-plugin/`。把 **`content/`** 当 vault 打开（只含文章与图片，代码不会出现在 Obsidian 里），然后：

```bash
bun run plugin:build     # 生成 obsidian-plugin/main.js
bun run plugin:install   # 自动装进 content/.obsidian/plugins/blog-author
# 或 bun run plugin:install /path/to/vault
```

在 Obsidian 的第三方插件里启用 **Blog Author** 后：

- 命令面板 →「新建博客文章」：填标题/摘要，默认存为草稿，自动生成
  `content/posts/<标题>.md` 并把光标放到正文开头；
- 命令「切换草稿状态」：在草稿 / 已发布之间切换；草稿不进入列表、RSS、sitemap，
  但 `bun run dev` 的本地预览仍能看到；
- 命令「检查当前文章」：发布前检查标题、摘要、日期、图片是否存在、草稿状态；
- 命令「打开本地预览」：按设置里的预览地址打开当前文章的本地页面；
- 状态栏显示当前文章的草稿状态、字数和预计阅读时间；
- 正文里粘贴或拖入图片：存到 `content/images/<文章名>/`，光标处插入
  `![](../images/…)`，光标停在方括号里方便补 alt；
- 相对路径在 Obsidian 里能直接预览；站点仍从 `/images/…` 提供图片，
  由 `build/content-images.ts` 在开发时映射、构建时拷进 `dist/images`。

`obsidian-plugin/main.js` 是构建产物，提交在仓库里方便直接安装；改插件后重新
`bun run plugin:build`。

## 改设计

颜色、字体、字号、间距、圆角、栏宽全部集中在 `src/styles/tokens.css`，组件只引用变量。
明暗主题靠 `html[data-theme='dark']` 覆盖同一批变量，不需要维护第二套组件样式。

## 部署

两个目标共用同一份代码、同一份构建：

- **Cloudflare Workers**（<https://bjorn.men>）：`bun run deploy` 会先构建，再把 `dist/` 作为
  Workers Static Assets 发布。每个已知路由都有一份带独立 head 的 HTML（`about.html` 等，
  Workers 会把它服务在 `/about` 上）；未命中的路径返回 `404.html`，不再把未知地址伪装成首页，
  见 `wrangler.jsonc`。
- **GitHub Pages**（<https://0xlxx.github.io/>）：仓库名 `0xlxx.github.io` 是账号的用户站，所以
  Pages 挂在根路径。推送到 `main` 后由 `.github/workflows/pages.yml` 执行 `bun run build:pages`
  并发布；Pages 只认目录，所以同一批路由写成 `<route>/index.html`，未知路径落到 `404.html`。

## SEO

- 每个路由的标题、描述、canonical、Open Graph / Twitter 卡片和 JSON-LD 都由 `src/seo.ts`
  生成：构建期写进静态 HTML（`scripts/generate-seo-html.ts`），客户端换页时由 `src/head.ts`
  同步，爬虫与分享预览拿到的都是当前页面的值。
- 每个页面在 `<noscript>` 里带一份构建期渲染的正文与站内链接（同样的 Markdown 扩展，
  公式与代码高亮都在构建期完成），不执行 JS 的读者和爬虫也能读到内容；含公式的页面会在
  head 里用一个 `<noscript>` 样式表按需加载 KaTeX，启用脚本时不会多请求。
- canonical 统一指向 `https://bjorn.men`，GitHub Pages 作为镜像不与自己竞争排名；404 页带
  `noindex` 且不输出 canonical。
- 文章有配图时 og:image 用同名的 PNG（社交平台不认 AVIF），没有配图则用 `/og.jpg`。
- `sitemap.xml` 带 `<lastmod>` 与图片条目，`robots.txt` 指向它；`rss.xml` 供订阅。
