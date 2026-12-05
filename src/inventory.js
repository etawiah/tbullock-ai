import { SPIRIT_TYPES, normalizeBarcode, parseBottleCount } from '../shared/barcode.js'

export { SPIRIT_TYPES }

export const createEmptyInventoryItem = () => ({
  type: 'Vodka',
  brand: '',
  name: '',
  proof: '',
  bottleSizeMl: '',
  amountRemaining: '',
  flavorNotes: '',
  barcode: '',
  bottleCount: '1'
})

export const normalizeInventoryItem = (item) => {
  if (!item || typeof item !== 'object') {
    return createEmptyInventoryItem()
  }

  const rawType = item.type ? String(item.type) : ''
  const normalizedType = rawType ? rawType : 'Other'
  const hasExplicitAmount = item.amountRemaining === 0 || Boolean(item.amountRemaining)
  // Legacy `quantity` was remaining volume, not bottle count. Never treat it as bottleCount.
  const amountFromLegacy = !hasExplicitAmount && item.quantity ? String(item.quantity) : ''
  const barcode = item.barcode ? normalizeBarcode(item.barcode) : ''

  return {
    type: SPIRIT_TYPES.includes(normalizedType) ? normalizedType : (normalizedType || 'Other'),
    brand: item.brand ? String(item.brand) : '',
    name: item.name ? String(item.name) : '',
    proof: item.proof === 0 || item.proof ? String(item.proof) : '',
    bottleSizeMl: item.bottleSizeMl === 0 || item.bottleSizeMl ? String(item.bottleSizeMl) : '',
    amountRemaining: hasExplicitAmount ? String(item.amountRemaining) : amountFromLegacy,
    flavorNotes: item.flavorNotes
      ? String(item.flavorNotes)
      : (amountFromLegacy && item.unit ? `Legacy amount tracked as ${amountFromLegacy} ${item.unit}` : ''),
    barcode,
    bottleCount: String(parseBottleCount(item.bottleCount))
  }
}

export const ensureInventoryShape = (items = []) => items.map(normalizeInventoryItem)

export const shouldSkipFlavorNotes = (item = {}) => {
  const skippedTypes = ['tool', 'other']
  const type = (item.type || '').toLowerCase()
  return skippedTypes.includes(type)
}

export const countItemsMissingFlavorNotes = (items = []) =>
  items.filter((item) => {
    if (shouldSkipFlavorNotes(item)) return false
    const hasName = item.name && item.name.trim().length > 0
    const hasNotes = item.flavorNotes && item.flavorNotes.trim().length > 0
    return hasName && !hasNotes
  }).length
