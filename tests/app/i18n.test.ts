import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { english } from '../../src/shared/english'
import {
  asLanguage,
  asTheme,
  columnCount,
  rowCount,
  language,
  shortcut,
  tr,
  translate,
} from '../../src/shared/i18n'
import { inLanguage } from '../../src/server/locale'
import { environments, operators } from '../../src/shared/model'
import { dictionaryRows } from '../../src/shared/catalog/catalogTools'

test('Every built-in English message has the same interpolation slots as its Chinese source', () => {
  const slots = (v: string) => (v.match(/\{\d+\}/g) || []).sort()
  for (const [key, value] of Object.entries(english)) {
    assert.ok(value.trim() || !key.trim(), key)
    assert.doesNotMatch(value, /[\u4e00-\u9fff]/u, key)
    assert.deepEqual(slots(value), slots(key), key)
  }
  const raw = 'Ctrl+Enter $& 文件 {1}'
  assert.equal(translate('en', '{0} 中没有字段 {1}', raw, '帮助'), 'Column 帮助 does not exist in ' + raw)
  assert.equal(translate('zh-CN', '{0} 中没有字段 {1}', raw, '帮助'), raw + ' 中没有字段 帮助')
  assert.equal(asLanguage('__proto__'), 'zh-CN')
  assert.equal(asTheme('auto'), 'system')
})

test('Request locale survives asynchronous interleaving without leaking to other accounts', async () => {
  await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      inLanguage(i % 2 ? 'en' : 'zh-CN', async () => {
        await delay(i % 4)
        assert.equal(tr('文件'), i % 2 ? 'File' : '文件')
        assert.equal(environments.local, i % 2 ? 'Local' : '本地')
        assert.equal(operators.gt, i % 2 ? 'Greater than' : '大于')
        assert.equal(dictionaryRows([]).columns[0], i % 2 ? 'Table name' : '表名')
      }),
    ),
  )
  assert.equal(language(), 'zh-CN')
})
test('Mac labels use Command and Option and retain the completion key', () => {
  assert.equal(shortcut('Ctrl+Alt+E', true), '⌘+⌥+E')
  assert.equal(shortcut('Ctrl+Y', true), '⌘+⇧+Z')
  assert.equal(shortcut('Ctrl + Space', true), 'Ctrl + Space')
  assert.equal(shortcut('Ctrl+Break', true), '⌘+.')
  assert.equal(shortcut('Ctrl + Enter', false), 'Ctrl + Enter')
})

test('Counts use singular, plural and locale-aware digit grouping', () => {
  assert.equal(columnCount(1), '1 列')
  assert.equal(rowCount(0), '0 行')
  inLanguage('en', () => {
    assert.equal(columnCount(1), '1 column')
    assert.equal(rowCount(1), '1 row')
    assert.equal(columnCount(0), '0 columns')
    assert.equal(rowCount(1000), '1,000 rows')
  })
})
