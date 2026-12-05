import { describe, expect, it } from 'vitest'
import { createEmptyInventoryItem, ensureInventoryShape, normalizeInventoryItem } from './inventory.js'

describe('inventory migration', () => {
  it('keeps existing bottles and adds empty barcode fields', () => {
    const [item] = ensureInventoryShape([{
      type: 'Scotch',
      name: 'Laphroaig Islay Single Malt Oak Select',
      proof: '80',
      bottleSizeMl: '750',
      amountRemaining: '750',
      flavorNotes: 'Sweet, Subtle, Smoke'
    }])

    expect(item.name).toBe('Laphroaig Islay Single Malt Oak Select')
    expect(item.flavorNotes).toBe('Sweet, Subtle, Smoke')
    expect(item.amountRemaining).toBe('750')
    expect(item.barcode).toBe('')
    expect(item.bottleCount).toBe('1')
  })

  it('does not treat legacy quantity as bottle count', () => {
    const item = normalizeInventoryItem({
      type: 'Gin',
      name: 'Beefeater',
      quantity: '500',
      unit: 'ml'
    })
    expect(item.amountRemaining).toBe('500')
    expect(item.bottleCount).toBe('1')
    expect(item.flavorNotes).toContain('Legacy amount')
  })

  it('preserves a saved barcode and bottle count', () => {
    const item = normalizeInventoryItem({
      type: 'Vodka',
      name: 'Tito\'s Handmade Vodka',
      barcode: '850-0000-12342',
      bottleCount: '2',
      bottleSizeMl: '750',
      amountRemaining: '1500'
    })
    expect(item.barcode).toBe('850000012342')
    expect(item.bottleCount).toBe('2')
  })

  it('createEmptyInventoryItem includes barcode fields', () => {
    expect(createEmptyInventoryItem()).toMatchObject({
      barcode: '',
      bottleCount: '1'
    })
  })
})
