// Validate the document, then indent the original tokens. Stringifying a
// parsed JS value would round BIGINTs, drop duplicate keys and reorder fields.
export function formatJson(text: string) {
  if (text.length > 65536) return text
  try {
    JSON.parse(text)
  } catch {
    return text
  }
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s{}\[\],:"]+/g)
  if (!tokens) return text
  const out: string[] = []
  let depth = 0
  const line = () => out.push('\n', '  '.repeat(depth))
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k]
    if (token === '{' || token === '[') {
      if (++depth > 64) return text
      out.push(token)
      if (tokens[k + 1] !== '}' && tokens[k + 1] !== ']') line()
    } else if (token === '}' || token === ']') {
      depth--
      if (tokens[k - 1] !== '{' && tokens[k - 1] !== '[') line()
      out.push(token)
    } else if (token === ',') {
      out.push(',')
      line()
    } else out.push(token === ':' ? ': ' : token)
  }
  return out.join('')
}
