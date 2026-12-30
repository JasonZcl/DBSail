// Index the display text literally. Keep one checkpoint per 256 matches,
// even if a single character occurs millions of times in a large value.
export function valueMatches(text: string, term: string) {
  const stride = 256
  let count = 0
  const offsets: number[] = []
  if (term) {
    for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + term.length)) {
      if (count % stride === 0) offsets.push(i)
      count++
    }
  }
  return {
    count,
    position(index: number) {
      if (index < 0 || index >= count || !Number.isInteger(index)) return -1
      let pos = offsets[Math.floor(index / stride)]
      for (let k = 0; k < index % stride; k++) pos = text.indexOf(term, pos + term.length)
      return pos
    },
  }
}
