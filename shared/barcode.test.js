import { describe, expect, it } from 'vitest'
import {
  abvToProof,
  barcodeKeys,
  barcodesMatch,
  bumpBottleCount,
  catalogEntryFromItem,
  expandUpcE,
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
