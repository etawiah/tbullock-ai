import { describe, expect, it } from 'vitest'
import {
  abvToProof,
  barcodeKeys,
  barcodesMatch,
  bumpBottleCount,
  catalogEntryFromItem,
  expandUpcE,
  extractVolumeMl,
  findCatalogHit,
  findInventoryByBarcode,
  inferSpiritType,
  isPlausibleBarcode,
  mergeCatalogEntries,
  normalizeBarcode,
  parseQuantityToMl,
  productToInventoryItem
} from './barcode.js'

describe('normalizeBarcode', () => {
  it('strips non-digits', () => {
    expect(normalizeBarcode('0 12345-67890 5')).toBe('012345678905')
  })

  it('handles empty values', () => {
    expect(normalizeBarcode('')).toBe('')
    expect(normalizeBarcode(null)).toBe('')
  })
})

describe('barcode matching', () => {
  it('treats UPC-A and EAN-13 with a leading zero as the same bottle', () => {
    expect(barcodesMatch('123456789012', '0123456789012')).toBe(true)
    expect(barcodesMatch('012345678905', '012345678905')).toBe(true)
    expect(barcodesMatch('012345678905', '999999999999')).toBe(false)
    expect([...barcodeKeys('123456789012')]).toContain('0123456789012')
  })

  it('expands UPC-E into UPC-A keys', () => {
    const expanded = expandUpcE('04252614')
    expect(expanded).toHaveLength(12)
    expect(barcodeKeys('04252614').has(expanded)).toBe(true)
  })

  it('finds an inventory item by equivalent barcodes', () => {
    const inventory = [
      { name: 'Other', barcode: '' },
      { name: 'Grey Goose', barcode: '087116070010' }
    ]
    const match = findInventoryByBarcode(inventory, '0087116070010')
    expect(match.index).toBe(1)
    expect(match.item.name).toBe('Grey Goose')
  })

  it('rejects implausible codes', () => {
    expect(isPlausibleBarcode('123')).toBe(false)
    expect(isPlausibleBarcode('850000012342')).toBe(true)
  })
})

describe('product mapping helpers', () => {
  it('maps spirit types from product text', () => {
    expect(inferSpiritType('Beverages > Hard Liquor > Vodka')).toBe('Vodka')
    expect(inferSpiritType('Islay Single Malt Scotch Whisky')).toBe('Scotch')
    expect(inferSpiritType('Sweet vermouth')).toBe('Vermouth')
    expect(inferSpiritType('Potato chips')).toBe('Other')
  })

  it('parses bottle sizes into milliliters', () => {
    expect(parseQuantityToMl('750 ml')).toBe('750')
    expect(parseQuantityToMl('1.75 L')).toBe('1750')
    expect(parseQuantityToMl('70cl')).toBe('700')
    expect(parseQuantityToMl('33.8 fl oz')).toBe('1000')
  })

  it('converts ABV to US proof', () => {
    expect(abvToProof(40)).toBe('80')
    expect(abvToProof('')).toBe('')
  })

  it('prefills an inventory item from lookup data', () => {
    const item = productToInventoryItem({
      name: 'Tito\'s Handmade Vodka',
      brand: 'Tito\'s',
      type: 'Vodka',
      proof: '80',
      bottleSizeMl: '750'
    }, '850000012342')

    expect(item).toMatchObject({
      name: 'Tito\'s Handmade Vodka',
      brand: 'Tito\'s',
      type: 'Vodka',
      proof: '80',
      bottleSizeMl: '750',
      amountRemaining: '750',
      barcode: '850000012342',
      bottleCount: '1'
    })
  })
})

describe('quantity bumping', () => {
  it('increments bottle count and adds a full bottle to remaining volume', () => {
    const next = bumpBottleCount({
      name: 'Tito\'s',
      barcode: '850000012342',
      bottleCount: '1',
      bottleSizeMl: '750',
      amountRemaining: '200',
      flavorNotes: 'Keep me'
    })
    expect(next.bottleCount).toBe('2')
    expect(next.amountRemaining).toBe('950')
    expect(next.flavorNotes).toBe('Keep me')
    expect(next.barcode).toBe('850000012342')
  })

  it('still increments when bottle size is unknown', () => {
    const next = bumpBottleCount({ bottleCount: '3', amountRemaining: '100' })
    expect(next.bottleCount).toBe('4')
    expect(next.amountRemaining).toBe('100')
  })
})

describe('extractVolumeMl', () => {
  const cases = [
    // Common bottle sizes trailing the product name.
    ['La Marca Prosecco 750ml', 750, 'La Marca Prosecco'],
    ['La Marca Prosecco 750 ml', 750, 'La Marca Prosecco'],
    ['La Marca Prosecco 750mL', 750, 'La Marca Prosecco'],
    ['Captain Morgan Spiced Rum 1.75L', 1750, 'Captain Morgan Spiced Rum'],
    ['Tito\'s Handmade Vodka (750 ml)', 750, 'Tito\'s Handmade Vodka'],
    ['Patrón Silver Tequila - 1 L', 1000, 'Patrón Silver Tequila'],
    ['Smirnoff Mini 50ml', 50, 'Smirnoff Mini'],
    ['Grey Goose 1.5 L Vodka', 1500, 'Grey Goose Vodka'],
    ['Woodford Reserve 25.4 fl oz', 751, 'Woodford Reserve'],
    ['Angel\'s Envy 375ml Half Bottle', 375, 'Angel\'s Envy Half Bottle'],
    ['Hendricks Gin 70cl', 700, 'Hendricks Gin'],
    ['Pinch of Bitters 50 mL', 50, 'Pinch of Bitters'],
    ['Dom Perignon Champagne 1.75 L Brut', 1750, 'Dom Perignon Champagne Brut'],
    ['Suze Aperitif 1,0 L', 1000, 'Suze Aperitif'],
    ['Bulleit Bourbon 750ML', 750, 'Bulleit Bourbon'],
    ['Veuve Clicquot Yellow Label 750 ML.', 750, 'Veuve Clicquot Yellow Label .'],

    // No size token -- cleaned string is the original (trimmed if needed).
    ['Tito\'s Handmade Vodka', null, 'Tito\'s Handmade Vodka'],
    ['Lillet Rouge Aperitif Wine', null, 'Lillet Rouge Aperitif Wine']
  ]

  it.each(cases)('parses "%s" -> %sml / "%s"', (input, expectedMl, expectedName) => {
    const result = extractVolumeMl(input)
    expect(result.mlValue).toBe(expectedMl)
    expect(result.cleaned).toBe(expectedName)
  })

  it('returns an empty payload for nullish input', () => {
    expect(extractVolumeMl(null)).toEqual({ mlValue: null, cleaned: '' })
    expect(extractVolumeMl(undefined)).toEqual({ mlValue: null, cleaned: '' })
  })

  it('does not false-match "L" or "oz" tokens without a leading digit', () => {
    expect(extractVolumeMl('La Marca Prosecco').mlValue).toBeNull()
    expect(extractVolumeMl('Grand Marnier Cordon Rouge').mlValue).toBeNull()
  })
})

describe('productToInventoryItem size stripping', () => {
  it('uses a structured size over the title when both are present', () => {
    const item = productToInventoryItem({
      name: 'La Marca Prosecco 750ml',
      bottleSizeMl: '750',
      type: 'Wine'
    }, '123')
    expect(item.name).toBe('La Marca Prosecco')
    expect(item.bottleSizeMl).toBe('750')
    expect(item.amountRemaining).toBe('750')
  })

  it('parses size from the title when no structured size is provided', () => {
    const item = productToInventoryItem({
      name: 'Hendricks Gin 1L',
      type: 'Gin'
    }, '456')
    expect(item.name).toBe('Hendricks Gin')
    expect(item.bottleSizeMl).toBe('1000')
    // Fresh bottles are stored as "full" (remaining == size).
    expect(item.amountRemaining).toBe('1000')
  })

  it('leaves the name alone when the title has no size', () => {
    const item = productToInventoryItem({
      name: 'Tito\'s Handmade Vodka',
      type: 'Vodka',
      bottleSizeMl: '750'
    }, '789')
    expect(item.name).toBe('Tito\'s Handmade Vodka')
    expect(item.bottleSizeMl).toBe('750')
    expect(item.amountRemaining).toBe('750')
  })
})

describe('confirmed barcode catalog', () => {
  it('stores confirmed bottles under UPC and EAN keys', () => {
    const catalog = mergeCatalogEntries({}, [{
      name: 'Tito\'s Handmade Vodka',
      brand: 'Tito\'s',
      type: 'Vodka',
      barcode: '850000012342',
      proof: '80',
      bottleSizeMl: '750'
    }])

    expect(findCatalogHit(catalog, '0850000012342').name).toBe('Tito\'s Handmade Vodka')
    expect(catalogEntryFromItem({ name: '', barcode: '123456789012' })).toBeNull()
  })
})
