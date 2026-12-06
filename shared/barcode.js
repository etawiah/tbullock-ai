export const SPIRIT_TYPES = [
  'Aperitif',
  'Beer',
  'Bitters',
  'Bourbon',
  'Brandy',
  'Cognac',
  'Digestif',
  'Garnish',
  'Gin',
  'Liqueur',
  'Mezcal',
  'Mixer',
  'Rum',
  'Rye',
  'Scotch',
  'Syrup',
  'Tequila',
  'Tool',
  'Vermouth',
  'Vodka',
  'Whiskey',
  'Wine',
  'Other'
]

const CATEGORY_HINTS = [
  ['scotch', 'Scotch'],
  ['bourbon', 'Bourbon'],
  ['rye whiskey', 'Rye'],
  ['rye whisky', 'Rye'],
  [' rye', 'Rye'],
  ['mezcal', 'Mezcal'],
  ['tequila', 'Tequila'],
  ['vodka', 'Vodka'],
  ['gin', 'Gin'],
  ['rum', 'Rum'],
  ['cognac', 'Cognac'],
  ['brandy', 'Brandy'],
  ['vermouth', 'Vermouth'],
  ['aperitif', 'Aperitif'],
  ['digestif', 'Digestif'],
  ['bitters', 'Bitters'],
  ['liqueur', 'Liqueur'],
  ['cordial', 'Liqueur'],
  ['champagne', 'Wine'],
  ['prosecco', 'Wine'],
  ['wine', 'Wine'],
  ['beer', 'Beer'],
  ['cider', 'Beer'],
  ['whiskey', 'Whiskey'],
  ['whisky', 'Whiskey'],
  ['syrup', 'Syrup'],
  ['tonic', 'Mixer'],
  ['soda', 'Mixer'],
  ['juice', 'Mixer'],
  ['mixer', 'Mixer'],
  ['garnish', 'Garnish']
]

export function cleanText(value = '') {
  return String(value).replace(/\s+/g, ' ').trim()
}

export function normalizeBarcode(raw) {
  if (raw == null) return ''
  return String(raw).replace(/\D/g, '')
}

export function isPlausibleBarcode(raw) {
  const digits = normalizeBarcode(raw)
  return digits.length >= 6 && digits.length <= 14
}

export function expandUpcE(upcE) {
  const digits = normalizeBarcode(upcE)
  if (digits.length !== 8) return digits

  const numberSystem = digits[0]
  const data = digits.slice(1, 7)
  const check = digits[7]
  const last = data[5]
  let body

  if (last === '0' || last === '1' || last === '2') {
    body = `${data.slice(0, 2)}${last}0000${data.slice(2, 5)}`
  } else if (last === '3') {
    body = `${data.slice(0, 3)}00000${data.slice(3, 5)}`
  } else if (last === '4') {
    body = `${data.slice(0, 4)}00000${data[4]}`
  } else {
    body = `${data.slice(0, 5)}0000${last}`
  }

  return `${numberSystem}${body}${check}`
}

export function barcodeKeys(raw) {
  const code = normalizeBarcode(raw)
  const keys = new Set()
  if (!code) return keys

  keys.add(code)

  if (code.length === 12) keys.add(`0${code}`)
  if (code.length === 13 && code.startsWith('0')) keys.add(code.slice(1))
  if (code.length === 14 && code.startsWith('0')) {
    keys.add(code.slice(1))
    if (code.startsWith('00')) keys.add(code.slice(2))
  }
  if (code.length === 8) {
    const expanded = expandUpcE(code)
    if (expanded && expanded !== code) {
      keys.add(expanded)
      if (expanded.length === 12) keys.add(`0${expanded}`)
    }
  }

  return keys
}

export function barcodesMatch(a, b) {
  const keysA = barcodeKeys(a)
  if (keysA.size === 0) return false
  for (const key of barcodeKeys(b)) {
    if (keysA.has(key)) return true
  }
  return false
}

export function findInventoryByBarcode(inventory, code) {
  if (!Array.isArray(inventory) || !normalizeBarcode(code)) return null
  const index = inventory.findIndex((item) => barcodesMatch(item?.barcode, code))
  if (index === -1) return null
  return { item: inventory[index], index }
}

export function findCatalogHit(catalog, code) {
  if (!catalog || typeof catalog !== 'object') return null
  for (const key of barcodeKeys(code)) {
    if (catalog[key]) return catalog[key]
  }
  return null
}

export function parseBottleCount(value) {
  const count = parseInt(value, 10)
  return Number.isFinite(count) && count > 0 ? count : 1
}

export function bumpBottleCount(item = {}) {
  const nextCount = parseBottleCount(item.bottleCount) + 1
  const size = parseFloat(item.bottleSizeMl) || 0
  const remaining = parseFloat(item.amountRemaining) || 0
  return {
    ...item,
    bottleCount: String(nextCount),
    amountRemaining: size > 0
      ? String(Math.round((remaining + size) * 100) / 100)
      : (item.amountRemaining || '')
  }
}

export function inferSpiritType(text = '') {
  const haystack = ` ${String(text).toLowerCase()} `
  for (const [hint, type] of CATEGORY_HINTS) {
    if (haystack.includes(hint)) return type
  }
  return 'Other'
}

export function parseQuantityToMl(raw) {
  if (raw == null || raw === '') return ''
  const text = String(raw).toLowerCase().replace(/,/g, '.')
  const match = text.match(/([\d.]+)\s*(fl\.?\s*oz|floz|oz|ml|cl|l|liter|litre)?/i)
  if (!match) return ''
  const amount = parseFloat(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return ''

  const unit = (match[2] || 'ml').replace(/\s+/g, '').toLowerCase()
  if (unit === 'l' || unit.startsWith('liter') || unit.startsWith('litre')) {
    return String(Math.round(amount * 1000))
  }
  if (unit === 'cl') return String(Math.round(amount * 10))
  if (unit.includes('oz')) return String(Math.round(amount * 29.5735))
  return String(Math.round(amount))
}

// Match a size token like "750 ml", "1.75L", "25.4 fl oz", "70cl".
// Case-insensitive; requires a digit before the unit so bare "L" or "oz"
// inside a product name won't false-match.
const VOLUME_TOKEN_SOURCE =
  '(\\d+(?:[.,]\\d+)?)\\s*(ml|cl|l|liters?|litres?|fl\\.?\\s*oz|floz|oz)\\b'
const VOLUME_TOKEN_REGEX = new RegExp(VOLUME_TOKEN_SOURCE, 'gi')
// Same token plus optional surrounding separators/parens so we can strip the
// size cleanly out of a product title.
const VOLUME_TOKEN_STRIP_REGEX = new RegExp(
  `\\s*[\\(\\[\\-·\\|,–—]?\\s*${VOLUME_TOKEN_SOURCE}\\s*[\\)\\]\\-·\\|,–—]?\\s*`,
  'gi'
)

function volumeTokenToMl(amountRaw, unitRaw) {
  const amount = parseFloat(String(amountRaw).replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = String(unitRaw).toLowerCase().replace(/\s+/g, '').replace(/\./g, '')
  if (unit === 'l' || unit.startsWith('liter') || unit.startsWith('litre')) {
    return Math.round(amount * 1000)
  }
  if (unit === 'cl') return Math.round(amount * 10)
  if (unit.includes('oz')) return Math.round(amount * 29.5735)
  return Math.round(amount)
}

// Extract a bottle volume out of a free-form string (typically a product
// title) and return both the parsed millilitre value and a version of the
// string with the size token (plus leftover separators/parens) removed.
export function extractVolumeMl(text) {
  if (text == null) return { mlValue: null, cleaned: '' }
  const source = String(text)
  VOLUME_TOKEN_REGEX.lastIndex = 0
  const matches = []
  let m
  while ((m = VOLUME_TOKEN_REGEX.exec(source)) !== null) {
    matches.push(m)
    if (m.index === VOLUME_TOKEN_REGEX.lastIndex) VOLUME_TOKEN_REGEX.lastIndex++
  }
  if (matches.length === 0) return { mlValue: null, cleaned: source }
  // Prefer the last match: bottle sizes almost always trail the product name.
  const last = matches[matches.length - 1]
  const mlValue = volumeTokenToMl(last[1], last[2])
  VOLUME_TOKEN_STRIP_REGEX.lastIndex = 0
  const cleaned = source
    .replace(VOLUME_TOKEN_STRIP_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-·|,–—]+|[\s\-·|,–—]+$/g, '')
    .trim()
  return { mlValue, cleaned }
}

export function abvToProof(abv) {
  const value = parseFloat(abv)
  if (!Number.isFinite(value) || value <= 0) return ''
  return String(Math.round(value * 2))
}

export function productToInventoryItem(product = {}, barcode = '') {
  const structuredSize = product.bottleSizeMl ? String(product.bottleSizeMl) : ''
  const rawName = product.name ? String(product.name) : ''

  // Defensive cleanup: if the name still contains a size token (worker should
  // have already stripped it, but catalog hits and unknown providers may not),
  // extract it and remove the token from the display name.
  let name = rawName
  let size = structuredSize
  if (rawName) {
    const parsed = extractVolumeMl(rawName)
    if (parsed.cleaned !== rawName) name = parsed.cleaned
    if (!size && parsed.mlValue) size = String(parsed.mlValue)
  }

  const type = SPIRIT_TYPES.includes(product.type) ? product.type : inferSpiritType(product.type || '')
  return {
    type: type || 'Other',
    brand: product.brand ? String(product.brand) : '',
    name,
    proof: product.proof === 0 || product.proof ? String(product.proof) : '',
    bottleSizeMl: size,
    // A freshly-scanned bottle is "full" by default -- a known bottle size is
    // the best approximation we have for that.
    amountRemaining: product.amountRemaining ? String(product.amountRemaining) : size,
    flavorNotes: product.flavorNotes ? String(product.flavorNotes) : '',
    barcode: normalizeBarcode(barcode || product.barcode),
    bottleCount: String(parseBottleCount(product.bottleCount))
  }
}

export function catalogEntryFromItem(item = {}) {
  const barcode = normalizeBarcode(item.barcode)
  if (!barcode || !cleanText(item.name)) return null
  return {
    barcode,
    name: cleanText(item.name),
    brand: cleanText(item.brand),
    type: item.type || 'Other',
    proof: item.proof ? String(item.proof) : '',
    bottleSizeMl: item.bottleSizeMl ? String(item.bottleSizeMl) : ''
  }
}

export function mergeCatalogEntries(catalog = {}, inventory = []) {
  const next = { ...catalog }
  for (const item of inventory) {
    const entry = catalogEntryFromItem(item)
    if (!entry) continue
    for (const key of barcodeKeys(entry.barcode)) {
      next[key] = entry
    }
  }
  return next
}
