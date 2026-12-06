import {
  abvToProof,
  barcodeKeys,
  cleanText,
  extractVolumeMl,
  findCatalogHit,
  inferSpiritType,
  isPlausibleBarcode,
  mergeCatalogEntries,
  normalizeBarcode,
  parseQuantityToMl
} from '../shared/barcode.js'

const USER_AGENT = 'BarGPT/1.0 (https://bartender.tawiah.net)'
const LOOKUP_TIMEOUT_MS = 8000
const CATALOG_KEY = 'barcode-catalog'

const OFF_FIELDS = [
  'code',
  'status',
  'product_name',
  'product_name_en',
  'generic_name',
  'brands',
  'categories',
  'categories_tags',
  'quantity',
  'nutriments'
].join(',')

function withTimeout(fetchImpl, url, options = {}, timeoutMs = LOOKUP_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return fetchImpl(url, { ...options, signal: controller.signal }).finally(() => {
    clearTimeout(timer)
  })
}

// Prefer a structured size from the lookup API; if none is provided, pull a
// size token out of the title. In both cases strip the token from the display
// name so Eugene doesn't see "Brand Prosecco 750ml" as the item name.
function resolveNameAndSize(rawName, structuredSizeRaw) {
  const structured = parseQuantityToMl(structuredSizeRaw || '')
  const parsed = extractVolumeMl(rawName)
  const cleanedName = cleanText(parsed.cleaned || rawName)
  const sizeFromTitle = parsed.mlValue ? String(parsed.mlValue) : ''
  return {
    name: cleanedName,
    bottleSizeMl: structured || sizeFromTitle || ''
  }
}

export function mapOpenFoodFactsProduct(data, barcode) {
  const product = data?.product
  if (!product || data?.status === 0) return null

  const rawName = cleanText(
    product.product_name_en ||
    product.product_name ||
    product.generic_name ||
    ''
  )
  if (!rawName) return null

  const brand = cleanText(String(product.brands || '').split(',')[0] || '')
  const { name, bottleSizeMl } = resolveNameAndSize(rawName, product.quantity)
  if (!name) return null

  const categoryText = [
    product.categories,
    ...(Array.isArray(product.categories_tags) ? product.categories_tags : []),
    name,
    brand
  ].join(' ')
  const abv = product.nutriments?.alcohol ?? product.nutriments?.alcohol_value

  return {
    name,
    brand,
    type: inferSpiritType(categoryText),
    proof: abvToProof(abv),
    bottleSizeMl,
    barcode: normalizeBarcode(data.code || barcode)
  }
}

export function mapUpcItemDbItem(item, barcode) {
  if (!item) return null
  const rawName = cleanText(item.title || '')
  if (!rawName) return null

  const { name, bottleSizeMl } = resolveNameAndSize(rawName, item.size)
  if (!name) return null

  return {
    name,
    brand: cleanText(item.brand || ''),
    type: inferSpiritType([item.category, item.title, item.brand].join(' ')),
    proof: '',
    bottleSizeMl,
    barcode: normalizeBarcode(item.ean || item.upc || barcode)
  }
}

async function lookupOpenFacts(barcode, host, fetchImpl) {
  const url = `https://${host}/api/v2/product/${encodeURIComponent(barcode)}?product_type=all&fields=${OFF_FIELDS}`
  const response = await withTimeout(fetchImpl, url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT
    }
  })
  if (response.status === 404) return null
  if (!response.ok) return null
  const data = await response.json()
  return mapOpenFoodFactsProduct(data, barcode)
}

async function lookupOpenFoodFacts(barcode, fetchImpl) {
  const fromFood = await lookupOpenFacts(barcode, 'world.openfoodfacts.org', fetchImpl)
  if (fromFood) return fromFood
  return lookupOpenFacts(barcode, 'world.openproductsfacts.org', fetchImpl)
}

function upcItemDbRequest(barcode, env = {}) {
  const apiKey = typeof env.UPCITEMDB_API_KEY === 'string' ? env.UPCITEMDB_API_KEY.trim() : ''
  const encoded = encodeURIComponent(barcode)
  if (apiKey) {
    return {
      url: `https://api.upcitemdb.com/prod/v1/lookup?upc=${encoded}`,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        user_key: apiKey,
        key_type: '3scale'
      }
    }
  }
  return {
    url: `https://api.upcitemdb.com/prod/trial/lookup?upc=${encoded}`,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    }
  }
}

async function lookupUpcItemDb(barcode, env, fetchImpl) {
  const { url, headers } = upcItemDbRequest(barcode, env)
  const response = await withTimeout(fetchImpl, url, { headers })
  if (response.status === 404 || response.status === 429) return null
  if (!response.ok) return null
  const data = await response.json()
  const item = Array.isArray(data?.items) ? data.items[0] : null
  return mapUpcItemDbItem(item, barcode)
}

export async function readBarcodeCatalog(env) {
  try {
    return await env.BARTENDER_KV.get(CATALOG_KEY, { type: 'json' }) || {}
  } catch (error) {
    console.error('Failed to read barcode catalog:', error)
    return {}
  }
}

export async function upsertBarcodeCatalog(env, inventory) {
  if (!Array.isArray(inventory) || inventory.length === 0) return
  const current = await readBarcodeCatalog(env)
  const merged = mergeCatalogEntries(current, inventory)
  if (JSON.stringify(current) === JSON.stringify(merged)) return
  await env.BARTENDER_KV.put(CATALOG_KEY, JSON.stringify(merged))
}

export async function lookupBarcode(code, env, fetchImpl = fetch) {
  const barcode = normalizeBarcode(code)
  if (!isPlausibleBarcode(barcode)) {
    return { found: false, barcode, reason: 'invalid' }
  }

  const catalog = await readBarcodeCatalog(env)
  const catalogHit = findCatalogHit(catalog, barcode)
  if (catalogHit) {
    return {
      found: true,
      source: 'catalog',
      product: {
        ...catalogHit,
        barcode
      }
    }
  }

  try {
    const openFacts = await lookupOpenFoodFacts(barcode, fetchImpl)
    if (openFacts) {
      return { found: true, source: 'openfoodfacts', product: openFacts }
    }
  } catch (error) {
    console.error('Open Food Facts lookup failed:', error?.message || error)
  }

  try {
    const upcItem = await lookupUpcItemDb(barcode, env, fetchImpl)
    if (upcItem) {
      return { found: true, source: 'upcitemdb', product: upcItem }
    }
  } catch (error) {
    console.error('UPCitemdb lookup failed:', error?.message || error)
  }

  return { found: false, barcode, reason: 'not_found' }
}

export { barcodeKeys, CATALOG_KEY }
