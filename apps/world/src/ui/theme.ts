export type ThemeMode = 'light' | 'dark'

// Two choices are kept per browser. `leitbild.theme` is the reader's own, for every Leitbild page. A page whose
// address names its theme (`theme=light|dark`) is a screen another site frames (external-screen/screen-address.ts)
// and the display pages that screen frames: it starts in the address's theme, and a choice made on such a screen
// is kept apart, in `leitbild.screen-theme`, so it changes every framed screen of this browser and never the
// reader's own Leitbild. The same two keys are read before startup in index.html and embed.html.
const storageKey = 'leitbild.theme'
const screenStorageKey = 'leitbild.screen-theme'
const themeChangeEventName = 'leitbild:themechange'

const storageAvailable = (): boolean => typeof localStorage !== 'undefined'

const themeOf = (value: string | null): ThemeMode | null => value === 'light' || value === 'dark' ? value : null

const storedTheme = (key: string): ThemeMode | null => {
  if (!storageAvailable()) return null
  try {
    return themeOf(localStorage.getItem(key))
  } catch (error) {
    console.warn('Unable to read Leitbild theme preference', error)
    return null
  }
}

const systemTheme = (): ThemeMode =>
  window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'

/** The key a page's theme choice is kept under: the screens' own where the address names a theme. */
export const themeStorageKey = (addressTheme: ThemeMode | null): string => addressTheme === null ? storageKey : screenStorageKey

/** The theme a page starts in: the reader's own choice or the system's; on a screen, the choice made on a screen or the address's. */
export const initialTheme = (addressTheme: ThemeMode | null = null): ThemeMode =>
  storedTheme(themeStorageKey(addressTheme)) ?? addressTheme ?? systemTheme()

export const getTheme = (): ThemeMode =>
  document.documentElement.classList.contains('dark') ? 'dark' : 'light'

/** Shows the theme on this page without keeping it. */
export const applyTheme = (mode: ThemeMode): void => {
  document.documentElement.classList.toggle('dark', mode === 'dark')
}

export const setTheme = (mode: ThemeMode, addressTheme: ThemeMode | null = null): void => {
  applyTheme(mode)
  try {
    localStorage.setItem(themeStorageKey(addressTheme), mode)
  } catch (error) {
    console.warn('Unable to store Leitbild theme preference', error)
  }
  window.dispatchEvent(new CustomEvent<ThemeMode>(themeChangeEventName, { detail: mode }))
}

export const toggleTheme = (addressTheme: ThemeMode | null = null): ThemeMode => {
  const next = getTheme() === 'dark' ? 'light' : 'dark'
  setTheme(next, addressTheme)
  return next
}

/**
 * The theme a stored choice changed in another frame or tab asks of this page, or null when the change is not this
 * page's: another key, or the other kind of page. A choice that was removed returns the page to where it starts.
 */
export const themeAfterStorageChange = (change: { readonly key: string | null; readonly newValue: string | null }, addressTheme: ThemeMode | null): ThemeMode | null =>
  change.key !== themeStorageKey(addressTheme) ? null : themeOf(change.newValue) ?? addressTheme ?? systemTheme()

/** The theme an address names (`theme=light|dark`), or null. */
export const themeFromAddress = (search: string): ThemeMode | null => themeOf(new URLSearchParams(search).get('theme'))

/** The query that passes the address's theme on to a display page it frames (`?theme=…`), or nothing. */
export const themeQuery = (search: string): string => {
  const theme = themeFromAddress(search)
  return theme === null ? '' : `?theme=${theme}`
}
