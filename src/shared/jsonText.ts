// A detail view must never turn an exact JSON token into a rounded JS number.
// Fall back to the original bytes for old browsers, large or deeply nested data.
export function formatJson(text: string) {
  if (text.length > 65536 || typeof JSON.rawJSON !== 'function') return text
  let depth = 0
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|[[\]{}]/g)) {
    const c = token[0]
    if (c === '[' || c === '{') {
      if (++depth > 64) return text
    } else if (c === ']' || c === '}') depth--
  }
  try {
    const value = JSON.parse(text, (_key, v, ctx) => {
      if (typeof v !== 'number') return v
      if (!ctx?.source) throw new Error('Numeric tokens unavailable')
      return JSON.rawJSON(ctx.source)
    })
    return JSON.stringify(value, null, 2)
  } catch {
    return text
  }
}
