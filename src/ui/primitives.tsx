import { tr } from '../shared/i18n'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Database,
  Flame,
  Info,
  LoaderCircle,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { Engine } from '../shared/model'
import type { ProductionNotice } from '../shared/connections/production'
import { engineNames } from '../shared/model'
import { dismiss, get, popup, report, respond, set, useApp, type MenuEntry } from './state'
import sail from '../../assets/sail.svg'

export const cx = (...a: (string | false | null | undefined | 0)[]) => a.filter(Boolean).join(' ')
export function MatchedText({ value, term }: { value: string; term: string }) {
  if (!term) return value
  const folded = term.toLowerCase()
  const at = value.toLowerCase().indexOf(folded)
  return at < 0 || value.slice(at, at + term.length).toLowerCase() !== folded ? (
    value
  ) : (
    <>
      {value.slice(0, at)}
      <mark>{value.slice(at, at + term.length)}</mark>
      {value.slice(at + term.length)}
    </>
  )
}
export function Logo({ size = 27 }: { size?: number }) {
  return <img src={sail} alt="" width={size} height={size} draggable={false} />
}
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon
  tone?: 'primary' | 'danger' | 'subtle' | 'ghost' | 'soft'
  small?: boolean
  busy?: boolean
  size?: number
}
export function Button({
  children,
  icon: Icon,
  tone,
  small,
  busy,
  size = 16,
  className,
  disabled,
  title,
  type,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type || 'button'}
      className={cx('btn', tone, small && 'small', !children && 'icon-btn', className)}
      title={title}
      aria-label={!children ? title : undefined}
      disabled={disabled || busy}
      {...rest}
    >
      {busy ? <LoaderCircle size={size} className="spin" /> : Icon ? <Icon size={size} /> : null}
      {children}
    </button>
  )
}
export const IconButton = (p: ButtonProps) => <Button tone="ghost" {...p} />
export function MenuButton({
  items,
  align,
  ...props
}: ButtonProps & { items: MenuEntry[]; align?: 'right' | 'left' }) {
  return (
    <Button {...props} onClick={(e) => popup(e.currentTarget, items, align)}>
      {props.children ? (
        <>
          {props.children}
          <ChevronDown size={13} />
        </>
      ) : undefined}
    </Button>
  )
}
export function EngineIcon({ engine, size = 18 }: { engine: Engine; size?: number }) {
  const color = {
    mysql: '#0879a9',
    mariadb: '#287b84',
    postgres: '#336791',
    sqlite: '#2294d1',
    tidb: '#d23c40',
    cockroachdb: '#6d52d7',
    clickhouse: '#ca8806',
    duckdb: '#db9f03',
    sqlserver: '#c23746',
    oracle: '#d63d24',
    oceanbase: '#1761ec',
    seekdb: '#7955df',
    redis: '#ce3937',
    mongodb: '#149657',
    opensearch: '#1681be',
    elasticsearch: '#167b87',
    neo4j: '#1674b0',
    prometheus: '#e6522c',
    questdb: '#d1386f',
    firebird: '#d84c31',
  }[engine]
  return (
    <span
      className={'engine ' + engine}
      title={engineNames[engine]}
      style={{ '--engine-color': color, width: size, height: size } as React.CSSProperties}
    >
      {engine === 'sqlite' ? (
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M2 3.8A1.8 1.8 0 014 2h12L8 21H4a2 2 0 01-2-2Z" fill="#1576ad" />
          <path d="M3.7 4.1h10.7l-7 13.2H3.7Z" fill="#78cbf6" />
          <path d="M8 22C10 12 13 1 22 1c-2 2-3 4-3.2 6L16 8.4l2.4-.4C16 15 12 15 9 20" fill="currentColor" />
          <path d="M8.8 21C10 13 16 6 20 3" stroke="#073d67" strokeWidth="1.1" />
        </svg>
      ) : engine === 'sqlserver' ? (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M5 2.5 19 6 5 14l14 7.5-3-7.4L8.5 9 5 2.5Z M19 6 8.5 9m7.5 5.1L5 14m0 0 4.4 3.9L5 22l14-.5" />
        </svg>
      ) : engine === 'oracle' ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" aria-hidden="true">
          <rect x="2.2" y="6.3" width="19.6" height="11.4" rx="5.7" />
        </svg>
      ) : engine === 'oceanbase' ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
          <circle cx="12" cy="12" r="9.2" />
          <path d="M3 12q4.5-5 9 0t9 0M5 16q3.5-4 7 0t7 0" />
        </svg>
      ) : engine === 'seekdb' ? (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="10.4" cy="10.4" r="7.5" />
          <path d="m16 16 5 5M7.5 10.5h6M10.5 7.5v6" />
        </svg>
      ) : engine === 'firebird' ? (
        <Flame size={size} strokeWidth={2.1} aria-hidden="true" />
      ) : engine === 'prometheus' ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="12" cy="12" r="11" />
          <path
            d="M5 13h3l2.5-6 3.2 10 2.3-6 1 2h2"
            fill="none"
            stroke="white"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.8"
          />
        </svg>
      ) : engine === 'neo4j' ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="m6 15 5-10 8 9-13 1 7 5 6-6" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="5" cy="15" r="4.2" />
          <circle cx="11" cy="5" r="4" fill="#56b55e" />
          <circle cx="19" cy="14" r="4" />
          <circle cx="13" cy="20" r="2.8" fill="#56b55e" />
        </svg>
      ) : engine === 'questdb' ? (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="8.7" />
          <path d="m15.5 15.5 6 6M7 11h2l2-4 2 8 2-4" />
        </svg>
      ) : engine === 'elasticsearch' ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#f2bc22" d="M3 7A11 11 0 0 1 21 6L16 9H3Z" />
          <path fill="#28b7aa" d="M3 17a11 11 0 0 0 18 1l-5-3H3Z" />
          <path fill="currentColor" d="M2 9h13l3 3-3 3H2Z" />
          <path fill="#235c84" d="M2 9h8v6H2z" />
        </svg>
      ) : engine === 'opensearch' ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M4 11a9 9 0 0 1 17-4c-4-3-9-2-11 1s0 7 3 8a7 7 0 0 1-9-5" />
          <path fill="#2dbdc0" d="M20 13a9 9 0 0 1-17 4c4 3 9 2 11-1s0-7-3-8a7 7 0 0 1 9 5" />
        </svg>
      ) : engine === 'mongodb' ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 0C11 3 5.5 6.3 5.5 12c0 4.2 2.5 7.3 5.6 8.5L12 5l.9 15.5c3.1-1.2 5.6-4.3 5.6-8.5C18.5 6.2 13 3 12 0Z" />
          <path d="M11 20h2l-.4 4h-1.2Z" />
        </svg>
      ) : engine === 'redis' ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M1 16.3 12 21l11-4.7v2L12 23 1 18.3Z" opacity=".64" />
          <path d="M1 11.3 12 16l11-4.7v2L12 18 1 13.3Z" opacity=".83" />
          <path fillRule="evenodd" d="M1 6 12 1l11 5v2L12 13 1 8Zm6 0 5 2.3L17 6l-5-2.3Z" />
        </svg>
      ) : engine === 'clickhouse' ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <rect x="2" y="3" width="3" height="18" rx="1" />
          <rect x="7.5" y="3" width="3" height="18" rx="1" />
          <rect x="13" y="3" width="3" height="18" rx="1" />
          <rect x="18.5" y="10" width="3" height="6" rx="1" />
        </svg>
      ) : engine === 'duckdb' ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M1 10a8.5 8.5 0 0 1 16.9-1H21a2.5 2.5 0 0 1 0 5h-4A8.5 8.5 0 0 1 1 10Zm9.5-3a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0Z"
            transform="translate(0 2)"
          />
        </svg>
      ) : (
        <Database size={size} fill={color + '15'} />
      )}
    </span>
  )
}
export function Spinner({ text = tr('加载中…') }: { text?: string }) {
  return (
    <div className="center muted">
      <LoaderCircle size={18} className="spin" /> {text}
    </div>
  )
}
export function Empty({
  icon: Icon = Database,
  title,
  description,
  children,
}: {
  icon?: LucideIcon
  title: string
  description?: string
  children?: ReactNode
}) {
  return (
    <div className="empty">
      <Icon size={30} strokeWidth={1.4} />
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {children}
    </div>
  )
}
export function Field({
  label,
  children,
  hint,
  className,
}: {
  label: string
  children: ReactNode
  hint?: string
  className?: string
}) {
  return (
    <label className={cx('field', className)}>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}
export function Toggle({
  label,
  checked,
  onChange,
  disabled,
  description,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
  description?: string
}) {
  return (
    <label className={cx('toggle', disabled && 'disabled')}>
      <span>
        {label}
        {description && <small>{description}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  )
}
export function Modal({
  title,
  icon: Icon,
  width = 510,
  children,
  footer,
  onClose = dismiss,
  prompt = false,
  css,
}: {
  title: string
  icon?: LucideIcon
  width?: number
  children: ReactNode
  footer?: ReactNode
  onClose?: () => void
  prompt?: boolean
  css?: string
}) {
  const el = useRef<HTMLDivElement>(null)
  const ref = useRef(onClose)
  ref.current = onClose
  const prev = useRef(document.activeElement as HTMLElement | null)
  useLayoutEffect(() => {
    const dialog = el.current!
    if (!dialog.contains(document.activeElement)) dialog.focus()
    function keyboard(e: KeyboardEvent) {
      if (get().menu || (!prompt && get().prompt)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        ref.current()
      }
      if (e.key === 'Tab') {
        const list = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]',
          ),
        ).filter((x) => x.offsetParent)
        if (!list.length) return
        const first = list[0],
          last = list.at(-1)!
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', keyboard, true)
    return () => {
      window.removeEventListener('keydown', keyboard, true)
      prev.current?.focus?.({ preventScroll: true })
    }
  }, [prompt])
  return (
    <div
      className={cx('backdrop', prompt && 'confirm')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !prompt && !get().menu) onClose()
      }}
    >
      <div
        className={cx('dialog', css)}
        style={{ width }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={el}
        tabIndex={-1}
      >
        <header>
          {Icon && <Icon size={19} />}
          <h2>{title}</h2>
          <IconButton title={tr('关闭')} icon={X} onClick={onClose} />
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  )
}
export function ProductionCheck({
  notice,
  value,
  onChange,
  disabled,
  focus,
}: {
  notice: ProductionNotice
  value: string
  onChange: (text: string) => void
  disabled?: boolean
  focus?: boolean
}) {
  const ready = value === notice.phrase
  return (
    <div className="production-check">
      <div className="production-address">
        <strong>
          <CircleAlert size={14} />
          {tr('生产环境')}
        </strong>
        <bdi>{notice.location}</bdi>
        {notice.scope !== notice.phrase && <bdi>{notice.scope}</bdi>}
      </div>
      <label>
        <span>
          {tr('请输入以下内容确认目标')} <bdi>{notice.phrase}</bdi>
        </span>
        <span className="production-input">
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="none"
            autoFocus={focus}
            disabled={disabled}
            aria-label={tr('确认生产目标')}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          {ready && <Check size={16} aria-label={tr('目标已匹配')} />}
        </span>
      </label>
    </div>
  )
}
function Decision() {
  const p = useApp((s) => s.prompt)!
  const [value, setValue] = useState('')
  const ready = !p.production || value === p.production.phrase
  const ok = () => {
    if (ready && get().prompt === p) respond(p.placeholder ? value : 'yes')
  }
  return (
    <Modal
      title={p.title}
      icon={p.danger ? CircleAlert : CircleHelp}
      width={p.code || p.production ? 570 : 425}
      prompt
      onClose={() => respond()}
      css={p.danger ? 'danger-dialog' : ''}
      footer={
        <>
          <Button onClick={() => respond()}>{tr('取消')}</Button>
          <Button
            disabled={!ready}
            autoFocus={!p.danger && !p.placeholder && !p.production}
            tone={p.danger ? 'danger' : 'primary'}
            onClick={ok}
          >
            {p.accept || tr('确定')}
          </Button>
        </>
      }
    >
      {p.description && <p className="explain">{p.description}</p>}
      {p.code && <pre className="preview">{p.code}</pre>}
      {p.production && <ProductionCheck notice={p.production} value={value} onChange={setValue} focus />}
      {p.placeholder && (
        <input
          type={p.password ? 'password' : 'text'}
          autoComplete="off"
          autoFocus
          placeholder={p.placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) ok()
          }}
        />
      )}
    </Modal>
  )
}
function PopupMenu() {
  const p = useApp((s) => s.menu)!
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!,
      box = el.getBoundingClientRect()
    el.style.left =
      Math.max(6, Math.min(innerWidth - box.width - 6, p.x - (p.align === 'right' ? box.width : 0))) + 'px'
    el.style.top = Math.max(6, Math.min(innerHeight - box.height - 6, p.y)) + 'px'
    const hide = (e: MouseEvent) => {
      if (!el.contains(e.target as Node)) set({ menu: undefined })
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        set({ menu: undefined })
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const items = Array.from(el.querySelectorAll('button:not(:disabled)')) as HTMLButtonElement[]
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }
    }
    document.addEventListener('mousedown', hide, true)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('mousedown', hide, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [p])
  return (
    <div ref={ref} role="menu" className="pop-menu">
      {p.items.map((m, i) => {
        if (!m) return <hr key={i} />
        const Icon = m.checked ? Check : m.icon
        return (
          <button
            role="menuitem"
            key={i}
            disabled={m.disabled}
            className={m.danger ? 'danger-text' : ''}
            onClick={() => {
              set({ menu: undefined })
              try {
                Promise.resolve(m.run?.()).catch(report)
              } catch (e) {
                report(e)
              }
            }}
          >
            {Icon ? <Icon size={15} /> : <span style={{ width: 15 }} />}
            <span className="grow truncate">{m.text}</span>
            {m.key && <kbd>{m.key}</kbd>}
          </button>
        )
      })}
    </div>
  )
}
export function Overlays() {
  const t = useApp((s) => s.toast),
    p = useApp((s) => s.prompt),
    m = useApp((s) => s.menu)
  return (
    <>
      {p && <Decision />}
      {m && <PopupMenu />}
      {t && (
        <div key={t.key} className={cx('toast', t.tone)} role="status">
          {t.tone === 'ok' ? (
            <CircleCheck size={17} />
          ) : t.tone === 'error' ? (
            <CircleAlert size={17} />
          ) : (
            <Info size={17} />
          )}
          <span>{t.text}</span>
          <IconButton
            title={tr('关闭提示')}
            icon={X}
            small
            size={14}
            onClick={() => set({ toast: undefined })}
          />
        </div>
      )}
    </>
  )
}
export function drag(
  e: PointerEvent,
  move: (dx: number, dy: number) => void,
  done?: () => void,
  cursor = 'col-resize',
) {
  e.preventDefault()
  e.stopPropagation()
  const x = e.clientX,
    y = e.clientY
  const onMove = (p: globalThis.PointerEvent) => move(p.clientX - x, p.clientY - y)
  const finish = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    document.body.style.removeProperty('cursor')
    document.body.classList.remove('dragging')
    done?.()
  }
  document.body.style.cursor = cursor
  document.body.classList.add('dragging')
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
}
export function Elapsed({ start }: { start: number }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((t) => t + 1), 100)
    return () => clearInterval(timer)
  }, [])
  return <span>{((Date.now() - start) / 1000).toFixed(1)} s</span>
}
export const vars = (o: Record<string, string | number>) => o as CSSProperties
