import { describe, expect, it } from 'vitest'
import {
  applyTheme,
  persistDarkMode,
  readStoredDarkMode,
  resolveDarkMode,
  THEME_STORAGE_KEY
} from './theme.js'

describe('resolveDarkMode', () => {
  it('uses a saved true/false preference over system', () => {
    expect(resolveDarkMode('true', false)).toBe(true)
    expect(resolveDarkMode('false', true)).toBe(false)
  })

  it('falls back to prefers-color-scheme when nothing is saved', () => {
    expect(resolveDarkMode(null, true)).toBe(true)
    expect(resolveDarkMode(null, false)).toBe(false)
    expect(resolveDarkMode(undefined, true)).toBe(true)
  })
})

describe('theme storage', () => {
  it('reads and writes the darkMode key', () => {
    const store = new Map()
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, value) }
    }

    expect(readStoredDarkMode(storage)).toBe(null)
    persistDarkMode(true, storage)
    expect(store.get(THEME_STORAGE_KEY)).toBe('true')
    expect(readStoredDarkMode(storage)).toBe('true')
    persistDarkMode(false, storage)
    expect(readStoredDarkMode(storage)).toBe('false')
  })
})

describe('applyTheme', () => {
  const fakeDoc = () => {
    const htmlClasses = new Set()
    const bodyClasses = new Set()
    const meta = {
      content: '#667eea',
      setAttribute(name, value) {
        if (name === 'content') this.content = value
      }
    }
    return {
      documentElement: {
        classList: {
          toggle: (name, on) => { on ? htmlClasses.add(name) : htmlClasses.delete(name) },
          contains: (name) => htmlClasses.has(name)
        },
        style: {}
      },
      body: {
        classList: {
          toggle: (name, on) => { on ? bodyClasses.add(name) : bodyClasses.delete(name) },
          contains: (name) => bodyClasses.has(name)
        }
      },
      querySelector: () => meta,
      meta
    }
  }

  it('toggles dark-mode on html and body and updates theme-color', () => {
    const doc = fakeDoc()
    applyTheme(true, doc)
    expect(doc.documentElement.classList.contains('dark-mode')).toBe(true)
    expect(doc.body.classList.contains('dark-mode')).toBe(true)
    expect(doc.documentElement.style.colorScheme).toBe('dark')
    expect(doc.meta.content).toBe('#1a1a2e')

    applyTheme(false, doc)
    expect(doc.documentElement.classList.contains('dark-mode')).toBe(false)
    expect(doc.body.classList.contains('dark-mode')).toBe(false)
    expect(doc.documentElement.style.colorScheme).toBe('light')
    expect(doc.meta.content).toBe('#667eea')
  })
})
