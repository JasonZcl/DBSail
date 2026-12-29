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

// Sum the decimal tokens the drivers returned. Bound both the significand and
// the exponent before converting to BigInt (e.g. 1e99999999 in text data).
export class DecimalTotal {
  private units = 0n
  private scale = 0
  private count = 0
  add(value: unknown) {
    const d = decimal(value)
    if (!d || d.digits.length > 1024 || Math.abs(d.order) > 1024) return false
    const scale = d.digits.length - d.order
    if (scale > this.scale) {
      this.units *= 10n ** BigInt(scale - this.scale)
      this.scale = scale
    }
    this.units += BigInt(d.sign) * BigInt(d.digits) * 10n ** BigInt(this.scale - scale)
    this.count++
    return true
  }
  value(average = false) {
    if (!this.count) return null
    const digits = average ? Math.max(6, this.scale) : this.scale
    const n = average ? BigInt(this.count) : 1n
    const abs = (this.units < 0n ? -this.units : this.units) * 10n ** BigInt(digits - this.scale)
    // Round halves away from zero, with at least six fractional places for AVG.
    const result = (abs + n / 2n) / n
    const raw = result.toString().padStart(digits + 1, '0')
    const decimalPart = digits ? raw.slice(-digits).replace(/0+$/, '') : ''
    return (
      (this.units < 0n && result !== 0n ? '-' : '') +
      raw.slice(0, raw.length - digits) +
      (decimalPart ? '.' + decimalPart : '')
    )
  }
}
