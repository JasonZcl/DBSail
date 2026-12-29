import { english } from './english'

export type Language = 'zh-CN' | 'en'
export type Theme = 'light' | 'dark' | 'system'
export type MessageKey = keyof typeof english

// The renderer has one language. Node injects a request-scoped reader so team
// accounts, concurrent requests and connection workers don't share a locale.
let readLanguage: () => Language = () => 'zh-CN'
export function useLanguageSource(read: () => Language) {
  readLanguage = read
}
export function language(): Language {
  return readLanguage()
}
export const asLanguage = (value: unknown): Language => (value === 'en' ? 'en' : 'zh-CN')
export const asTheme = (value: unknown): Theme => (value === 'light' || value === 'dark' ? value : 'system')

export function shortcut(
  label: string,
  mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform),
) {
  if (!mac) return label
  // CodeMirror completion uses Control-Space on both platforms.
  return label
    .replace(/\bCtrl\+Break\b/g, '⌘+.')
    .replace(/\bCtrl(\s*\+?\s*)Y\b/g, '⌘$1⇧$1Z')
    .replace(/\bCtrl\b(?!\s*\+?\s*Space\b)/g, '⌘')
    .replace(/\bAlt\b/g, '⌥')
    .replace(/\bShift\b/g, '⇧')
}

// Only source literals are translated. Substitutions are inserted exactly
// once and never treated as messages, markup or keyboard labels.
export function translate(lang: Language, key: MessageKey, ...args: unknown[]): string {
  const pattern = lang === 'en' ? english[key] : key
  const label = /Ctrl|Shift|Alt\+/.test(pattern) ? shortcut(pattern) : pattern
  if (!args.length) return label
  return label.replace(/\{(\d+)\}/g, (token, i) => (Number(i) < args.length ? String(args[i]) : token))
}
export function tr(key: MessageKey, ...args: unknown[]) {
  return translate(language(), key, ...args)
}

export const rowCount = (count: number) =>
  count === 1 ? tr('1 行') : tr('{0} 行', count.toLocaleString(language()))
export const columnCount = (count: number) =>
  count === 1 ? tr('1 列') : tr('{0} 列', count.toLocaleString(language()))
