// Preserve the ordering of driver-supplied DECIMAL and BIGINT strings. A
// significand plus a base-10 exponent avoids rounding through a JS Number.
function decimal(v: unknown) {
  const m = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d{1,8}))?$/i.exec(String(v))
  if (!m) return
  const fraction = m[3] ?? m[4] ?? ''
  const significant = ((m[2] ?? '') + fraction).replace(/^0+/, '')
  if (!significant) return { sign: 0, digits: '0', order: 0 }
  let end = significant.length
  while (end > 1 && significant[end - 1] === '0') end--
  return {
    sign: m[1] === '-' ? -1 : 1,
    digits: significant.slice(0, end),
    order: significant.length + Number(m[5] || 0) - fraction.length,
  }
}
export const decimalKey = (v: unknown) => {
  const d = decimal(v)
  return d ? d.sign + '/' + d.order + '/' + d.digits : undefined
}
export function compareDecimals(a: unknown, b: unknown) {
  const x = decimal(a),
    y = decimal(b)
  if (!x || !y) return
  if (x.sign !== y.sign) return x.sign - y.sign
  if (x.order !== y.order) return x.sign * (x.order - y.order)
  return x.digits === y.digits ? 0 : x.sign * (x.digits > y.digits ? 1 : -1)
}

// Decide whether a *decimal token* can survive a JS number round trip. File
// importers keep the original digits as text when the answer is no.
export function exactNumericToken(source: string, value: number) {
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return source
  return String(value) === source || compareDecimals(source, value) === 0 ? value : source
}
