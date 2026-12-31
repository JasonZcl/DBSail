import { useState, useEffect } from 'react'
import { Building2 } from 'lucide-react'
import { tr } from '../../shared/i18n'
import { setToken, shareCode, native } from '../api'
import { Button } from '../primitives'
import { set } from '../state'
import { boot } from '../workbench'

const destination = 'dbsail.afterLogin'
async function signIn(path: string, fields: Record<string, string>) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  })
  const result = await response.json()
  if (!result.ok || typeof result.token !== 'string') throw Error()
  setToken(result.token)
}
let starting: Promise<void> | undefined
export function enterWorkspace() {
  if (native || !new URL(location.href).searchParams.has('signed')) return boot()
  return (starting ??= (async () => {
    const target = sessionStorage.getItem(destination)
    sessionStorage.removeItem(destination)
    try {
      if (new URL(location.href).searchParams.get('signed') !== '1') throw Error()
      await signIn('/auth/complete', {})
      if (target && /^[a-zA-Z0-9_-]{43}$/.test(target)) {
        location.replace('/#share=' + target)
        return
      }
      history.replaceState({}, '', '/')
      await boot()
    } catch {
      history.replaceState({}, '', '/')
      set({ auth: true, startupError: tr('企业登录未完成，请检查账号授权后重试。') })
    }
  })())
}
export function Login({ error }: { error?: string }) {
  const [key, change] = useState('')
  const [user, type] = useState('')
  const [password, secret] = useState('')
  const [providers, show] = useState({ oidc: false, ldap: false })
  const [ldap, toggle] = useState(false)
  const [busy, wait] = useState(false)
  const [failure, warn] = useState('')
  useEffect(() => {
    let current = true
    void fetch('/auth/options', { cache: 'no-store' })
      .then((res) => res.json())
      .then((p) => {
        if (current) show({ oidc: !!p?.oidc, ldap: !!p?.ldap })
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [])
  async function submit() {
    if (busy) return
    wait(true)
    warn('')
    try {
      if (ldap) await signIn('/auth/ldap', { name: user.trim(), password })
      else setToken(key)
      if (shareCode !== undefined) location.reload()
      else await boot()
    } catch {
      warn(tr('企业登录未完成，请检查账号授权后重试。'))
    } finally {
      secret('')
      wait(false)
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <h2>{shareCode !== undefined ? tr('请使用团队账号查看分享。') : tr('进入数据库工作区')}</h2>
      {providers.oidc && (
        <Button
          icon={Building2}
          disabled={busy}
          onClick={() => {
            if (shareCode) sessionStorage.setItem(destination, shareCode)
            else sessionStorage.removeItem(destination)
            location.assign('/auth/oidc')
          }}
        >
          {tr('企业单点登录')}
        </Button>
      )}
      {providers.ldap && (
        <div className="segment">
          <button
            type="button"
            className={!ldap ? 'active' : ''}
            onClick={() => {
              toggle(false)
              secret('')
            }}
          >
            {tr('访问密钥')}
          </button>
          <button
            type="button"
            className={ldap ? 'active' : ''}
            onClick={() => {
              toggle(true)
              change('')
            }}
          >
            LDAP
          </button>
        </div>
      )}
      <p>
        {failure ||
          error ||
          (ldap ? tr('使用企业目录账号登录。') : tr('请使用服务端生成的链接或输入访问密钥'))}
      </p>
      {ldap ? (
        <>
          <input
            autoFocus
            autoComplete="username"
            placeholder={tr('企业账号')}
            value={user}
            maxLength={40}
            onChange={(e) => type(e.target.value)}
          />
          <input
            type="password"
            autoComplete="current-password"
            placeholder={tr('目录密码')}
            value={password}
            onChange={(e) => secret(e.target.value)}
          />
        </>
      ) : (
        <input
          autoFocus
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => change(e.target.value)}
          placeholder={tr('个人访问密钥')}
        />
      )}
      <Button
        type="submit"
        tone="primary"
        busy={busy}
        disabled={ldap ? !user.trim() || !password : !key.trim()}
      >
        {shareCode === undefined ? tr('进入工作区') : tr('查看只读结果')}
      </Button>
    </form>
  )
}
