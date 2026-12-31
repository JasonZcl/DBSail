import { useState } from 'react'
import { Network, Send, Trash2 } from 'lucide-react'
import { engineNames, isFileEngine } from '../../../shared/model'
import { tr } from '../../../shared/i18n'
import { call } from '../../api'
import { ask, useApp } from '../../state'
import { Button, Empty } from '../../primitives'
import type { Panel } from './TeamCenter'

export function Sources({ data, busy, submit, user }: Panel) {
  const personal = useApp((s) => s.profiles).filter(
    (p) => !p.managed && !p.demo && !isFileEngine(p.engine) && !p.ssh,
  )
  const [selected, choose] = useState(personal[0]?.id)
  const p = personal.find((p) => p.id === selected)
  const previous = data.sources.find((s) => s.source === selected && s.owner === user)
  const [audience, allow] = useState<string[]>(previous?.audience ?? [])
  const [everyone, all] = useState(previous?.audience.length === 0)
  const [useLogin, setLogin] = useState(previous?.useLogin ?? true)
  function load(id: string) {
    const prior = data.sources.find((s) => s.source === id && s.owner === user)
    choose(id)
    allow(prior?.audience ?? [])
    all(prior?.audience.length === 0)
    setLogin(prior?.useLogin ?? true)
  }
  function publish() {
    if (!p) return
    submit(async () => {
      if (
        !(await ask({
          title: tr('确认分发 {0}？', p.name),
          description:
            (everyone ? tr('所有成员（包括以后加入的成员）') : audience.join('、')) +
            '\n' +
            tr('更新会断开此共享连接已有的会话。请先通知使用者处理事务。'),
          accept: tr('确认分发'),
        }))
      )
        return
      await call('teamPublish', {
        source: p.id,
        audience: everyone ? [] : audience,
        useLogin,
        updated: previous?.updated,
      })
    })
  }
  return (
    <>
      <p className="team-note">
        {tr(
          '选择自己保存的服务器连接。成员可以直接使用配置，首次连接时自行输入数据库密码。修改原连接后需再次分发。',
        )}
      </p>
      {p ? (
        <div className="source-publish">
          <div className="team-row">
            <select
              className="grow"
              aria-label={tr('待分发的数据源')}
              value={selected}
              onChange={(e) => load(e.target.value)}
            >
              {personal.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {engineNames[x.engine]} · {x.host}:{x.port}
                </option>
              ))}
            </select>
            <Button
              icon={Send}
              tone="primary"
              disabled={busy || (!everyone && !audience.length)}
              onClick={publish}
            >
              {previous ? tr('更新分发') : tr('分发连接')}
            </Button>
          </div>
          <div className="team-row">
            <label>
              <input type="checkbox" checked={useLogin} onChange={(e) => setLogin(e.target.checked)} />
              {tr('用各自的团队账号作为数据库用户名')}
            </label>
            {!useLogin && <code>{p.user}</code>}
          </div>
          <div className="team-row">
            <label>
              <input type="checkbox" checked={everyone} onChange={(e) => all(e.target.checked)} />
              {tr('所有成员（包括以后加入的成员）')}
            </label>
          </div>
          {!everyone && (
            <div className="team-row member-list">
              {data.members
                .filter((m) => m.name !== user)
                .map((m) => (
                  <label key={m.name}>
                    <input
                      type="checkbox"
                      checked={audience.includes(m.name)}
                      onChange={(e) =>
                        allow(e.target.checked ? [...audience, m.name] : audience.filter((n) => n !== m.name))
                      }
                    />
                    {m.name}
                  </label>
                ))}
            </div>
          )}
        </div>
      ) : (
        <Empty
          icon={Network}
          title={tr('尚未保存直连服务器数据源')}
          description={tr('请先添加允许列表中的数据库连接。')}
        />
      )}
      <div className="team-scroll">
        <table className="team-table">
          <thead>
            <tr>
              <th>{tr('已分发')}</th>
              <th>{tr('发布者')}</th>
              <th>{tr('授权账号')}</th>
              <th>{tr('操作')}</th>
            </tr>
          </thead>
          <tbody>
            {data.sources.map((s) => (
              <tr key={s.id}>
                <td>
                  <strong>{s.profile.name}</strong>
                  <small>
                    {s.profile.host}:{s.profile.port} / {s.profile.database}
                  </small>
                </td>
                <td>{s.owner}</td>
                <td>{s.audience.length ? s.audience.join('、') : tr('全部')}</td>
                <td>
                  <Button
                    small
                    icon={Trash2}
                    disabled={busy}
                    onClick={() =>
                      submit(async () => {
                        if (
                          await ask({
                            title: tr('撤销数据源 {0}？', s.profile.name),
                            danger: true,
                            description: tr('所有成员的此共享连接会断开，未提交事务将回滚。个人原连接保留。'),
                            accept: tr('撤销分发'),
                          })
                        )
                          await call('teamRevoke', { id: s.id, updated: s.updated })
                      })
                    }
                  >
                    {tr('撤销分发')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
