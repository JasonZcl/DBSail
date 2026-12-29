import { useMemo, useState } from 'react'
import { ArrowDownWideNarrow, Clock3, Copy, FileCode2, ListFilter, RotateCcw, Trash2 } from 'lucide-react'
import { historyDefaults, historyResults, type HistoryFilter } from '../shared/history'
import { language, rowCount, tr } from '../shared/i18n'
import type { HistoryEntry } from '../shared/model'
import { call, prettyMs } from './api'
import { Button, Empty, IconButton, MenuButton, cx } from './primitives'
import { ask, context, copyText, get, profileBy, report, set, useApp } from './state'
import { openSql } from './workbench'
import './history.css'

async function remove(entries: HistoryEntry[]) {
  if (
    !entries.length ||
    !(await ask({
      title: entries.length === 1 ? tr('删除这条查询记录？') : tr('删除 {0} 条查询记录？', entries.length),
      description: tr('仅移除所选历史。数据库和已保存的脚本不会改变。'),
      danger: true,
      accept: tr('删除'),
    }))
  )
    return
  set({ history: await call('removeHistory', { ids: entries.map((h) => h.id) }) })
}

export function HistoryPanel({ q }: { q: string }) {
  const entries = useApp((s) => s.history)
  const [filters, change] = useState(historyDefaults)
  const [expanded, toggle] = useState(false)
  const names = useMemo(() => {
    const values = new Map<string, string>()
    for (const h of entries) if (!values.has(h.profile)) values.set(h.profile, h.name)
    return values
  }, [entries])
  const rows = useMemo(() => historyResults(entries, q, filters), [entries, q, filters])
  const hasFilter = !!(
    filters.profile ||
    filters.outcome !== 'any' ||
    filters.duration ||
    filters.range !== 'all'
  )
  const sortOptions: [HistoryFilter['sort'], string][] = [
    ['newest', tr('最新执行')],
    ['slowest', tr('耗时最长')],
    ['rows', tr('行数最多')],
  ]
  const timeFormat = new Intl.DateTimeFormat(language(), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return (
    <>
      <div className="history-toolbar">
        <Button
          small
          tone="ghost"
          icon={ListFilter}
          aria-expanded={expanded}
          className={cx((expanded || hasFilter) && 'active')}
          onClick={() => toggle(!expanded)}
        >
          {tr('筛选')}
        </Button>
        <span className="grow" />
        <small>
          {rows.length} / {entries.length}
        </small>
        <MenuButton
          icon={ArrowDownWideNarrow}
          small
          tone="ghost"
          align="right"
          title={tr('历史排序')}
          items={sortOptions.map(([sort, text]) => ({
            text,
            checked: filters.sort === sort,
            run: () => change({ ...filters, sort }),
          }))}
        />
        {(q || hasFilter) && rows.length > 0 && (
          <IconButton
            small
            icon={Trash2}
            title={tr('删除匹配记录')}
            onClick={() => void remove(rows).catch(report)}
          />
        )}
      </div>
      {expanded && (
        <div className="history-filters">
          <select
            aria-label={tr('按连接筛选')}
            value={filters.profile}
            onChange={(e) => change({ ...filters, profile: e.target.value })}
          >
            <option value="">{tr('全部连接')}</option>
            {filters.profile && !names.has(filters.profile) && (
              <option value={filters.profile}>{tr('连接已移除')}</option>
            )}
            {[...names].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label={tr('执行状态')}
            value={filters.outcome}
            onChange={(e) => change({ ...filters, outcome: e.target.value as HistoryFilter['outcome'] })}
          >
            <option value="any">{tr('全部状态')}</option>
            <option value="success">{tr('执行成功')}</option>
            <option value="failure">{tr('执行失败')}</option>
          </select>
          <select
            aria-label={tr('执行时间')}
            value={filters.range}
            onChange={(e) => change({ ...filters, range: e.target.value as HistoryFilter['range'] })}
          >
            <option value="all">{tr('全部时间')}</option>
            <option value="today">{tr('今天')}</option>
            <option value="week">{tr('近 7 天')}</option>
            <option value="month">{tr('近 30 天')}</option>
          </select>
          <label>
            <span>{tr('最短耗时')}</span>
            <input
              type="number"
              min="0"
              max="86400000"
              aria-label={tr('最短耗时（毫秒）')}
              value={filters.duration || ''}
              placeholder="0"
              onChange={(e) =>
                change({ ...filters, duration: Math.min(86400000, Math.max(0, Number(e.target.value))) })
              }
            />
            ms
          </label>
          <IconButton
            icon={RotateCcw}
            small
            title={tr('重置历史筛选')}
            onClick={() => change(historyDefaults)}
          />
        </div>
      )}
      <div className="pane-list">
        {!rows.length && (
          <Empty
            icon={Clock3}
            title={q || hasFilter ? tr('没有匹配项') : tr('暂无查询记录')}
            description={tr('手动运行的 SQL 会记录在这里。')}
          />
        )}
        {rows.map((h) => {
          const open = () =>
            openSql(h.sql, profileBy(h.profile) ? h.profile : get().connection, tr('历史查询.sql'))
          return (
            <button
              className="log-card"
              key={h.id}
              title={h.error ? h.error + '\n' + h.sql : h.sql}
              onClick={open}
              onContextMenu={(e) =>
                context(e, [
                  { text: tr('复制 SQL'), icon: Copy, run: () => copyText(h.sql) },
                  { text: tr('在编辑器中打开'), icon: FileCode2, run: open },
                  ...(h.error
                    ? [{ text: tr('复制错误信息'), icon: Copy, run: () => copyText(h.error!) }]
                    : []),
                  null,
                  {
                    text: tr('删除此记录'),
                    icon: Trash2,
                    danger: true,
                    run: () => remove([h]).catch(report),
                  },
                ])
              }
            >
              <span>
                <i className={cx('dot', h.error ? 'fail' : 'online')} />
                <strong className="truncate">{h.name}</strong>
                <time>{timeFormat.format(h.time)}</time>
              </span>
              <code>{h.sql}</code>
              {h.error && <span className="history-error truncate">{h.error}</span>}
              <small>
                {h.error ? tr('执行失败') : rowCount(h.count)} · {prettyMs(h.duration)}
              </small>
            </button>
          )
        })}
      </div>
    </>
  )
}
