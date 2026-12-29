import { AsyncLocalStorage } from 'node:async_hooks'
import { asLanguage, useLanguageSource, type Language } from '../shared/i18n'

const scope = new AsyncLocalStorage<Language>()
useLanguageSource(() => scope.getStore() ?? 'zh-CN')

export function inLanguage<T>(value: unknown, task: () => T): T {
  return scope.run(asLanguage(value), task)
}
