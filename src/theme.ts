import { createStore } from './store'

/** 真正生效的主题，写到 <html> 上供 tokens.css 覆盖变量。 */
export type Theme = 'light' | 'dark'
/** 用户可选的主题偏好：显式指定明暗，或跟随系统。 */
export type ThemePreference = Theme | 'system'

const STORAGE_KEY = 'theme'
/** 浏览器 UI（地址栏、状态栏）跟随的页面背景色。 */
const THEME_COLORS: Record<Theme, string> = {
  light: '#fdfdfd',
  dark: '#0f1117',
}

function systemTheme(): Theme {
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/**
 * 用户偏好：localStorage 里只有显式的 light / dark；没有值（或旧版的 'system'）
 * 都表示跟随系统。这段取值逻辑与 index.html 的内联脚本是同一套。
 */
function readPreference(): ThemePreference {
  if (typeof document === 'undefined') return 'system'
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored === 'light' || stored === 'dark') return stored
    // 旧版本把「跟随系统」也存了进去；现在用“删除键”表达跟随系统。
    if (stored === 'system') localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 隐私模式读不到 localStorage，按系统偏好走。
  }
  return 'system'
}

/** 把偏好解析成真正生效的主题。 */
export function resolveTheme(preference: ThemePreference): Theme {
  return preference === 'system' ? systemTheme() : preference
}

/** 用户主题偏好，主题按钮据此显示状态。 */
export const themeStore = createStore<ThemePreference>(readPreference())

/**
 * 主题有两个消费者：tokens.css 里的 `html[data-theme]` 负责页面颜色，
 * `<meta name="color-scheme">` 负责浏览器原生 UI。两边必须一起更新，
 * 否则出现「页面是暗的、滚动条/表单还是亮的」。
 */
function syncDocumentTheme(preference: ThemePreference, theme: Theme): void {
  document.documentElement.dataset.theme = theme

  const scheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (scheme) scheme.content = preference === 'system' ? 'light dark' : preference

  const color = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (color) color.content = THEME_COLORS[theme]
}

/** 把生效主题写到 DOM；meta 的映射见 tokens.css 里的 `:has()` 规则。 */
export function applyTheme(preference: ThemePreference): void {
  if (typeof document === 'undefined') return
  syncDocumentTheme(preference, resolveTheme(preference))
}

export function setTheme(preference: ThemePreference): void {
  themeStore.set(preference)
  applyTheme(preference)
  try {
    // 「跟随系统」不落存储：系统换主题时页面要跟着换，不能钉死成当前值。
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // 隐私模式或存储被禁用时，本次会话内主题依然生效。
  }
}

/**
 * 单按钮在「系统」和「当前亮暗的反面」之间切换。
 * 目标如果正好等于系统偏好，就回到跟随系统，而不是把系统值钉死。
 */
export function toggleTheme(): void {
  const current = resolveTheme(themeStore.get())
  const target: Theme = current === 'dark' ? 'light' : 'dark'
  setTheme(target === systemTheme() ? 'system' : target)
}

/**
 * 跟随系统时，系统在明暗之间切换要实时反映到页面。
 * 返回取消订阅函数，交给调用方的 effect 清理。
 */
export function watchSystemTheme(): () => void {
  const query = matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => {
    if (themeStore.get() === 'system') applyTheme('system')
  }
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/** 另一个标签页切换主题时，当前页面的偏好与 DOM 也要跟上。 */
export function watchStoredTheme(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return
    const preference = readPreference()
    themeStore.set(preference)
    applyTheme(preference)
  }
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}
