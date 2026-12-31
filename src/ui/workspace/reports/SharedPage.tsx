import { useEffect, useState, type ReactNode } from 'react'
import { Clock, FileLock2 } from 'lucide-react'
import { tr, rowCount, language } from '../../../shared/i18n'
import { readShared, RequestError, message } from '../../api'
import { set } from '../../state'
import { Logo, Spinner, Button } from '../../primitives'
import type { SharedView } from '../../../shared/workspace'
import { Preview, ResultTable } from './Preview'

export default function SharedPage({ token, gate }: { token: string; gate: ReactNode }) {
  const [view, show] = useState<SharedView>()
  const [error, warn] = useState('')
  const [auth, login] = useState(false)
  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout>
    let expiry: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const result = await readShared(token)
        if (!current) return
        show(result)
        clearTimeout(expiry)
        expiry = setTimeout(
          () => {
            show(undefined)
            warn(tr('分享已撤销或过期。'))
          },
          Math.max(0, result.expires - Date.now()),
        )
        timer = setTimeout(load, 30000)
      } catch (e) {
        if (!current) return
        show(undefined)
        if (e instanceof RequestError && e.code === 'AUTH') {
          set({ auth: true, startupError: undefined })
          login(true)
        } else warn(message(e))
      }
    }
    void load()
    return () => {
      current = false
      clearTimeout(timer)
      clearTimeout(expiry)
    }
  }, [token])
  if (auth) return gate
  const data = view?.data
  return (
    <div className="shared-page">
      <article>
        <div className="report-info">
          <Logo />
          <strong>DBSail</strong>
          <span className="grow" />
          <FileLock2 size={16} />
          {tr('只读结果快照')}
        </div>
        {error ? (
          <div role="alert">
            <p>{error}</p>
            <Button onClick={() => location.reload()}>{tr('重试')}</Button>
          </div>
        ) : data && view ? (
          <>
            <h1>{data.title}</h1>
            <p>{data.note}</p>
            <div className="report-info">
              <Clock size={15} />
              {tr('截止时间')} · {new Date(view.expires).toLocaleString(language())} ·{' '}
              {rowCount(data.rows.length)}
              {data.more && ' · ' + tr('部分结果')}
            </div>
            <Preview data={data} />
            {data.chart !== 'table' && <ResultTable data={data} />}
          </>
        ) : (
          <Spinner />
        )}
      </article>
    </div>
  )
}
