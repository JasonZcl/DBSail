import { useMemo } from 'react'
import './mongo.css'
import { formatJson } from '../../shared/jsonText'
export function pretty(raw: string) {
  return formatJson(raw).replace(
    /\{\n\s+("\$(?:oid|number(?:Long|Int|Double|Decimal))": "[^"]+")\n\s+\}/g,
    '{ $1 }',
  )
}
export function JsonView({ raw }: { raw: string }) {
  const text = useMemo(() => pretty(raw), [raw])
  const content = useMemo(() => {
    if (text.length > 32768) return text
    return text.split(/("(?:[^"\\]|\\.)*"|\b(?:true|false|null)\b)/g).map((part, i, list) => {
      if (!(i % 2)) return part
      const key = list[i + 1]?.startsWith(':')
      return (
        <span
          key={i}
          className={
            key
              ? part.startsWith('"$')
                ? 'mongo-type'
                : 'mongo-field'
              : part.startsWith('"')
                ? 'mongo-string'
                : 'mongo-value'
          }
        >
          {part}
        </span>
      )
    })
  }, [text])
  return <pre>{content}</pre>
}
