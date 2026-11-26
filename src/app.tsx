import * as stylex from '@octanejs/stylex'
import {
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ElementDescriptor,
} from 'octane'
import { Link } from './components/link'
import { postBySlug } from './content/posts'
import { applySeo } from './head'
import {
  ABOUT_DESCRIPTION,
  HOME_DESCRIPTION,
  NOT_FOUND_DESCRIPTION,
  PROJECTS_DESCRIPTION,
  pageSeo,
} from './seo'
import {
  acknowledgeRouteCommit,
  matchSegment,
  routeStore,
  setTransitionOffset,
  takePendingScrollY,
  takeTransitionOffset,
} from './router'
import { SITE_DESCRIPTION, SITE_TITLE } from './site'
import { resolveTheme, themeStore, toggleTheme, watchStoredTheme, watchSystemTheme } from './theme'
import type { ThemePreference } from './theme'
import { ThemeIcon } from './components/theme-icon'

type PageRoute = 'blog' | 'post' | 'projects' | 'about' | 'notFound'
type PageRenderer = (slug: string | null) => ElementDescriptor<any>

const pageLoaders: Record<PageRoute, () => Promise<PageRenderer>> = {
  blog: async () => {
    const { Blog } = await import('./routes/blog')
    return () => createElement(Blog, null)
  },
  post: async () => {
    const { Post } = await import('./routes/post')
    return (slug) => createElement(Post, { slug: slug ?? '' })
  },
  projects: async () => {
    const { Projects } = await import('./routes/projects')
    return () => createElement(Projects, null)
  },
  about: async () => {
    const { About } = await import('./routes/about')
    return () => createElement(About, null)
  },
  notFound: async () => {
    const { NotFound } = await import('./routes/not-found')
    return () => createElement(NotFound, null)
  },
}

/* 主题按钮的 aria 文案：说明当前状态，并暗示点击会切到哪一边。 */
function themeLabel(preference: ThemePreference): string {
  const theme = resolveTheme(preference)
  const current = theme === 'dark' ? '暗色' : '亮色'
  const next = theme === 'dark' ? '亮色' : '暗色'
  return preference === 'system'
    ? `当前跟随系统（${current}），点击切换到${next}主题`
    : `当前${current}，点击切换到${next}主题`
}

const s = stylex.create({
  /*
   * 整页骨架（参考 shud.in）：窄屏是「导航一行 + 正文一列」，
   * 够宽就拆成「左侧竖排导航 | 竖线 | 正文列」，整组在视口里居中。
   */
  page: {
    display: 'flex',
    flexDirection: 'column',
    minBlockSize: '100dvh',
    backgroundColor: 'var(--color-bg)',
    color: 'var(--color-fg)',
    paddingBlock: 'var(--space-l)',
    paddingInline: 'var(--gutter)',
    '@media (min-width: 48rem)': {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'center',
      gap: 'var(--space-xl)',
      /* 用逻辑长手属性，别用 padding 简写：简写和上面的逻辑属性不是同一个属性，会被基础值盖掉。 */
      paddingBlock: 'var(--space-xl)',
      paddingInline: 'var(--space-xl)',
    },
  },
  /*
   * 竖排导航。窄屏收成一行（菜单靠左、按钮靠右），够宽就是左边那一列：
   * 菜单钉顶、主题按钮沉底，两者同列左对齐，构成上下对称。
   */
  rail: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 'var(--space-s) var(--space-m)',
    minInlineSize: 0,
    fontFamily: 'var(--font-display)',
    fontSize: 'var(--text-s)',
    '@media (min-width: 48rem)': {
      position: 'sticky',
      insetBlockStart: 'var(--space-xl)',
      flexDirection: 'column',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      alignSelf: 'flex-start',
      flexShrink: 0,
      /* 宽度按内容自适应，避免固定宽度在文字右侧留下空白、把 divider 挤偏。 */
      inlineSize: 'fit-content',
      maxInlineSize: '20%',
      /* 撑满视口可用的这一列，按钮才会落到与顶部菜单对称的底部。 */
      blockSize: 'calc(100dvh - 2 * var(--space-xl))',
      gap: 'var(--space-s)',
    },
  },
  railMenu: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 'var(--space-s) var(--space-m)',
    '@media (min-width: 48rem)': {
      flexDirection: 'column',
      alignItems: 'flex-start',
      gap: 'var(--space-s)',
    },
  },
  railLink: {
    color: 'var(--color-fg-muted)',
    transitionProperty: 'color',
    transitionDuration: '160ms',
    ':hover': {
      color: 'var(--color-fg)',
    },
  },
  railLinkActive: {
    color: 'var(--color-fg)',
  },
  /*
   * 导航与正文之间的竖线。独立成一个元素并撑满整页高度：
   * 从顶部一直连到底，不会在列表中途断开（否则看着像网格线消失）。
   * 短页面由 rail 的视口高度下限兜底，线也不会短得只剩一截。
   */
  divider: {
    display: 'none',
    '@media (min-width: 48rem)': {
      display: 'block',
      alignSelf: 'stretch',
      flexShrink: 0,
      inlineSize: 1,
      backgroundColor: 'var(--color-border)',
    },
  },
  toggle: {
    display: 'grid',
    placeItems: 'center',
    inlineSize: '2.25rem',
    blockSize: '2.25rem',
    borderRadius: 'var(--radius-full)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    color: 'var(--color-fg-muted)',
    backgroundColor: 'var(--color-bg-elevated)',
    transitionProperty: 'color, background-color, border-color',
    transitionDuration: '160ms',
  },
  main: {
    flexGrow: 1,
    minInlineSize: 0,
    viewTransitionName: 'page-content',
    /* 窄屏没有竖线，用一条横线分开导航与正文。 */
    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: 'var(--color-border)',
    paddingBlockStart: 'var(--space-m)',
    '@media (min-width: 48rem)': {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
      /* 正文列到此为止；多出来的宽度交给整组居中，而不是把正文拉长。 */
      maxInlineSize: 'var(--content-max)',
      borderBlockStartWidth: 0,
      paddingBlockStart: 0,
    },
  },
})

export function App() {
  const path = useSyncExternalStore(routeStore.subscribe, routeStore.get)
  const preference = useSyncExternalStore(themeStore.subscribe, themeStore.get)
  // 首页与文章列表已合并：/ 直接就是列表，/blog 作为老链接的别名保留。
  const home = path === '/' || path === '/blog'
  const slug = matchSegment('/blog/:slug', path)
  const post = slug ? postBySlug(slug) : undefined
  // 当前所在的栏目：文章列表和文章详情都算「文章」，用于导航项的高亮。
  const inPosts = home || Boolean(post)
  const inProjects = path === '/projects'
  const inAbout = path === '/about'
  const pageRoute: PageRoute = home
    ? 'blog'
    : post && slug
      ? 'post'
      : inProjects
        ? 'projects'
        : inAbout
          ? 'about'
          : 'notFound'
  const [loadedPage, setLoadedPage] = useState<{ route: PageRoute; render: PageRenderer } | null>(null)
  const [failedRoute, setFailedRoute] = useState<PageRoute | null>(null)
  // 首屏不抢焦点；之后每次路由提交，等页面渲染出来再把焦点交给新标题。
  const lastPath = useRef(path)
  const pendingFocus = useRef(false)
  const renderPage = loadedPage?.route === pageRoute ? loadedPage.render : null
  const routeLoadFailed = failedRoute === pageRoute

  useEffect(() => {
    let cancelled = false
    setFailedRoute(null)
    void pageLoaders[pageRoute]().then((renderer) => {
      if (!cancelled) setLoadedPage({ route: pageRoute, render: renderer })
    }).catch(() => {
      if (!cancelled) setFailedRoute(pageRoute)
    })
    return () => {
      cancelled = true
    }
  }, [pageRoute])

  let page = renderPage
    ? renderPage(slug)
    : routeLoadFailed
      ? <p>页面载入失败，请刷新后重试。</p>
      : <p>正在载入…</p>
  let title = SITE_TITLE
  let description = SITE_DESCRIPTION
  if (home) {
    description = HOME_DESCRIPTION
  } else if (post && slug) {
    title = post.title
    description = post.summary
  } else if (path === '/projects') {
    title = '项目'
    description = PROJECTS_DESCRIPTION
  } else if (path === '/about') {
    title = '关于'
    description = ABOUT_DESCRIPTION
  } else {
    title = '页面不存在'
    description = NOT_FOUND_DESCRIPTION
  }

  /*
   * 路由提交后、浏览器绘制前把滚动位置放回去：从文章返回列表要落回原来的位置，
   * 又不能先画一帧顶部再补跳，所以放在 layout 阶段（此时 DOM 已是新页面）。
   *
   * 带视图过渡时反过来：过渡期间不能动滚动——浏览器会把「元素在视口里换了位置」补间成
   * 位移，看起来就是页面自己滚了一段。于是这里只把位置差补偿给正文，等过渡收尾再一次性落位。
   */
  useLayoutEffect(() => {
    if (!renderPage && !routeLoadFailed) return
    const offset = takeTransitionOffset(path)
    if (offset !== null) {
      setTransitionOffset(offset)
      return
    }
    const y = takePendingScrollY(path)
    if (y === null) return
    window.scrollTo({ top: y, behavior: 'instant' })
    // 文章正文是异步载入的，刚回来时页面还不够高，位置会被夹住。等它长起来再放一次；
    // 只跟一小段时间，免得这之后用户自己滚动还被拽回去。
    if (window.scrollY === y) return
    const deadline = performance.now() + 1000
    let raf = requestAnimationFrame(function follow() {
      window.scrollTo({ top: y, behavior: 'instant' })
      if (window.scrollY !== y && performance.now() < deadline) raf = requestAnimationFrame(follow)
    })
    return () => cancelAnimationFrame(raf)
  }, [path, renderPage, routeLoadFailed])

  useLayoutEffect(() => {
    if (!renderPage && !routeLoadFailed) return
    acknowledgeRouteCommit(path)
  }, [path, renderPage, routeLoadFailed])

  /*
   * SPA 换页不会刷新文档，读屏用户还停在旧页面的链接上。
   * 路由提交、新页面挂载后把焦点移到 h1：读屏会读出新标题，Tab 也从正文开始。
   * preventScroll 保留 router 自己的滚动恢复。
   */
  useLayoutEffect(() => {
    if (path !== lastPath.current) {
      lastPath.current = path
      pendingFocus.current = true
    }
    if (!pendingFocus.current || !renderPage) return

    const heading = document.querySelector<HTMLElement>('[data-page-content] h1')
    if (!heading) return
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
    pendingFocus.current = false
  }, [path, renderPage])

  // 给文章首图提前发起请求，避免必须等 Markdown 正文解析后浏览器才发现 LCP 图片。
  useLayoutEffect(() => {
    const existing = document.querySelector<HTMLLinkElement>('link[data-post-image-preload]')
    if (existing?.getAttribute('href') === post?.image) return
    existing?.remove()
    if (!post?.image) return
    const preload = document.createElement('link')
    preload.rel = 'preload'
    preload.as = 'image'
    preload.href = post.image
    preload.setAttribute('fetchpriority', 'high')
    preload.dataset.postImagePreload = ''
    document.head.append(preload)
    return () => preload.remove()
  }, [path, post?.image])

  // 客户端路由切换后同步 head，保证分享/收藏拿到的是当前页面。
  // 列表页有两种写法（/ 与 /blog），canonical 统一收敛到 /。
  useEffect(() => {
    applySeo(
      pageSeo({
        path: home ? '/' : path,
        title,
        description,
        ...(post
          ? {
              image: post.socialImage ?? post.image,
              type: 'article',
              publishedAt: post.date,
            }
          : {}),
        ...(pageRoute === 'notFound' ? { noindex: true } : {}),
      }),
    )
    // 文章的配图与日期决定分享卡片，单独列进依赖，避免整篇正文变化时重跑。
  }, [path, home, title, description, pageRoute, post?.image, post?.socialImage, post?.date])

  // 跟随系统时随系统切换；另一个标签页改主题时也同步过来。
  useEffect(() => {
    const stopSystem = watchSystemTheme()
    const stopStorage = watchStoredTheme()
    return () => {
      stopSystem()
      stopStorage()
    }
  }, [])

  return (
    <div {...stylex.props(s.page)}>
      <nav {...stylex.props(s.rail)} aria-label="主导航">
        <div {...stylex.props(s.railMenu)}>
          <Link
            href="/"
            aria-current={inPosts ? 'page' : undefined}
            class={stylex.props(s.railLink, inPosts && s.railLinkActive).className}
          >
            想法
          </Link>
          <Link
            href="/projects"
            aria-current={inProjects ? 'page' : undefined}
            class={stylex.props(s.railLink, inProjects && s.railLinkActive).className}
          >
            项目
          </Link>
          <Link
            href="/about"
            aria-current={inAbout ? 'page' : undefined}
            class={stylex.props(s.railLink, inAbout && s.railLinkActive).className}
          >
            关于
          </Link>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={themeLabel(preference)}
          {...stylex.props(s.toggle)}
        >
          <ThemeIcon theme={resolveTheme(preference)} />
        </button>
      </nav>
      <div {...stylex.props(s.divider)} aria-hidden="true" />
      <main id="main" tabindex={-1} {...stylex.props(s.main)}>
        {/*
         * 过渡的位置补偿挂在这一层：transform 不参与布局，main 的盒子不会被带着动，
         * 浏览器算出的转场几何才和上一帧一致。
         */}
        <div data-page-content="">{page}</div>
      </main>
    </div>
  )
}
