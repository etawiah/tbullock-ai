import { describe, expect, it, vi } from 'vitest'
import { lookupBarcode, mapOpenFoodFactsProduct, mapUpcItemDbItem } from './barcodeLookup.js'

describe('Open Food Facts mapping', () => {
  it('prefills name, brand, spirit type, proof and size', () => {
    const mapped = mapOpenFoodFactsProduct({
      status: 1,
      code: '5010677552017',
      product: {
        product_name: 'Tanqueray London Dry Gin',
        brands: 'Tanqueray, Diageo',
        categories: 'Beverages, Alcoholic beverages, Gins',
        categories_tags: ['en:gins'],
        quantity: '750 ml',
        nutriments: { alcohol: 47.3 }
      }
    }, '5010677552017')

    expect(mapped).toMatchObject({
      name: 'Tanqueray London Dry Gin',
      brand: 'Tanqueray',
      type: 'Gin',
      proof: '95',
      bottleSizeMl: '750',
      barcode: '5010677552017'
    })
  })

  it('strips a size trailing the title and keeps the structured size', () => {
    const mapped = mapOpenFoodFactsProduct({
      status: 1,
      code: '0001112223334',
      product: {
        product_name: 'La Marca Prosecco 750ml',
        brands: 'La Marca',
        categories: 'Beverages, Sparkling wines, Prosecco',
        quantity: '750 ml'
      }
    }, '0001112223334')

    expect(mapped.name).toBe('La Marca Prosecco')
    expect(mapped.bottleSizeMl).toBe('750')
    expect(mapped.type).toBe('Wine')
  })

  it('parses a title volume when no structured quantity is provided', () => {
    const mapped = mapOpenFoodFactsProduct({
      status: 1,
      code: '0001112223335',
      product: {
        product_name: 'Captain Morgan Spiced Rum 1.75L',
        brands: 'Captain Morgan',
        categories: 'Beverages, Rums'
      }
    }, '0001112223335')

    expect(mapped.name).toBe('Captain Morgan Spiced Rum')
    expect(mapped.bottleSizeMl).toBe('1750')
    expect(mapped.type).toBe('Rum')
  })

  it('returns null when the product is missing', () => {
    expect(mapOpenFoodFactsProduct({ status: 0 }, '123')).toBeNull()
  })
})

describe('UPCitemdb mapping', () => {
  it('uses title, brand, category and size', () => {
    const mapped = mapUpcItemDbItem({
      title: 'Maker\'s Mark Kentucky Straight Bourbon',
      brand: 'Maker\'s Mark',
      category: 'Food, Beverages & Tobacco > Alcoholic Beverages > Hard Liquor > Bourbon',
      size: '1 L',
      ean: '0085272008148'
    }, '85272008148')

    expect(mapped).toMatchObject({
      name: 'Maker\'s Mark Kentucky Straight Bourbon',
      brand: 'Maker\'s Mark',
      type: 'Bourbon',
      bottleSizeMl: '1000',
      barcode: '0085272008148'
    })
  })

  it('parses size from the title when UPCitemdb omits a size field', () => {
    const mapped = mapUpcItemDbItem({
      title: 'Grey Goose Vodka 1.75L',
      brand: 'Grey Goose',
      category: 'Vodka',
      ean: '0080480280017'
    }, '80480280017')

    expect(mapped.name).toBe('Grey Goose Vodka')
    expect(mapped.bottleSizeMl).toBe('1750')
    expect(mapped.type).toBe('Vodka')
  })

  it('still strips a trailing size token when size is also structured', () => {
    const mapped = mapUpcItemDbItem({
      title: 'Hendricks Gin (750 ml)',
      brand: 'Hendricks',
      category: 'Gin',
      size: '750ml',
      ean: '0012345678905'
    }, '12345678905')

    expect(mapped.name).toBe('Hendricks Gin')
    expect(mapped.bottleSizeMl).toBe('750')
  })
})

describe('lookupBarcode', () => {
  it('returns catalog hits without calling the network', async () => {
    const fetchImpl = vi.fn()
    const env = {
      BARTENDER_KV: {
        get: async () => ({
          '850000012342': {
            name: 'Tito\'s Handmade Vodka',
            brand: 'Tito\'s',
            type: 'Vodka',
            proof: '80',
            bottleSizeMl: '750'
          }
        })
      }
    }

    const result = await lookupBarcode('0850000012342', env, fetchImpl)
    expect(result.found).toBe(true)
    expect(result.source).toBe('catalog')
    expect(result.product.name).toBe('Tito\'s Handmade Vodka')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('tries Open Food Facts then UPCitemdb', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('openfoodfacts')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 0 })
        }
      }
      if (String(url).includes('openproductsfacts')) {
        return { ok: false, status: 404, json: async () => ({}) }
      }
      if (String(url).includes('upcitemdb')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [{
              title: 'Campari',
              brand: 'Campari',
              category: 'Aperitif',
              ean: '8000040000017'
            }]
          })
        }
      }
      throw new Error(`unexpected url ${url}`)
    })

    const env = {
      BARTENDER_KV: { get: async () => ({}) }
    }

    const result = await lookupBarcode('8000040000017', env, fetchImpl)
    expect(result.found).toBe(true)
    expect(result.source).toBe('upcitemdb')
    expect(result.product.type).toBe('Aperitif')
  })

  it('returns not_found when every source misses', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({})
    }))
    const result = await lookupBarcode('000000000000', {
      BARTENDER_KV: { get: async () => ({}) }
    }, fetchImpl)
    expect(result).toMatchObject({ found: false, reason: 'not_found' })
  })
})
