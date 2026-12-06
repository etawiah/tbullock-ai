import { extractVolumeMl } from './barcode.js'

// Normalize a name/brand/type for shopping-list matching: drop any bottle size
// token, lowercase, strip punctuation, collapse whitespace. "La Marca Prosecco
// 750 ml" and "la marca  prosecco" both normalize to "la marca prosecco".
export function normalizeForMatch(text) {
  if (text == null) return ''
  const withoutSize = extractVolumeMl(String(text)).cleaned
  return withoutSize
    .toLowerCase()
    .replace(/[\u2018\u2019\u201C\u201D'"`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Find shopping-list entries that correspond to an inventory item that just
// arrived (via barcode scan, manual add, or the chat path). Returns a list of
// indices into `shoppingList`. Matching rules, each case-insensitive and with
// bottle-size tokens stripped first:
//   1. Exact match against the item's name (or brand+name).
//   2. Shopping entry == the item's type ("Prosecco" ~ type "Wine" when the
//      list type matches, "Vodka" ~ type "Vodka").
//   3. Brand equivalence when the shopping entry is a brand alone.
//   4. Whole-word substring: the shopping entry appears as a complete word
//      inside the item's name/brand/type, e.g. list "Prosecco" matches
//      inventory "La Marca Prosecco".
export function findShoppingMatches(shoppingList, invItem) {
  if (!invItem || !Array.isArray(shoppingList) || shoppingList.length === 0) {
    return []
  }

  const invName = normalizeForMatch(invItem.name)
  const invBrand = normalizeForMatch(invItem.brand)
  const invType = normalizeForMatch(invItem.type)
  const invFull = [invBrand, invName].filter(Boolean).join(' ').trim()
  const haystacks = [invFull, invName, invBrand, invType].filter(Boolean)

  const matches = []
  shoppingList.forEach((shopItem, index) => {
    if (!shopItem) return
    const shopName = normalizeForMatch(shopItem.name)
    if (!shopName) return
    const shopBrand = normalizeForMatch(shopItem.brand)

    // Rule 1: exact matches against name / brand+name.
    if (invName && shopName === invName) { matches.push(index); return }
    if (invFull && shopName === invFull) { matches.push(index); return }

    // Rule 2: shopping entry is literally the inventory category/type.
    if (invType && shopName === invType) { matches.push(index); return }

    // Rule 3: shopping entry names the brand only (e.g. list "Tito's" vs
    // scanned "Tito's Handmade Vodka").
    if (invBrand && shopName === invBrand) { matches.push(index); return }
    if (shopBrand && invBrand && shopBrand === invBrand && !shopName) {
      matches.push(index); return
    }

    // Rule 4: whole-word substring match inside any of the haystacks. We
    // require >= 3 chars to avoid matching initials; word boundaries keep
    // "gin" out of "ginger" and "rum" out of "crumble".
    if (shopName.length >= 3) {
      const pattern = new RegExp(`\\b${escapeRegExp(shopName)}\\b`)
      if (haystacks.some((h) => pattern.test(h))) {
        matches.push(index)
      }
    }
  })
  return matches
}

// Remove the given list indices from a shopping list and return the new list.
// Pure helper so the UI layer and tests share the same semantics.
export function removeShoppingIndices(shoppingList, indices) {
  if (!Array.isArray(shoppingList) || shoppingList.length === 0) return shoppingList || []
  const skip = new Set(indices)
  return shoppingList.filter((_, idx) => !skip.has(idx))
}
