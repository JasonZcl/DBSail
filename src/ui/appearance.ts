import { useLayoutEffect, useSyncExternalStore } from 'react'
import { asLanguage, asTheme, useLanguageSource, type Language, type Theme } from '../shared/i18n'
import { native } from './api'

const languageKey = 'sail.language'
const themeKey = 'sail.theme'
function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* Works in memory without storage. */
  }
}
let current = asLanguage(read(languageKey))
useLanguageSource(() => current)
const listeners = new Set<() => void>()
function subscribe(callback: () => void) {
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
  }
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, () => current)
}
export function changeLanguage(next: Language) {
  current = asLanguage(next)
  remember(languageKey, current)
  for (const onChange of listeners) onChange()
}
const darkOS = window.matchMedia('(prefers-color-scheme: dark)')
function listenOS(callback: () => void) {
  darkOS.addEventListener('change', callback)
  return () => darkOS.removeEventListener('change', callback)
}
export const startupTheme = asTheme(read(themeKey))
export function useAppearance(preference: Theme, density: string) {
  const lang = useLanguage()
  const theme = asTheme(preference)
  const dark = useSyncExternalStore(listenOS, () => darkOS.matches)
  const resolved = theme === 'system' ? (dark ? 'dark' : 'light') : theme
  useLayoutEffect(() => {
    const html = document.documentElement
    html.style.removeProperty('background-color')
    html.style.removeProperty('color-scheme')
    html.lang = lang
    html.dataset.theme = resolved
    html.dataset.density = density
    document.title = lang === 'en' ? 'DBSail' : 'DBSail · 库帆'
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', resolved === 'dark' ? '#182130' : '#ffffff')
    remember(themeKey, theme)
  }, [lang, resolved, theme, density])
  useLayoutEffect(() => {
    void native?.appearance(lang, theme)
  }, [lang, theme])
  return resolved
}
