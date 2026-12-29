// Keep the chart coordinates relative to the observed range. Dividing each
// value by the maximum first can lose small changes in large counters.
export function metricScale(min: number, max: number, intervals: number) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0
    max = 1
  }
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1 || Number.MIN_VALUE
    min = Math.max(-Number.MAX_VALUE, min - pad)
    max = Math.min(Number.MAX_VALUE, max + pad)
  }
  // When both signs are present the difference itself can overflow.
  const divisor = Number.isFinite(max - min) ? 1 : 2
  const low = min / divisor
  const span = max / divisor - low
  const fraction = (value: number) => 0.07 + 0.86 * ((value / divisor - low) / span)
  const gap = (span / intervals) * divisor || Number.MIN_VALUE
  const power = Math.max(-323, Math.floor(Math.log10(gap)))
  const magnitude = 10 ** power
  const factor = [1, 2, 2.5, 5, 10].find((n) => n * magnitude >= gap * 0.8) ?? 10
  const first = Math.floor(min / (factor * magnitude)) - 1
  const ticks: number[] = []
  for (let i = 0; i <= intervals * 2 + 4; i++) {
    const multiple = first + i
    if (!Number.isSafeInteger(multiple)) break
    // Convert decimal ticks directly instead of repeatedly adding a float.
    // This keeps e.g. 0.3 distinct from 0.30000000000000004.
    const tick = Number(String(multiple * factor) + 'e' + power)
    const t = fraction(tick)
    if (t > 1) break
    if (Number.isFinite(t) && t >= 0 && tick !== ticks.at(-1)) ticks.push(tick)
  }
  const values = ticks.length >= 2 ? ticks : [min || 0, max || 0]
  const labels = values.map(String)
  const short = values.map((v) => (v === 0 ? '0' : v.toExponential().replace('e+', 'e')))
  const width = (labels: string[]) => Math.max(...labels.map((s) => s.length))
  const display = width(labels) > 7 && width(short) < width(labels) ? short : labels
  return { fraction, labels: values.map((value, i) => ({ value, label: display[i] })) }
}

export function metricKey(labels: Record<string, string>) {
  // The Prometheus API can reorder both series and labels on a refresh.
  return JSON.stringify(
    Object.keys(labels)
      .sort()
      .map((key) => [key, labels[key]]),
  )
}
