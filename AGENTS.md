### 仓库指南（中文转述）

#### 技术栈

- UI 框架：**octane**（React 编程模型，编译期渲染，无虚拟 DOM）。组件写在 `.tsx` 里。
- 构建：**Vite 8** + `@octanejs/vite-plugin`。
- 样式：**StyleX**（`@octanejs/stylex`）写组件样式；`src/styles/*.css` 只放 design token、reset 与正文排版。
- 正文渲染：`@tanstack/markdown` 的 octane 适配器；公式由自定义扩展开启，KaTeX 按需加载。

#### 项目结构与模块组织

- `src/main.tsx`：入口，挂载 `App` 并引入全局样式。
- `src/app.tsx`：站点外壳（header / main / footer）与路由分发。
- `src/router.ts`、`src/store.ts`：基于 `history.pushState` 的路由与 `useSyncExternalStore` 状态容器。
- `src/theme.ts`：明暗主题；`src/seo.ts`：页面级元数据（标题 / canonical / og / JSON-LD）；
  `src/head.ts`：把元数据写进 `<head>`。
- `src/site.ts`：站点级常量（域名、标题、描述），构建期脚本与运行时共用。
- `src/components/`：共享组件；`src/routes/`：页面（home / blog / post / about / not-found）。
- `src/content/posts.ts`：`virtual:posts` 索引 + 正文懒加载；`post-template.ts`：新文章文件名与
  frontmatter（CLI 与 Obsidian 插件共用）；`image-path.ts`：`../images/…`（兼容 `public/images/…`）→ `/images/…` 归一。
- `obsidian-plugin/`：写作插件（新建文章、粘贴图片落盘），`main.js` 为构建产物。
- `build/content-images.ts`：开发时把 `/images/*` 映射到 `content/images`，构建时拷进 `dist/images`。
- `src/markdown/`：markdown 扩展（`math.ts`）与 KaTeX 适配层（`katex.ts`）。
- `src/styles/`：`tokens.css`（design token）、`global.css`（reset + 全局规则）、`prose.css`（正文排版）。
- `build/`：Vite 插件——`posts-plugin.ts` 生成文章索引，`site-plugin.ts` 生成 sitemap / rss / robots。
- `content/`：Obsidian vault——`posts/` 文章源文件（`.md`，兼容 `.mdx`）、`images/` 文章配图；`public/`：站点静态资源。

#### 构建、测试和发展命令

- `bun run dev`：启动 Vite 开发服务器（默认 <http://localhost:5173>）。
- `bun run build`：生产构建，产物在 `dist/`，同时写出 `sitemap.xml` / `rss.xml` / `robots.txt`，
  并为每个路由生成带独立 head 的 HTML。
- `bun run build:pages`：构建 GitHub Pages 版本（路由写成 `<route>/index.html`，其余与 `build` 相同）。
- `bun run preview`：本地预览构建产物。
- `bun run check:content`：内容兼容性检查（frontmatter 白名单、Obsidian 专有语法、图片/链接）。
- `bun run typecheck`：运行 `tsc --noEmit`。
- `bun run deploy`：构建并发布到 Cloudflare Workers Static Assets。
- `bun run new "标题" [--summary "…"] [--publish]`：新建文章脚手架，默认草稿。
- `bun run fonts:subset`：手动重生成自托管字体子集（**不参与构建**）。
- `bun run fonts:check`：校验已提交的字体子集 / CSS / manifest 是否最新。
- `bun run plugin:build` / `plugin:install [vault]`：构建并安装 Obsidian 插件（默认装进 `content/`）。

#### 部署

- 站点同时发布到 Cloudflare（`bjorn.men`）和 GitHub Pages 用户站（`0xlxx.github.io`）：
  两个目标都在域名根路径，共用同一份构建，不需要基路径前缀。
- GitHub Pages 仓库名必须是 `0xlxx.github.io`（GitHub 由此决定挂在根路径）；由
  `.github/workflows/pages.yml` 在推送 `main` 时自动发布。`scripts/generate-seo-html.ts`
  为每个已知路由写独立 HTML（head 是这一页的元数据），未知路径回退 `404.html`。

#### SEO

- 元数据只在 `src/seo.ts` 定义一次：构建期由 `scripts/generate-seo-html.ts` 写进静态 HTML，
  运行时由 `src/head.ts` 在换页后同步，两边不会漂移。
- canonical 一律指向 `https://bjorn.men`；GitHub Pages 是镜像，不参与重复收录竞争。
- 404 页带 `noindex` 且不输出 canonical；Cloudflare 用 `not_found_handling: "404-page"`，
  避免未知路径返回 200 的软 404。
- og:image 优先用正文首图的同名 PNG（社交平台不认 AVIF），否则用 `/og.jpg`。
- 每个页面在 `<noscript>` 里带构建期渲染的正文与链接，供无 JS 读者/爬虫；含公式的页面
  在 head 里用 `<noscript>` 样式表加载 KaTeX，脚本启用时不会产生额外请求。

#### 写作工具链

- 新文章的文件名与 frontmatter 只在 `src/content/post-template.ts` 定义；CLI（`scripts/new-post.ts`）
  与 Obsidian 插件都调用它，不要各写一份。
- Obsidian vault 只覆盖 `content/`：文章在 `content/posts/`，图片在 `content/images/<文章名>/`，
  正文用相对路径 `../images/…`（预览可用）。站点仍从 `/images/…` 提供图片：开发时由
  `build/content-images.ts` 中间件映射，构建时拷进 `dist/images`。
- `draft: true` 的文章在生产构建会被 `readIndex` 过滤；开发服务器（`vite serve`）仍包含草稿，
  方便本地预览。`draft` 是布尔属性（Obsidian 复选框），不要再写成字符串。
- 构建期由 `src/content/image-path.ts` 把 `../images/…` 归一为 `/images/…`，文章首图、
  og:image 和 `<noscript>` 回退都走这条规则。
- 写作契约：只使用两端都原生支持的语法；`[[wikilink]]`、embed、callout、`==高亮==`、
  `%%注释%%`、`^block-id`、行内 tag、Mermaid、原始 HTML 都禁止。Obsidian 打开
  **Strict line breaks**，让单换行与 CommonMark 一致；发布前跑 `bun run check:content`。

#### 字体子集

- `scripts/subset-fonts.py` 是唯一入口；Vite 构建不会调用它。源字体固定到 google/fonts 的
  具体 commit 并校验 SHA-256，缓存在 `.font-cache/`（已 gitignore）。
- 输出 `src/assets/fonts/{newsreader,jetbrains-mono}-{core,extended}.woff2`、
  `src/styles/fonts.css`、`src/assets/fonts/subset-manifest.json`，全部提交。
- Newsreader 实例化 `opsz=16`、`wght` 去掉未使用的 200–400（保留 400–800，
  CSS 仍只声明 400–500）；JetBrains Mono 保留 400–500 variable。不要随手把
  Newsreader 的右端点缩到 500，或把 JetBrains Mono 固定成静态实例：前者会重新
  归一化轴坐标、让 500 权重出现像素差，后者会改变 Chromium 的亚像素步进，
  13px 的日期/代码会出现可测的相位差。
- `post` 表必须保留 glyph names（脚本里 `glyph_names=True`）。改成格式 3 后，
  Chrome/macOS 在小字号下会换一套栅格化参数，16px 文字明显变细。
- core 在 `index.html` 里 preload；extended 由 `unicode-range` 按需加载。
  `scripts/generate-seo-html.ts` 会按页面实际渲染的正文/代码字符，给需要 extended 的
  页面补 preload（KaTeX 公式里的字符不算正文）。
- 新增文章或界面文案用到新字符后手动重跑；脚本会把“当前用到的字符”并进 core。
  没重跑时新字符落在 extended 里，页面仍能显示，但会多一次字体请求，且 core/ext
  分界处可能少几个 kerning 对。
- 保留 ASCII + Latin-1 + Latin Extended-A；中文继续交给系统字体，不要塞进 webfont。

#### 编码风格与命名约定

- 缩进：JS/TS 文件使用 2 个空格。
- 样式：组件样式一律用 StyleX（`stylex.create` + `stylex.props`）；只有 design token、reset、正文排版这类全局规则才写 CSS 文件。
- 布局：内容决定尺寸，设计只给约束；组件按自身容器自适应时用容器查询，而不是堆设备断点。
- 命名：组件 PascalCase（例如 `BlogPost.tsx`），变量/函数 camelCase。
- 注释：只在必要时写，用中文说明「为什么」而不是复述代码。

#### 提交与拉取请求指南

- 提交遵循 Conventional Commits（例如 `feat: 支持 markdown 公式`、`fix: 修复路由匹配`）。
- PR 包含清晰标题、描述（链接到问题）以及 UI 变更的截图。
- 要求：`bun run typecheck` 与 `bun run build` 通过，基于 main 分支 rebase。
- 安全：避免提交秘密信息；使用 `.env` 文件。

本指南旨在确保博客项目的协作顺利进行。
