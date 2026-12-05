export const THEME_STORAGE_KEY = 'darkMode'
export const DARK_BACKGROUND = '#1a1a2e'
export const LIGHT_THEME_COLOR = '#667eea'

export function resolveDarkMode(saved, prefersDark) {
  if (saved !== null && saved !== undefined) return saved === 'true'
  return Boolean(prefersDark)
}

export function readStoredDarkMode(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage?.getItem(THEME_STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

export function persistDarkMode(darkMode, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    storage?.setItem(THEME_STORAGE_KEY, String(darkMode))
  } catch {
    // Ignore quota / private-mode failures; in-memory theme still applies.
  }
}

export function applyTheme(darkMode, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return

  const root = doc.documentElement
  if (root?.classList) {
    root.classList.toggle('dark-mode', darkMode)
    if (root.style) root.style.colorScheme = darkMode ? 'dark' : 'light'
  }

  if (doc.body?.classList) {
    doc.body.classList.toggle('dark-mode', darkMode)
  }

  const themeMeta = doc.querySelector?.('meta[name="theme-color"]:not([media])')
  if (themeMeta) {
    themeMeta.setAttribute('content', darkMode ? DARK_BACKGROUND : LIGHT_THEME_COLOR)
  }
}
