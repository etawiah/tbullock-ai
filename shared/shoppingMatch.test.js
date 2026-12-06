import { describe, expect, it } from 'vitest'
import {
  findShoppingMatches,
  normalizeForMatch,
  removeShoppingIndices
} from './shoppingMatch.js'

describe('normalizeForMatch', () => {
  it('strips size tokens and punctuation and lowercases', () => {
    expect(normalizeForMatch('La Marca Prosecco 750ml')).toBe('la marca prosecco')
    expect(normalizeForMatch('Tito\'s Handmade Vodka (750 ml)')).toBe('titos handmade vodka')
    expect(normalizeForMatch('Jack & Coke')).toBe('jack and coke')
  })

  it('returns empty for nullish/blank values', () => {
    expect(normalizeForMatch(null)).toBe('')
    expect(normalizeForMatch('')).toBe('')
    expect(normalizeForMatch('   ')).toBe('')
  })
})

describe('findShoppingMatches', () => {
  it('matches a generic shopping entry to a scanned bottle (Eugene prosecco case)', () => {
    const shopping = [
      { name: 'Prosecco', brand: '', type: 'Recipe Ingredient' },
      { name: 'Lime juice', brand: '', type: 'Recipe Ingredient' }
    ]
    const invItem = {
      name: 'La Marca Prosecco',
      brand: 'La Marca',
      type: 'Wine',
      bottleSizeMl: '750'
    }
    expect(findShoppingMatches(shopping, invItem)).toEqual([0])
  })

  it('matches even when the inventory name still has a stray size token', () => {
    const shopping = [{ name: 'Prosecco', brand: '', type: 'Recipe Ingredient' }]
    const invItem = {
      name: 'La Marca Prosecco 750ml',
      brand: '',
      type: 'Wine'
    }
    expect(findShoppingMatches(shopping, invItem)).toEqual([0])
  })

  it('matches shopping entries against the inventory type (vodka)', () => {
    const shopping = [{ name: 'Vodka', brand: '', type: 'Recipe Ingredient' }]
    const invItem = {
      name: 'Grey Goose',
      brand: 'Grey Goose',
      type: 'Vodka'
    }
    expect(findShoppingMatches(shopping, invItem)).toEqual([0])
  })

  it('matches on brand when the shopping entry names the brand only', () => {
    const shopping = [{ name: "Tito's", brand: '', type: 'Recipe Ingredient' }]
    const invItem = {
      name: 'Handmade Vodka',
      brand: "Tito's",
      type: 'Vodka'
    }
    expect(findShoppingMatches(shopping, invItem)).toEqual([0])
  })

  it('returns every candidate when multiple shopping entries could match', () => {
    const shopping = [
      { name: 'Prosecco', brand: '', type: 'Recipe Ingredient' },
      { name: 'La Marca Prosecco', brand: 'La Marca', type: 'Wine' },
      { name: 'Vodka', brand: '', type: 'Recipe Ingredient' }
    ]
    const invItem = {
      name: 'La Marca Prosecco DOCG 750 ml',
      brand: 'La Marca',
      type: 'Wine'
    }
    expect(findShoppingMatches(shopping, invItem)).toEqual([0, 1])
  })

  it('does not match on a short false-positive substring', () => {
    const shopping = [{ name: 'Gin', brand: '', type: 'Recipe Ingredient' }]
    const invItem = {
      name: 'Ginger Beer',
      brand: 'Fever-Tree',
      type: 'Mixer'
    }
    expect(findShoppingMatches(shopping, invItem)).toEqual([])
  })

  it('still matches "Gin" against a real gin bottle', () => {
    const shopping = [{ name: 'Gin', brand: '', type: 'Recipe Ingredient' }]
    const invItem = {
      name: 'Beefeater London Dry Gin',
      brand: 'Beefeater',
      type: 'Gin'
    }
    expect(findShoppingMatches(shopping, invItem)).toEqual([0])
  })

  it('ignores empty/invalid inputs', () => {
    expect(findShoppingMatches(null, { name: 'foo' })).toEqual([])
    expect(findShoppingMatches([], { name: 'foo' })).toEqual([])
    expect(findShoppingMatches([{ name: 'foo' }], null)).toEqual([])
  })

  it('is case-insensitive', () => {
    const shopping = [{ name: 'PROSECCO', brand: '', type: '' }]
    const invItem = { name: 'la marca prosecco', brand: 'la marca', type: 'wine' }
    expect(findShoppingMatches(shopping, invItem)).toEqual([0])
  })
})

describe('removeShoppingIndices', () => {
  it('removes the given indices and keeps order', () => {
    const list = [
      { name: 'a' },
      { name: 'b' },
      { name: 'c' },
      { name: 'd' }
    ]
    expect(removeShoppingIndices(list, [1, 3])).toEqual([{ name: 'a' }, { name: 'c' }])
  })

  it('returns the list untouched when no indices are given', () => {
    const list = [{ name: 'a' }]
    expect(removeShoppingIndices(list, [])).toEqual([{ name: 'a' }])
  })

  it('handles empty lists', () => {
    expect(removeShoppingIndices([], [0])).toEqual([])
    expect(removeShoppingIndices(null, [0])).toEqual([])
  })
})
