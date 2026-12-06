import React, { useState, useEffect, useRef, memo } from 'react'
import { flushSync } from 'react-dom'
import MenuEditor from './components/MenuEditor'
import BottomTabBar from './components/BottomTabBar'
import BarcodeScanner, { ExistingBottleSheet } from './components/BarcodeScanner'
import {
  SPIRIT_TYPES,
  countItemsMissingFlavorNotes,
  createEmptyInventoryItem,
  ensureInventoryShape,
  shouldSkipFlavorNotes
} from './inventory'
import {
  bumpBottleCount,
  findInventoryByBarcode,
  normalizeBarcode,
  parseBottleCount,
  productToInventoryItem
} from '../shared/barcode.js'
import { findShoppingMatches, removeShoppingIndices } from '../shared/shoppingMatch.js'
import { applyTheme, persistDarkMode, readStoredDarkMode, resolveDarkMode } from './theme'
import { beginUserMedia, stopStream } from './camera'

// Unit conversion utilities
const ozToMl = (oz) => oz * 29.5735
const lToMl = (l) => l * 1000
const mlToOz = (ml) => ml / 29.5735
const mlToL = (ml) => ml / 1000

const convertToMl = (value, unit) => {
  const num = parseFloat(value)
  if (isNaN(num)) return ''
  if (unit === 'oz') return String(Math.round(ozToMl(num) * 100) / 100)
  if (unit === 'L') return String(Math.round(lToMl(num) * 100) / 100)
  return String(num)
}

const convertFromMl = (mlValue, targetUnit) => {
  const ml = parseFloat(mlValue)
  if (isNaN(ml)) return ''
  if (targetUnit === 'oz') return String(Math.round(mlToOz(ml) * 100) / 100)
  if (targetUnit === 'L') return String(Math.round(mlToL(ml) * 1000) / 1000)
  return String(ml)
}

// Progress Bar Component for Bottle Fill Levels
// #22: Memoized to prevent unnecessary re-renders
const ProgressBar = memo(function ProgressBar({ current, total }) {
  const percentage = total > 0 ? Math.min(100, (current / total) * 100) : 0

  // Color coding: green (>50%), yellow (25-50%), red (<25%)
  let barColor = '#10b981' // green
  if (percentage < 25) barColor = '#ef4444' // red
  else if (percentage < 50) barColor = '#f59e0b' // yellow

  return (
    <div style={{
      width: '100%',
      height: '8px',
      background: 'var(--track)',
      borderRadius: '4px',
      overflow: 'hidden',
      marginTop: '4px'
    }}>
      <div style={{
        width: `${percentage}%`,
        height: '100%',
        background: barColor,
        transition: 'width 0.3s ease, background 0.3s ease'
      }} />
    </div>
  )
});

// Helper function to check if item should show progress/stock indicators
const shouldShowProgress = (itemType) => {
  const noProgressTypes = ['other', 'garnish', 'tool', 'bitters']
  return !noProgressTypes.includes((itemType || '').toLowerCase())
}

// Helper function to determine stock level
// Uses absolute ml threshold (120ml ≈ 4oz) for critical level, then percentage for others
const getStockLevel = (current, total) => {
  const currentMl = parseFloat(current) || 0
  const totalMl = parseFloat(total) || 0

  // Critical: Less than 120ml (4 oz) remaining, regardless of bottle size
  if (currentMl < 120) {
    return { level: 'critical', label: '🔴 Critical', color: '#dc2626' }
  }

  // Low: Less than 25% full
  const percentage = totalMl > 0 ? (currentMl / totalMl) * 100 : 0
  if (percentage < 25) return { level: 'low', label: '🟡 Low Stock', color: '#f59e0b' }

  // Medium: Less than 50% full
  if (percentage < 50) return { level: 'medium', label: '🟢 Medium', color: '#10b981' }

  // Good: 50%+ full
  return { level: 'good', label: '🟢 Good', color: '#10b981' }
}

const PurpleMoonIcon = ({ size = 24, style = {} }) => (
  <img
    src="/purple-moon-logo.png"
    alt="Purple moon"
    width={size}
    height={size}
    loading="lazy"
    style={{
      display: 'inline-block',
      width: size,
      height: size,
      objectFit: 'contain',
      ...style
    }}
  />
)

const normalizeSearchText = (value) => {
  if (!value) return ''
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const buildItemSearchText = (item) => {
  const parts = [
    item.brand,
    item.name,
    item.type,
    item.flavorNotes,
    item.proof,
    item.bottleSizeMl,
    item.amountRemaining,
    item.barcode
  ]
  return normalizeSearchText(parts.filter(Boolean).join(' '))
}

// Recipe Builder Component
// #22: Memoized to prevent unnecessary re-renders
const RecipeBuilder = memo(function RecipeBuilder({ recipe, inventory, onSave, onCancel }) {
  const [name, setName] = useState(recipe?.name || '')
  const [ingredients, setIngredients] = useState(recipe?.ingredients || [])
  const [instructions, setInstructions] = useState(recipe?.instructions || '')
  const [glass, setGlass] = useState(recipe?.glass || '')
  const [garnish, setGarnish] = useState(recipe?.garnish || '')
  const [tags, setTags] = useState(recipe?.tags || '')
  const [menuDescription, setMenuDescription] = useState(recipe?.menuDescription || '')
  const [primarySpirit, setPrimarySpirit] = useState(recipe?.primarySpirit || 'other')

  const inventoryOptions = (() => {
    const seen = new Set()
    return inventory
      .map(item => {
        const labelParts = []
        if (item.brand) labelParts.push(item.brand)
        if (item.name) labelParts.push(item.name)
        const typeLabel = item.type ? ` (${item.type})` : ''
        return {
          value: item.name || '',
          label: `${labelParts.join(' · ')}${typeLabel}`.trim() || item.name || 'Unnamed bottle'
        }
      })
      .filter(option => {
        const key = option.value.toLowerCase().trim()
        if (!key || seen.has(key)) return false
        seen.add(key)
        return true
      })
      .sort((a, b) => a.label.localeCompare(b.label))
  })()

  const addIngredient = () => {
    setIngredients([...ingredients, { name: '', amount: '', unit: 'ml' }])
  }

  const updateIngredient = (idx, field, value) => {
    const updated = [...ingredients]
    updated[idx][field] = value
    setIngredients(updated)
  }

  const removeIngredient = (idx) => {
    setIngredients(ingredients.filter((_, i) => i !== idx))
  }

  const handleSave = () => {
    if (!name.trim()) {
      alert('Please enter a recipe name')
      return
    }
    if (ingredients.length === 0) {
      alert('Please add at least one ingredient')
      return
    }
    const validIngredients = ingredients.filter(ing => ing.name && ing.amount)
    if (validIngredients.length === 0) {
      alert('Please complete at least one ingredient')
      return
    }

    const recipeData = {
      id: recipe?.id || Date.now(),
      name: name.trim(),
      ingredients: validIngredients,
      instructions: instructions.trim(),
      glass: glass.trim(),
      garnish: garnish.trim(),
      tags: tags.trim(),
      menuDescription: menuDescription.trim(),
      primarySpirit: primarySpirit,
      created: recipe?.created || Date.now(),
      selectedBottles: recipe?.selectedBottles || {}
    }
    onSave(recipeData)
  }

  return (
    <div style={{ background: 'var(--surface)', borderRadius: '8px', padding: '20px', border: '1px solid var(--border)' }}>
      <h3 style={{ marginTop: 0 }}>{recipe ? 'Edit Recipe' : 'Create New Recipe'}</h3>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Recipe Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g., Classic Margarita"
          style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
        />
      </div>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Ingredients</label>
        {ingredients.map((ing, idx) => (
          <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px', padding: '12px', background: 'var(--surface-muted)', borderRadius: '8px', border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: '600' }}>Ingredient</label>
              <input
                type="text"
                list={`ingredient-options-${idx}`}
                value={ing.name}
                onChange={(e) => updateIngredient(idx, 'name', e.target.value)}
                placeholder="Start typing an ingredient..."
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
              />
              <datalist id={`ingredient-options-${idx}`}>
                {inventoryOptions.map((option, optionIdx) => (
                  <option key={`${option.value}-${optionIdx}`} value={option.value} label={option.label} />
                ))}
              </datalist>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }}>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: '600' }}>Amount</label>
                <input
                  type="number"
                  value={ing.amount}
                  onChange={(e) => updateIngredient(idx, 'amount', e.target.value)}
                  placeholder="2"
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
                />
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <label style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: '600' }}>Unit</label>
                <select
                  value={ing.unit}
                  onChange={(e) => updateIngredient(idx, 'unit', e.target.value)}
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
                >
                  <option value="ml">ml</option>
                  <option value="oz">oz</option>
                  <option value="dash">dash</option>
                  <option value="tsp">tsp</option>
                </select>
              </div>
              <button
                onClick={() => removeIngredient(idx)}
                style={{ padding: '8px 12px', minHeight: '38px', background: '#ef4444', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '16px', flexShrink: 0 }}
                aria-label="Remove ingredient"
              >
                ✕
              </button>
            </div>
          </div>
        ))}
        <button
          onClick={addIngredient}
          style={{
            width: '100%',
            padding: '12px 16px',
            minHeight: '44px',
            background: '#10b981',
            color: 'white',
            border: 'none',
            borderRadius: '6px',
            cursor: 'pointer',
            fontSize: '16px',
            fontWeight: '600',
            touchAction: 'manipulation'
          }}
        >
          + Add Ingredient
        </button>
      </div>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Instructions</label>
        <textarea
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="Step-by-step instructions..."
          rows={4}
          style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
        />
      </div>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Glassware</label>
        <input
          type="text"
          value={glass}
          onChange={(e) => setGlass(e.target.value)}
          placeholder="e.g., Martini"
          style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
        />
      </div>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Garnish</label>
        <input
          type="text"
          value={garnish}
          onChange={(e) => setGarnish(e.target.value)}
          placeholder="e.g., Lime wheel"
          style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
        />
      </div>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Tags (comma-separated)</label>
        <input
          type="text"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder="e.g., vodka, martini, craft"
          style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
        />
      </div>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Primary Spirit (for menu categorization)</label>
        <select
          value={primarySpirit}
          onChange={(e) => setPrimarySpirit(e.target.value)}
          style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px' }}
        >
          <option value="vodka">Vodka</option>
          <option value="gin">Gin</option>
          <option value="rum">Rum</option>
          <option value="tequila">Tequila</option>
          <option value="whiskey">Whiskey</option>
          <option value="brandy">Brandy</option>
          <option value="liqueur">Liqueur / Cordial</option>
          <option value="wine">Wine</option>
          <option value="beer">Beer</option>
          <option value="mixer">Mixer</option>
          <option value="other">Other</option>
        </select>
      </div>

      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '14px', fontWeight: '600', marginBottom: '4px' }}>Menu Description (what guests see on bar menu)</label>
        <textarea
          value={menuDescription}
          onChange={(e) => setMenuDescription(e.target.value)}
          placeholder="e.g., A bright, refreshing Limoncello and tonic with a citrus twist"
          style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '14px', minHeight: '60px', fontFamily: 'inherit' }}
        />
        <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>Tip: Write a short, guest-friendly description (not the instructions)</div>
      </div>

      <div style={{ display: 'flex', gap: '8px' }}>
        <button
          onClick={handleSave}
          style={{ flex: 1, padding: '12px', minHeight: '44px', background: '#3b82f6', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '14px', fontWeight: '600' }}
        >
          {recipe ? 'Update Recipe' : 'Save Recipe'}
        </button>
        <button
          onClick={onCancel}
          style={{ flex: 1, padding: '12px', minHeight: '44px', background: '#6b7280', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '14px' }}
        >
          Cancel
        </button>
      </div>
    </div>
  )
});

// Add Inventory Item Modal Component
function AddInventoryModal({ isOpen, onClose, item, onUpdateItem, onSaveAndAddAnother, onSaveAndClose, bottleUnit, remainingUnit, onBottleUnitChange, onRemainingUnitChange, isMobile, isGenerating, lookupStatus, lookupSource, shoppingMatches = [], selectedShoppingMatchIndices = null, onToggleShoppingMatch = null }) {
  if (!isOpen) return null

  const fieldInputStyle = {
    padding: isMobile ? '12px 10px' : '10px 8px',
    minHeight: '48px',
    border: '1px solid var(--border-strong)',
    borderRadius: '6px',
    fontSize: isMobile ? '16px' : '14px',
    width: '100%',
    boxSizing: 'border-box',
    background: 'var(--input-bg)',
    color: 'var(--text)'
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(0, 0, 0, 0.5)',
        display: 'flex',
        alignItems: 'flex-end',
        zIndex: 9999,
        animation: 'fadeIn 0.2s ease'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--surface)',
          borderRadius: isMobile ? '20px 20px 0 0' : '12px',
          padding: isMobile ? '20px' : '24px',
          paddingBottom: isMobile ? 'calc(20px + env(safe-area-inset-bottom))' : '24px',
          maxWidth: isMobile ? '100%' : '500px',
          width: '100%',
          maxHeight: isMobile ? '85vh' : '90vh',
          overflowY: 'auto',
          boxShadow: '0 -10px 25px -5px rgba(0, 0, 0, 0.1), 0 -10px 10px -5px rgba(0, 0, 0, 0.04)',
          animation: 'slideUp 0.3s ease',
          margin: isMobile ? '0' : '16px auto',
          position: 'relative'
        }}
      >
        <button
          onClick={onClose}
          style={{
            position: 'absolute',
            top: '12px',
            right: '12px',
            width: '44px',
            height: '44px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--overlay-btn-bg)',
            border: 'none',
            borderRadius: '50%',
            fontSize: '20px',
            cursor: 'pointer',
            color: 'var(--text-muted)',
            transition: 'all 0.2s',
            zIndex: 1
          }}
          onMouseEnter={(e) => e.currentTarget.style.background = 'var(--overlay-btn-bg-hover)'}
          onMouseLeave={(e) => e.currentTarget.style.background = 'var(--overlay-btn-bg)'}
          aria-label="Close"
        >
          ✕
        </button>
        <h2 style={{ margin: '0 0 20px 0', fontSize: isMobile ? '20px' : '18px', paddingRight: '40px' }}>
          {item.barcode ? 'Confirm bottle' : 'Add Inventory Item'}
        </h2>

        {(lookupStatus || lookupSource) && (
          <div style={{
            marginBottom: '16px',
            padding: '10px 12px',
            borderRadius: '8px',
            background: lookupStatus ? 'var(--info-bg)' : 'var(--success-bg)',
            color: lookupStatus ? 'var(--info-text)' : 'var(--success-text)',
            fontSize: '14px'
          }}>
            {lookupStatus || `Prefill from ${lookupSource}. Edit anything that looks off, then save.`}
          </div>
        )}

        {shoppingMatches.length > 0 && selectedShoppingMatchIndices && onToggleShoppingMatch && (
          <div
            data-testid="shopping-matches"
            style={{
              marginBottom: '16px',
              padding: '12px',
              borderRadius: '8px',
              background: 'var(--surface-muted)',
              border: '1px solid var(--border)'
            }}
          >
            <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>
              {shoppingMatches.length === 1
                ? 'Clear from shopping list?'
                : `${shoppingMatches.length} shopping-list items match — pick any to clear:`}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {shoppingMatches.map(({ index, item: shopItem }) => {
                const label = [shopItem.brand, shopItem.name].filter(Boolean).join(' ') || shopItem.name
                return (
                  <label
                    key={index}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '14px',
                      cursor: 'pointer',
                      minHeight: '32px'
                    }}
                  >
                    <input
                      type="checkbox"
                      data-testid={`shopping-match-${index}`}
                      checked={selectedShoppingMatchIndices.has(index)}
                      onChange={(e) => onToggleShoppingMatch(index, e.target.checked)}
                      style={{ width: '18px', height: '18px', flexShrink: 0 }}
                    />
                    <span>{label}</span>
                  </label>
                )
              })}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Type */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Type *</label>
            <select
              value={item.type}
              onChange={(e) => onUpdateItem('type', e.target.value)}
              style={fieldInputStyle}
            >
              {SPIRIT_TYPES.map(type => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          </div>

          {/* Brand */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Brand</label>
            <input
              type="text"
              value={item.brand}
              onChange={(e) => onUpdateItem('brand', e.target.value)}
              placeholder="e.g. Absolut"
              style={fieldInputStyle}
            />
          </div>

          {/* Name */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Name *</label>
            <input
              type="text"
              value={item.name}
              onChange={(e) => onUpdateItem('name', e.target.value)}
              placeholder="e.g. Grey Goose Vodka"
              style={fieldInputStyle}
              autoFocus
            />
          </div>

          {/* Proof */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Proof</label>
            <input
              type="number"
              min="0"
              value={item.proof}
              onChange={(e) => onUpdateItem('proof', e.target.value)}
              placeholder="e.g. 80"
              style={fieldInputStyle}
            />
          </div>

          {/* Bottle Size */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Bottle Size</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="number"
                min="0"
                value={convertFromMl(item.bottleSizeMl, bottleUnit)}
                onChange={(e) => {
                  const mlValue = convertToMl(e.target.value, bottleUnit)
                  onUpdateItem('bottleSizeMl', mlValue)
                }}
                placeholder="e.g. 750"
                style={{ ...fieldInputStyle, flex: 1, minWidth: 'clamp(80px, 60%, 150px)' }}
              />
              <select
                value={bottleUnit}
                onChange={(e) => onBottleUnitChange(e.target.value)}
                style={{ ...fieldInputStyle, flex: '0 0 clamp(60px, 20%, 90px)' }}
              >
                <option value="ml">ml</option>
                <option value="oz">oz</option>
                <option value="L">L</option>
              </select>
            </div>
          </div>

          {/* Amount Remaining */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Amount Remaining</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="number"
                min="0"
                step="any"
                value={convertFromMl(item.amountRemaining, remainingUnit)}
                onChange={(e) => {
                  const mlValue = convertToMl(e.target.value, remainingUnit)
                  onUpdateItem('amountRemaining', mlValue)
                }}
                placeholder="e.g. 750"
                style={{ ...fieldInputStyle, flex: 1, minWidth: 'clamp(80px, 60%, 150px)' }}
              />
              <select
                value={remainingUnit}
                onChange={(e) => onRemainingUnitChange(e.target.value)}
                style={{ ...fieldInputStyle, flex: '0 0 clamp(60px, 20%, 90px)' }}
              >
                <option value="ml">ml</option>
                <option value="oz">oz</option>
                <option value="L">L</option>
              </select>
            </div>
          </div>

          {/* Barcode */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Barcode</label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={item.barcode || ''}
              onChange={(e) => onUpdateItem('barcode', e.target.value.replace(/\D/g, ''))}
              placeholder="UPC or EAN"
              style={fieldInputStyle}
            />
          </div>

          {/* Quantity */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>Quantity (bottles)</label>
            <input
              type="number"
              min="1"
              value={item.bottleCount || '1'}
              onChange={(e) => onUpdateItem('bottleCount', e.target.value)}
              style={fieldInputStyle}
            />
          </div>

          {/* Flavor Notes */}
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: '600' }}>
              Flavor Notes
              {isGenerating && <span style={{ marginLeft: '8px', fontSize: '12px', color: 'var(--accent)' }}>(AI generating...)</span>}
            </label>
            <textarea
              value={item.flavorNotes}
              onChange={(e) => onUpdateItem('flavorNotes', e.target.value)}
              placeholder={isGenerating ? "AI is crafting flavor notes..." : "Tasting notes, cocktail uses, etc."}
              rows={3}
              style={{ ...fieldInputStyle, resize: 'vertical' }}
              disabled={isGenerating}
            />
          </div>
        </div>

        {/* Buttons */}
        <div style={{ display: 'flex', gap: '8px', marginTop: '24px', flexWrap: 'wrap' }}>
          <button
            onClick={onSaveAndAddAnother}
            disabled={!item.name.trim()}
            style={{
              flex: 1,
              minWidth: '140px',
              minHeight: '44px',
              padding: isMobile ? '12px' : '10px',
              background: item.name.trim() ? '#667eea' : 'var(--disabled)',
              color: 'white',
              border: 'none',
              borderRadius: '8px',
              cursor: item.name.trim() ? 'pointer' : 'not-allowed',
              fontSize: isMobile ? '16px' : '14px',
              fontWeight: '600'
            }}
          >
            Save & Add Another
          </button>
          <button
            onClick={onSaveAndClose}
            disabled={!item.name.trim()}
            style={{
              flex: 1,
              minWidth: '100px',
              minHeight: '44px',
              padding: isMobile ? '12px' : '10px',
              background: item.name.trim() ? '#10b981' : 'var(--disabled)',
              color: 'white',
              border: 'none',
              borderRadius: '8px',
              cursor: item.name.trim() ? 'pointer' : 'not-allowed',
              fontSize: isMobile ? '16px' : '14px',
              fontWeight: '600'
            }}
          >
            Done
          </button>
          <button
            onClick={onClose}
            style={{
              flex: '0 0 auto',
              minHeight: '44px',
              padding: isMobile ? '12px 16px' : '10px 14px',
              background: '#6b7280',
              color: 'white',
              border: 'none',
              borderRadius: '8px',
              cursor: 'pointer',
              fontSize: isMobile ? '16px' : '14px'
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

// Recipe Card Component with Flexible Ingredient Matching
// #22: Memoized to prevent unnecessary re-renders
const RecipeCard = memo(function RecipeCard({ recipe, inventory, onEdit, onDelete, onMake, onAddToShoppingList }) {
  const [expanded, setExpanded] = useState(false)
  const [showBottleSelection, setShowBottleSelection] = useState(false)
  const [selectedBottles, setSelectedBottles] = useState(recipe?.selectedBottles || {})

  // Reset selectedBottles when inventory changes to force fresh availability check
  useEffect(() => {
    setSelectedBottles({})
  }, [inventory])

  // Helper function to check if an item matches an ingredient
  const itemMatchesIngredient = (item, ingNameLower) => {
    const itemNameLower = item.name.toLowerCase().trim()
    const itemTypeLower = (item.type || '').toLowerCase().trim()
    const itemBrandLower = (item.brand || '').toLowerCase().trim()

    // Exact match (case-insensitive)
    if (itemNameLower === ingNameLower) {
      return true
    }

    // Base spirit types that we should match by TYPE field
    const baseSpirits = ['vodka', 'rum', 'gin', 'whiskey', 'whisky', 'tequila', 'bourbon', 'brandy', 'cognac', 'scotch', 'rye', 'mezcal']

    // Wine categories for generic wine matching
    const redWines = ['cabernet', 'merlot', 'pinot noir', 'syrah', 'shiraz', 'malbec', 'zinfandel', 'sangiovese', 'tempranillo', 'grenache', 'barbera', 'nebbiolo', 'petite sirah', 'carmenere']
    const whiteWines = ['chardonnay', 'sauvignon blanc', 'pinot grigio', 'pinot gris', 'riesling', 'moscato', 'gewurztraminer', 'viognier', 'chenin blanc', 'semillon', 'albarino', 'vermentino']
    const roseWines = ['rosé', 'rose', 'blush']

    // Check for generic wine descriptors
    const isRedWineRequest = ingNameLower.includes('red wine') ||
                              ingNameLower === 'red' && itemTypeLower === 'wine'
    const isWhiteWineRequest = ingNameLower.includes('white wine')
    const isRoseWineRequest = ingNameLower.includes('rosé') ||
                               ingNameLower.includes('rose wine') ||
                               ingNameLower.includes('blush wine')

    if (isRedWineRequest) {
      return redWines.some(redWine =>
        itemNameLower.includes(redWine) ||
        itemBrandLower.includes(redWine)
      ) && (itemTypeLower === 'wine' || itemTypeLower === '')
    }
    if (isWhiteWineRequest) {
      return whiteWines.some(whiteWine =>
        itemNameLower.includes(whiteWine) ||
        itemBrandLower.includes(whiteWine)
      ) && (itemTypeLower === 'wine' || itemTypeLower === '')
    }
    if (isRoseWineRequest) {
      return roseWines.some(rose =>
        itemNameLower.includes(rose) ||
        itemBrandLower.includes(rose)
      ) && (itemTypeLower === 'wine' || itemTypeLower === '')
    }

    // Specific ingredients that need exact/partial name matching
    const specificIngredients = ['prosecco', 'champagne', 'wine', 'chardonnay', 'pinot', 'merlot', 'cabernet', 'sake', 'vermouth', 'sherry', 'port', 'madeira']

    // Check if recipe wants a plain base spirit
    if (baseSpirits.includes(ingNameLower)) {
      if (itemTypeLower === ingNameLower) {
        const flavorWords = ['apple', 'green', 'cherry', 'vanilla', 'citrus', 'spiced', 'coconut', 'pineapple', 'mango', 'peach', 'raspberry', 'strawberry', 'blueberry', 'blackberry']
        const nameHasFlavor = flavorWords.some(flavor => itemNameLower.includes(flavor))
        if (!nameHasFlavor) {
          return true
        }
      }
      return false
    }

    // Check for flavored spirits
    const ingWords = ingNameLower.split(/\s+/)
    const hasBaseSpirit = ingWords.some(word => baseSpirits.includes(word))

    if (hasBaseSpirit) {
      const spiritType = ingWords.find(word => baseSpirits.includes(word))
      if (itemTypeLower !== spiritType) return false
      const combinedText = `${itemNameLower} ${itemBrandLower} ${(item.flavorNotes || '').toLowerCase()}`
      const flavorWords = ingWords.filter(word => !baseSpirits.includes(word))
      return flavorWords.every(word => combinedText.includes(word))
    }

    // Check for specific ingredients
    if (specificIngredients.some(specific => ingNameLower.includes(specific))) {
      return itemNameLower.includes(ingNameLower) ||
             ingNameLower.includes(itemNameLower) ||
             (itemBrandLower && ingNameLower.includes(itemBrandLower))
    }

    // Generic word matching
    const recipeWords = ingNameLower.split(/\s+/).filter(w => w.length > 2)
    const flavorNoteLower = (item.flavorNotes || '').toLowerCase()
    return recipeWords.every(word =>
      itemNameLower.includes(word) ||
      itemBrandLower.includes(word) ||
      flavorNoteLower.includes(word)
    )
  }

  // Score matches by how closely they match the ingredient name
  // Higher score = better match
  const scoreMatch = (item, ingNameLower) => {
    const itemNameLower = item.name.toLowerCase().trim()
    const itemBrandLower = (item.brand || '').toLowerCase().trim()

    // Exact match (case-insensitive) gets highest score
    if (itemNameLower === ingNameLower) {
      return 1000
    }

    // Ingredient is a substring of item name or vice versa
    if (itemNameLower.includes(ingNameLower) || ingNameLower.includes(itemNameLower)) {
      return 800
    }

    // Check word-by-word match score
    const ingWords = ingNameLower.split(/\s+/).filter(w => w.length > 2)
    const itemWords = itemNameLower.split(/\s+/).filter(w => w.length > 2)
    const matchingWords = ingWords.filter(word =>
      itemWords.some(iword => iword === word || iword.includes(word) || word.includes(iword))
    )

    // Score based on percentage of words matched
    const wordMatchScore = ingWords.length > 0
      ? (matchingWords.length / ingWords.length) * 500
      : 0

    // Bonus if "plain", "basic", or "simple" versions match (these are often defaults)
    let plainBonus = 0
    if (ingNameLower === 'sugar' || ingNameLower === 'salt' || ingNameLower === 'soda') {
      if (itemNameLower === 'plain ' + ingNameLower || itemNameLower === 'basic ' + ingNameLower || itemNameLower === 'simple ' + ingNameLower) {
        plainBonus = 200
      } else if (itemNameLower === ingNameLower) {
        plainBonus = 200
      } else if (!itemNameLower.includes('flavored') && !itemNameLower.includes('spiced') && !itemNameLower.includes('colored')) {
        plainBonus = 100
      }
    }

    return wordMatchScore + plainBonus
  }

  // Check if we have all ingredients with flexible matching
  const checkIngredients = () => {
    return recipe.ingredients.map(ing => {
      const ingNameLower = ing.name.toLowerCase().trim()

      // Find ALL matching items (not just first one)
      const allMatches = inventory.filter(item => itemMatchesIngredient(item, ingNameLower))

      // Calculate needed amount
      const neededMl = ing.unit === 'oz' ? parseFloat(ing.amount) * 30 : parseFloat(ing.amount)
      const pantryTypes = ['other', 'garnish', 'tool', 'bitters', 'syrup']

      // For pantry items, just check existence
      const isPantryItem = allMatches.length > 0 && pantryTypes.includes((allMatches[0].type || '').toLowerCase())
      if (isPantryItem) {
        let invItem = null
        if (selectedBottles[ing.name]) {
          invItem = inventory.find(item => item.name === selectedBottles[ing.name])
        } else if (allMatches.length > 0) {
          invItem = allMatches[0]
        }

        return {
          ...ing,
          available: !!invItem,
          remaining: invItem ? 999999 : 0,
          matchedItem: invItem?.name || '',
          matchedBrand: invItem?.brand || '',
          allMatches,
          hasMultipleOptions: allMatches.length > 1
        }
      }

      // For spirits/liquids: Find a bottle with enough ml for at least 1 drink
      let invItem = null
      let remaining = 0

      if (selectedBottles[ing.name]) {
        // User explicitly selected a bottle - use it even if low
        invItem = inventory.find(item => item.name === selectedBottles[ing.name])
        remaining = parseFloat(invItem?.amountRemaining) || 0
      } else if (allMatches.length > 0) {
        // Filter matches to those with at least neededMl remaining
        const availableMatches = allMatches.filter(match => {
          const remaining = parseFloat(match.amountRemaining) || 0
          return remaining >= neededMl || isNaN(remaining) // Accept non-numeric "In Stock" as available
        })

        if (availableMatches.length > 0) {
          // Pick best match from available bottles
          const matchesWithScores = availableMatches.map(match => ({
            item: match,
            score: scoreMatch(match, ingNameLower)
          }))
          matchesWithScores.sort((a, b) => b.score - a.score)
          invItem = matchesWithScores[0].item
          remaining = parseFloat(invItem.amountRemaining) || 0
        } else {
          // No bottle has enough for 1 drink - mark as unavailable
          // (but still show in allMatches for user selection if they want to try)
          invItem = null
          remaining = 0
        }
      }

      if (!invItem && !isNaN(remaining)) {
        return {
          ...ing,
          available: false,
          remaining: 0,
          matchedItem: '',
          matchedBrand: '',
          allMatches,
          hasMultipleOptions: allMatches.length > 1
        }
      }

      // Handle non-numeric amounts (e.g., "In Stock")
      if (invItem && isNaN(remaining)) {
        return {
          ...ing,
          available: true,
          remaining: 999999,
          matchedItem: invItem.name,
          matchedBrand: invItem.brand || '',
          allMatches,
          hasMultipleOptions: allMatches.length > 1
        }
      }

      return {
        ...ing,
        available: remaining >= neededMl,
        remaining,
        matchedItem: invItem?.name || '',
        matchedBrand: invItem?.brand || '',
        allMatches,
        hasMultipleOptions: allMatches.length > 1
      }
    })
  }

  const ingredientStatus = checkIngredients()
  const canMake = ingredientStatus.every(ing => ing.available)
  const missingIngredients = ingredientStatus.filter(ing => !ing.available)

  const handleMakeRecipe = () => {
    // Check if any ingredients have multiple options
    const ingredientsWithOptions = ingredientStatus.filter(ing => ing.hasMultipleOptions)

    if (ingredientsWithOptions.length > 0) {
      // Show bottle selection dialog
      setShowBottleSelection(true)
    } else {
      // No choices needed, make the drink directly
      executeRecipe()
    }
  }

  const executeRecipe = () => {
    const updates = ingredientStatus
      .filter(ing => ing.matchedItem)
      .map(ing => {
        const mlAmount = ing.unit === 'oz' ? parseFloat(ing.amount) * 30 : parseFloat(ing.amount)
        return {
          name: ing.matchedItem,
          subtract: mlAmount,
          ingredient: ing.name,
          brand: ing.matchedBrand,
          amount: ing.amount,
          unit: ing.unit
        }
      })

    // Build detailed confirmation message
    const bottleList = updates
      .map(u => {
        const brandPrefix = u.brand ? `${u.brand} ` : ''
        const amountText = `${u.amount} ${u.unit}`
        if (u.ingredient.toLowerCase() === u.name.toLowerCase()) {
          // Exact match - just show the amount
          return `  • ${brandPrefix}${u.name}: ${amountText}`
        } else {
          // Generic ingredient matched to specific bottle
          return `  • ${u.ingredient}: ${amountText} (using ${brandPrefix}${u.name})`
        }
      })
      .join('\n')

    // Persist selected bottles to recipe
    if (Object.keys(selectedBottles).length > 0) {
      const updatedRecipe = {
        ...recipe,
        selectedBottles: selectedBottles
      }
      onEdit(updatedRecipe)
    }

    onMake(updates)
    alert(`Made ${recipe.name}!\n\nUsed from inventory:\n${bottleList}\n\nInventory updated.`)
    setShowBottleSelection(false)

    // Reset selectedBottles after successful inventory update to force fresh availability check
    setSelectedBottles({})
  }

  const addMissingToShoppingList = () => {
    missingIngredients.forEach(ing => {
      onAddToShoppingList({
        name: ing.name,
        brand: ing.matchedBrand || '',
        type: 'Recipe Ingredient',
        amount: `${ing.amount} ${ing.unit}`
      })
    })
    alert(`Added ${missingIngredients.length} missing ingredient(s) to shopping list!`)
  }

  return (
    <div style={{ background: 'var(--surface-muted)', borderRadius: '8px', padding: '16px', border: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
        <div>
          <h3 style={{ margin: '0 0 4px 0', fontSize: '18px', fontWeight: '600' }}>{recipe.name}</h3>
          {recipe.tags && (
            <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-muted)' }}>{recipe.tags}</p>
          )}
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={() => onEdit(recipe)} style={{ padding: '8px 12px', minHeight: '44px', minWidth: '44px', fontSize: '13px', background: '#3b82f6', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Edit</button>
          <button onClick={() => { if (confirm(`Delete ${recipe.name}?`)) onDelete(recipe.id) }} style={{ padding: '8px 12px', minHeight: '44px', minWidth: '44px', fontSize: '13px', background: '#ef4444', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Delete</button>
        </div>
      </div>

      <div style={{ marginBottom: '12px' }}>
        <strong style={{ fontSize: '14px' }}>Ingredients:</strong>
        <ul style={{ margin: '8px 0', paddingLeft: '20px', fontSize: '14px', lineHeight: '1.6' }}>
          {ingredientStatus.map((ing, idx) => (
            <li key={idx} style={{ color: ing.available ? '#059669' : '#dc2626' }}>
              <span style={{ fontWeight: '600' }}>{ing.name}</span>: {ing.amount} {ing.unit}
              {ing.available ? (
                <>
                  {' ✓'}
                  {ing.matchedItem && ing.matchedItem.toLowerCase() !== ing.name.toLowerCase() && (
                    <span style={{ fontSize: '12px', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                      {' '}(using {ing.matchedBrand ? `${ing.matchedBrand} ` : ''}{ing.matchedItem})
                    </span>
                  )}
                </>
              ) : (
                ' ✗ Missing'
              )}
            </li>
          ))}
        </ul>
      </div>

      {expanded && (
        <>
          {recipe.instructions && (
            <div style={{ marginBottom: '12px' }}>
              <strong style={{ fontSize: '14px' }}>Instructions:</strong>
              <p style={{ margin: '8px 0', fontSize: '14px', whiteSpace: 'pre-line' }}>{recipe.instructions}</p>
            </div>
          )}
          {recipe.glass && (
            <p style={{ margin: '4px 0', fontSize: '14px' }}><strong>Glass:</strong> {recipe.glass}</p>
          )}
          {recipe.garnish && (
            <p style={{ margin: '4px 0', fontSize: '14px' }}><strong>Garnish:</strong> {recipe.garnish}</p>
          )}
        </>
      )}

      <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
        <button
          onClick={() => setExpanded(!expanded)}
          style={{ flex: 1, minWidth: '120px', padding: '12px', minHeight: '44px', background: '#6b7280', color: 'white', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '14px' }}
        >
          {expanded ? 'Hide Details' : 'Show Details'}
        </button>
        <button
          onClick={handleMakeRecipe}
          disabled={!canMake}
          style={{
            flex: 1,
            minWidth: '120px',
            padding: '8px',
            background: canMake ? '#10b981' : 'var(--disabled)',
            color: 'white',
            border: 'none',
            borderRadius: '6px',
            cursor: canMake ? 'pointer' : 'not-allowed',
            fontSize: '14px',
            fontWeight: '600'
          }}
        >
          Make This Drink
        </button>
        {missingIngredients.length > 0 && (
          <button
            onClick={addMissingToShoppingList}
            style={{
              flex: 1,
              minWidth: '120px',
              padding: '8px',
              background: '#f59e0b',
              color: 'white',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '14px',
              fontWeight: '600'
            }}
          >
            🛒 Add Missing ({missingIngredients.length})
          </button>
        )}
      </div>

      {/* Bottle Selection Modal */}
      {showBottleSelection && (
        <div
          onClick={() => setShowBottleSelection(false)}
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            padding: '20px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: 'var(--surface)',
              borderRadius: '12px',
              padding: isMobile ? '20px' : '24px',
              maxWidth: '500px',
              width: '100%',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
              position: 'relative'
            }}
          >
            <button
              onClick={() => setShowBottleSelection(false)}
              style={{
                position: 'absolute',
                top: '12px',
                right: '12px',
                width: '44px',
                height: '44px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--overlay-btn-bg)',
                border: 'none',
                borderRadius: '50%',
                fontSize: '20px',
                cursor: 'pointer',
                color: 'var(--text-muted)',
                transition: 'all 0.2s'
              }}
              onMouseEnter={(e) => e.currentTarget.style.background = 'var(--overlay-btn-bg-hover)'}
              onMouseLeave={(e) => e.currentTarget.style.background = 'var(--overlay-btn-bg)'}
              aria-label="Close"
            >
              ✕
            </button>
            <h3 style={{ margin: '0 0 16px 0', fontSize: '20px', fontWeight: '600', paddingRight: '40px' }}>
              Select Bottles
            </h3>
            <p style={{ margin: '0 0 20px 0', fontSize: '14px', color: 'var(--text-muted)' }}>
              Multiple options found. Choose which bottle to use for each ingredient:
            </p>

            {ingredientStatus
              .filter(ing => ing.hasMultipleOptions)
              .map((ing, idx) => (
                <div key={idx} style={{ marginBottom: '24px', padding: '16px', background: 'var(--surface-muted)', borderRadius: '8px', border: '1px solid var(--border)' }}>
                  <div style={{ marginBottom: '12px' }}>
                    <strong style={{ fontSize: '16px', color: 'var(--text)' }}>{ing.name}</strong>
                    <span style={{ fontSize: '14px', color: 'var(--text-muted)', marginLeft: '8px' }}>
                      ({ing.amount} {ing.unit})
                    </span>
                  </div>

                  {ing.allMatches.map((match, matchIdx) => {
                    const matchName = match.name
                    const isSelected = selectedBottles[ing.name] === matchName ||
                                       (!selectedBottles[ing.name] && matchIdx === 0)

                    return (
                      <label
                        key={matchIdx}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          padding: '16px',
                          marginBottom: '8px',
                          background: isSelected ? 'var(--selected-bg)' : 'var(--surface)',
                          border: isSelected ? '2px solid #3b82f6' : '1px solid var(--border-strong)',
                          borderRadius: '6px',
                          cursor: 'pointer',
                          transition: 'all 0.2s',
                          minHeight: '52px'
                        }}
                        onMouseEnter={(e) => {
                          if (!isSelected) e.currentTarget.style.background = 'var(--surface-hover)'
                        }}
                        onMouseLeave={(e) => {
                          if (!isSelected) e.currentTarget.style.background = 'var(--surface)'
                        }}
                      >
                        <input
                          type="radio"
                          name={`bottle-${ing.name}`}
                          checked={isSelected}
                          onChange={() => {
                            setSelectedBottles(prev => ({
                              ...prev,
                              [ing.name]: matchName
                            }))
                          }}
                          style={{ marginRight: '14px', marginTop: '2px', width: '20px', height: '20px', cursor: 'pointer', flexShrink: 0 }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '14px', fontWeight: '600', color: 'var(--text)', wordBreak: 'break-word' }}>
                            {match.brand && `${match.brand} `}{match.name}
                          </div>
                          {match.amountRemaining && !isNaN(parseFloat(match.amountRemaining)) && (
                            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
                              {Math.round(parseFloat(match.amountRemaining))} ml remaining
                            </div>
                          )}
                        </div>
                      </label>
                    )
                  })}
                </div>
              ))}

            <div style={{ display: 'flex', gap: '8px', marginTop: '24px' }}>
              <button
                onClick={executeRecipe}
                style={{
                  flex: 1,
                  padding: '12px',
                  minHeight: '44px',
                  background: '#10b981',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  fontSize: '16px',
                  fontWeight: '600'
                }}
              >
                Make Drink
              </button>
              <button
                onClick={() => {
                  setShowBottleSelection(false)
                  setSelectedBottles({})
                }}
                style={{
                  flex: 1,
                  padding: '12px',
                  minHeight: '44px',
                  background: '#6b7280',
                  color: 'white',
                  border: 'none',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  fontSize: '16px'
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
});

function App() {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [inventory, setInventory] = useState([])
  const [showInventory, setShowInventory] = useState(false)
  const [editingInventory, setEditingInventory] = useState(false)
  const [showTomInfo, setShowTomInfo] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [collapsedTypes, setCollapsedTypes] = useState({})
  const [savingInventory, setSavingInventory] = useState(false)
  const [generatingNotes, setGeneratingNotes] = useState(false)
  const [noteStatus, setNoteStatus] = useState('')

  // New state for advanced features
  const [currentView, setCurrentView] = useState('chat') // 'chat', 'inventory', 'recipes'
  const [customRecipes, setCustomRecipes] = useState([])
  const [editingRecipe, setEditingRecipe] = useState(null)
  const [creatingRecipe, setCreatingRecipe] = useState(false)
  const [sortBy, setSortBy] = useState('type')
  const [filterType, setFilterType] = useState('all')
  const [filterStockLevel, setFilterStockLevel] = useState('all')
  const [bulkSelectMode, setBulkSelectMode] = useState(false)
  const [selectedItems, setSelectedItems] = useState(new Set())
  const [itemUnits, setItemUnits] = useState({})

  // Data loading state to prevent race conditions on save
  const [dataLoaded, setDataLoaded] = useState({
    shopping: false,
    recipes: false
  })

  // Add Item Modal state
  const [addItemModalOpen, setAddItemModalOpen] = useState(false)
  const [modalItem, setModalItem] = useState(createEmptyInventoryItem())
  const [modalBottleUnit, setModalBottleUnit] = useState('ml')
  const [modalRemainingUnit, setModalRemainingUnit] = useState('ml')

  // New UI/UX enhancement state
  const [shoppingList, setShoppingList] = useState([])
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768)

  // #7: Dark mode state
  const [darkMode, setDarkMode] = useState(() => {
    const dark = resolveDarkMode(
      readStoredDarkMode(),
      window.matchMedia?.('(prefers-color-scheme: dark)').matches
    )
    applyTheme(dark)
    return dark
  })

  // #5: Pull-to-refresh state
  const [refreshing, setRefreshing] = useState(false)
  const [pullDistance, setPullDistance] = useState(0)

  // #9: FAB (Floating Action Button) state
  const [fabMenuOpen, setFabMenuOpen] = useState(false)

  // Maintenance menu state for inventory utilities
  const [maintenanceMenuOpen, setMaintenanceMenuOpen] = useState(false)

  const [scanOpen, setScanOpen] = useState(false)
  const [scanStreamPromise, setScanStreamPromise] = useState(null)
  const scanHeldStreamRef = useRef(null)
  const [scanMatch, setScanMatch] = useState(null)
  const [lookupStatus, setLookupStatus] = useState('')
  const [lookupSource, setLookupSource] = useState('')
  const [persistModalOnSave, setPersistModalOnSave] = useState(false)
  const lookupRequestId = useRef(0)

  // When the Add-Inventory modal is open, surface the shopping-list entries
  // that match what the user is about to save so they (or we) can clear them.
  const [shoppingMatches, setShoppingMatches] = useState([])
  const [selectedShoppingMatchIndices, setSelectedShoppingMatchIndices] = useState(() => new Set())

  const messagesEndRef = useRef(null)
  const chatContainerRef = useRef(null) // For pull-to-refresh

  // #3: Haptic feedback utility
  const hapticFeedback = (type = 'light') => {
    if (!navigator.vibrate) return
    const patterns = {
      light: 10,
      medium: 20,
      heavy: 30,
      success: [10, 50, 10],
      error: [20, 100, 20]
    }
    navigator.vibrate(patterns[type] || patterns.light)
  }

  const fieldLabelStyle = {
    display: 'block',
    fontSize: '13px',
    color: 'var(--text-secondary)',
    fontWeight: 600,
    marginBottom: '4px'
  }
  const fieldInputStyle = {
    width: '100%',
    padding: '8px',
    borderRadius: '6px',
    border: '1px solid var(--border-strong)',
    background: 'var(--input-bg)',
    color: 'var(--text)',
    fontSize: '14px'
  }

  const WORKER_URL = '/api' // Same-origin Pages route to the worker (workers.dev is disabled)

  // Load all data on mount
  useEffect(() => {
    loadInventory()
    loadRecipes()
    loadShopping()
    loadChatHistory()
  }, [])

  const loadRecipes = async () => {
    try {
      const response = await fetch(`${WORKER_URL}/recipes`)
      const data = await response.json()
      let recipesData = data.recipes || []

      // If empty, load initial recipes
      if (recipesData.length === 0) {
        try {
          const initialResponse = await fetch('/initial-recipes.json')
          const initialData = await initialResponse.json()
          recipesData = initialData || []
          // Save initial recipes to backend
          await fetch(`${WORKER_URL}/recipes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipes: recipesData })
          })
        } catch (err) {
          console.error('Failed to load initial recipes:', err)
        }
      }

      setCustomRecipes(recipesData)
      setDataLoaded(prev => ({ ...prev, recipes: true }))
    } catch (error) {
      console.error('Failed to load recipes:', error)
      setDataLoaded(prev => ({ ...prev, recipes: true }))
    }
  }

  const loadShopping = async () => {
    try {
      console.log('[Shopping] Loading shopping list from backend...')
      const response = await fetch(`${WORKER_URL}/shopping`)
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`)
      }
      const data = await response.json()
      const loadedList = data.shopping || []
      console.log(`[Shopping] Loaded ${loadedList.length} items:`, loadedList)
      setShoppingList(loadedList)
      setDataLoaded(prev => ({ ...prev, shopping: true }))
    } catch (error) {
      console.error('[Shopping] Failed to load shopping list:', error)
      // Don't overwrite with empty array on error - keep what we have
      setDataLoaded(prev => ({ ...prev, shopping: true }))
    }
  }

  const loadChatHistory = async () => {
    try {
      const response = await fetch(`${WORKER_URL}/chat-history`)
      const data = await response.json()
      setMessages(data.chatHistory || [])
    } catch (error) {
      console.error('Failed to load chat history:', error)
    }
  }

  // Save functions
  const saveRecipes = async (recipes) => {
    try {
      await fetch(`${WORKER_URL}/recipes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipes })
      })
    } catch (error) {
      console.error('Failed to save recipes:', error)
    }
  }

  const saveShopping = async (shopping) => {
    try {
      console.log(`[Shopping] Saving ${shopping.length} items to backend:`, shopping)
      const response = await fetch(`${WORKER_URL}/shopping`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopping })
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`)
      }
      console.log('[Shopping] Save successful')
    } catch (error) {
      console.error('[Shopping] Failed to save shopping list:', error)
    }
  }

  const saveChatHistory = async (chatHistory) => {
    try {
      await fetch(`${WORKER_URL}/chat-history`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatHistory })
      })
    } catch (error) {
      console.error('Failed to save chat history:', error)
    }
  }

  // Save recipes to backend (only after initial load completes)
  useEffect(() => {
    if (dataLoaded.recipes && customRecipes.length > 0) {
      saveRecipes(customRecipes)
    }
  }, [customRecipes, dataLoaded.recipes])

  // Save shopping list to backend (only after initial load completes to prevent race condition)
  useEffect(() => {
    if (dataLoaded.shopping) {
      saveShopping(shoppingList)
    }
  }, [shoppingList, dataLoaded.shopping])

  // One-shot sync at load time: drop shopping entries that are already covered
  // by something in inventory (e.g. stale leftovers from before this fix).
  // We deliberately do NOT re-run this on every inventory change — that would
  // undo a user's explicit choice in the add-confirmation modal below.
  const initialShoppingSyncRan = useRef(false)
  useEffect(() => {
    if (initialShoppingSyncRan.current) return
    if (!dataLoaded.shopping) return
    if (shoppingList.length === 0 || inventory.length === 0) return
    initialShoppingSyncRan.current = true

    const indicesToDrop = new Set()
    inventory.forEach((invItem) => {
      findShoppingMatches(shoppingList, invItem).forEach((idx) => indicesToDrop.add(idx))
    })
    if (indicesToDrop.size > 0) {
      console.log(`[Shopping] Initial sync: removing ${indicesToDrop.size} stale item(s) already in inventory`)
      setShoppingList(removeShoppingIndices(shoppingList, [...indicesToDrop]))
    }
  }, [inventory, shoppingList, dataLoaded.shopping])

  // Keep the shopping-match preview in the Add Inventory modal in sync with
  // what the user is about to add. Runs whenever the modal item or shopping
  // list changes, while the modal is open.
  const userToggledShoppingMatch = useRef(false)
  useEffect(() => {
    if (!addItemModalOpen) {
      if (shoppingMatches.length > 0) setShoppingMatches([])
      if (selectedShoppingMatchIndices.size > 0) setSelectedShoppingMatchIndices(new Set())
      userToggledShoppingMatch.current = false
      return
    }
    const matchedIndices = findShoppingMatches(shoppingList, modalItem)
    const resolved = matchedIndices
      .map((index) => ({ index, item: shoppingList[index] }))
      .filter((entry) => Boolean(entry.item))
    setShoppingMatches(resolved)
    const matchedSet = new Set(matchedIndices)
    setSelectedShoppingMatchIndices((prev) => {
      // Once the user toggles any checkbox, keep their choices (intersected
      // with the latest set of matches) instead of re-preselecting on every
      // keystroke.
      if (userToggledShoppingMatch.current) {
        const next = new Set()
        prev.forEach((idx) => { if (matchedSet.has(idx)) next.add(idx) })
        return next
      }
      return matchedSet
    })
  }, [addItemModalOpen, modalItem.name, modalItem.brand, modalItem.type, shoppingList])

  const toggleShoppingMatch = (index, checked) => {
    userToggledShoppingMatch.current = true
    setSelectedShoppingMatchIndices((prev) => {
      const next = new Set(prev)
      if (checked) next.add(index)
      else next.delete(index)
      return next
    })
  }

  // Remove the user-selected shopping matches, both in local state and in the
  // backend KV store. Returns true if anything was removed.
  const clearSelectedShoppingMatches = async () => {
    if (!selectedShoppingMatchIndices || selectedShoppingMatchIndices.size === 0) return false
    const indices = [...selectedShoppingMatchIndices]
    const updated = removeShoppingIndices(shoppingList, indices)
    if (updated.length === shoppingList.length) return false
    setShoppingList(updated)
    // Persist immediately so a mobile reload doesn't bring them back.
    await saveShopping(updated)
    return true
  }

  // Silent variant for bump-existing-bottle: compute matches against the
  // current shopping list and remove them without a picker.
  const clearShoppingMatchesFor = async (invItem) => {
    if (shoppingList.length === 0) return
    const indices = findShoppingMatches(shoppingList, invItem)
    if (indices.length === 0) return
    const updated = removeShoppingIndices(shoppingList, indices)
    setShoppingList(updated)
    await saveShopping(updated)
  }

  // Save chat messages to backend
  useEffect(() => {
    saveChatHistory(messages)
  }, [messages])

  // Mobile responsive resize handler
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768)
    }

    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // #7: Dark mode persistence + html/body class (CSS variables live on html.dark-mode)
  useEffect(() => {
    persistDarkMode(darkMode)
    applyTheme(darkMode)
  }, [darkMode])

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const loadInventory = async () => {
    try {
      const response = await fetch(`${WORKER_URL}/inventory`)
      const data = await response.json()
      let inventoryData = data.inventory || []

      // If inventory is empty, load initial inventory from CSV
      if (inventoryData.length === 0) {
        try {
          const initialResponse = await fetch('/initial-inventory.json')
          const initialData = await initialResponse.json()
          inventoryData = initialData
          // Save the initial inventory to the backend
          await fetch(`${WORKER_URL}/inventory`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inventory: initialData })
          })
        } catch (err) {
          console.error('Failed to load initial inventory:', err)
        }
      }

      const normalizedInventory = ensureInventoryShape(inventoryData)
      setInventory(normalizedInventory)
    } catch (error) {
      console.error('Failed to load inventory:', error)
    }
  }

  const saveInventory = async (newInventory, options = {}) => {
    if (savingInventory) return

    const { keepEditing = false } = options
    setSavingInventory(true)
    setNoteStatus('')

    let normalizedInventory = ensureInventoryShape(newInventory)
    let finalStatusMessage = ''

    try {
      const itemsMissingNotes = normalizedInventory.filter(item => {
        if (shouldSkipFlavorNotes(item)) return false
        const hasName = item.name && item.name.trim().length > 0
        const hasNotes = item.flavorNotes && item.flavorNotes.trim().length > 0
        return hasName && !hasNotes
      })

      let enrichedInventory = normalizedInventory

      if (itemsMissingNotes.length > 0) {
        setGeneratingNotes(true)
        finalStatusMessage = 'Crafting flavor notes with Gemini...'
        setNoteStatus(finalStatusMessage)

        const enrichResponse = await fetch(`${WORKER_URL}/enrich-inventory`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ inventory: normalizedInventory })
        })

        if (enrichResponse.ok) {
          const enrichData = await enrichResponse.json()
          const candidateInventory = enrichData.inventory || normalizedInventory
          enrichedInventory = ensureInventoryShape(candidateInventory)
          setInventory(enrichedInventory)
          finalStatusMessage = 'Flavor notes added automatically. Feel free to tweak them before saving.'
          setNoteStatus(finalStatusMessage)
        } else {
          finalStatusMessage = 'Could not generate flavor notes automatically. You can add them manually.'
          setNoteStatus(finalStatusMessage)
        }
      }

      // Save the enriched or original inventory
      const response = await fetch(`${WORKER_URL}/inventory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inventory: enrichedInventory })
      })

      if (!response.ok) {
        throw new Error('Failed to save inventory')
      }

      setInventory(enrichedInventory)
      if (!keepEditing) {
        setEditingInventory(false)
      }
      if (!finalStatusMessage) {
        finalStatusMessage = 'Inventory saved.'
        setNoteStatus(finalStatusMessage)
      }
    } catch (error) {
      console.error('Failed to save inventory:', error)
      alert('Failed to save inventory')
    } finally {
      setGeneratingNotes(false)
      setSavingInventory(false)
    }
  }

  const sendMessage = async () => {
    if (!input.trim() || loading) return

    hapticFeedback('light') // #3: Haptic feedback on send
    const userMessage = input.trim()
    setInput('')
    setMessages(prev => [...prev, { role: 'user', content: userMessage }])
    setLoading(true)

    try {
      const response = await fetch(`${WORKER_URL}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: userMessage,
          inventory: inventory,
          chatHistory: messages
        })
      })

      const data = await response.json()

      if (data.error) {
        const detailText = data.details ? ` (${data.details})` : ''
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `Error: ${data.error}${detailText ? ` - ${detailText}` : ''}`
        }])
      } else {
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: data.response
        }])

        // If inventory was updated, refresh it
        if (data.updatedInventory) {
          setInventory(data.updatedInventory)
        }
      }
    } catch (error) {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: 'Sorry, I encountered an error. Please try again.'
      }])
    } finally {
      setLoading(false)
    }
  }

  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const addInventoryItem = () => {
    const newItem = createEmptyInventoryItem()
    // Add new item at the beginning so it appears at the top
    setInventory([newItem, ...inventory])
    // Clear search query so new item is visible
    setSearchQuery('')
  }

  // Modal functions
  const lookupSourceLabel = (source) => {
    if (source === 'catalog') return 'a previous scan'
    if (source === 'openfoodfacts') return 'Open Food Facts'
    if (source === 'upcitemdb') return 'UPCitemdb'
    return source
  }

  const requestScanCamera = () => {
    stopStream(scanHeldStreamRef.current)
    scanHeldStreamRef.current = null
    const streamPromise = beginUserMedia()
    streamPromise.then((stream) => {
      scanHeldStreamRef.current = stream
    }).catch(() => {})
    setScanStreamPromise(streamPromise)
  }

  const closeScanner = () => {
    setScanOpen(false)
    setScanStreamPromise(null)
    stopStream(scanHeldStreamRef.current)
    scanHeldStreamRef.current = null
  }

  const openScanner = () => {
    hapticFeedback('light')
    setFabMenuOpen(false)
    setMaintenanceMenuOpen(false)
    setScanMatch(null)
    requestScanCamera()
    flushSync(() => {
      setScanOpen(true)
    })
  }

  const openAddItemModal = (preset = null, options = {}) => {
    setModalItem(preset ? { ...createEmptyInventoryItem(), ...preset } : createEmptyInventoryItem())
    setModalBottleUnit('ml')
    setModalRemainingUnit('ml')
    setPersistModalOnSave(Boolean(options.persist))
    setLookupStatus(options.lookupStatus || '')
    setLookupSource(options.lookupSource || '')
    setAddItemModalOpen(true)
  }

  const closeAddItemModal = () => {
    lookupRequestId.current += 1
    setAddItemModalOpen(false)
    setModalItem(createEmptyInventoryItem())
    setModalBottleUnit('ml')
    setModalRemainingUnit('ml')
    setPersistModalOnSave(false)
    setLookupStatus('')
    setLookupSource('')
  }

  const handleScannedBarcode = async (rawCode) => {
    const code = normalizeBarcode(rawCode)
    closeScanner()
    if (!code) return

    const match = findInventoryByBarcode(inventory, code)
    if (match) {
      hapticFeedback('success')
      setScanMatch(match.item)
      return
    }

    const requestId = ++lookupRequestId.current
    openAddItemModal({ barcode: code }, {
      persist: true,
      lookupStatus: 'Looking up this barcode…'
    })

    try {
      const response = await fetch(`${WORKER_URL}/barcode-lookup?code=${encodeURIComponent(code)}`)
      if (requestId !== lookupRequestId.current) return
      if (!response.ok) {
        setLookupStatus('No product match. Fill in the bottle details.')
        return
      }
      const data = await response.json()
      if (requestId !== lookupRequestId.current) return
      if (data.found && data.product) {
        setModalItem(productToInventoryItem(data.product, code))
        setLookupStatus('')
        setLookupSource(lookupSourceLabel(data.source))
        hapticFeedback('success')
      } else {
        setLookupStatus('No product match. Fill in the bottle details.')
      }
    } catch (error) {
      console.error('Barcode lookup failed:', error)
      if (requestId !== lookupRequestId.current) return
      setLookupStatus('Lookup failed. Fill in the bottle details.')
    }
  }

  const bumpMatchedBottle = async () => {
    if (!scanMatch) return
    const match = findInventoryByBarcode(inventory, scanMatch.barcode)
    if (!match) {
      setScanMatch(null)
      return
    }
    const nextInventory = [...inventory]
    nextInventory[match.index] = bumpBottleCount(nextInventory[match.index])
    setInventory(nextInventory)
    const bumpedItem = nextInventory[match.index]
    setScanMatch(null)
    hapticFeedback('success')
    await saveInventory(nextInventory, { keepEditing: editingInventory })
    // Re-scanning an existing bottle still means "I just bought another" --
    // clear any shopping-list entries that refer to it.
    await clearShoppingMatchesFor(bumpedItem)
  }

  const saveModalItem = async () => {
    const incoming = {
      ...modalItem,
      barcode: normalizeBarcode(modalItem.barcode),
      bottleCount: String(parseBottleCount(modalItem.bottleCount))
    }
    // Add the item at the beginning so it appears at the top
    const newInventory = [incoming, ...inventory]

    // Auto-generate flavor notes for the new item if it has a name but no notes
    if (incoming.name && incoming.name.trim().length > 0 &&
        (!incoming.flavorNotes || incoming.flavorNotes.trim().length === 0)) {
      try {
        setGeneratingNotes(true)
        const enrichResponse = await fetch(`${WORKER_URL}/enrich-inventory`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ inventory: newInventory })
        })

        if (enrichResponse.ok) {
          const enrichData = await enrichResponse.json()
          const enrichedInventory = ensureInventoryShape(enrichData.inventory || newInventory)
          setInventory(enrichedInventory)
          setGeneratingNotes(false)
          return enrichedInventory
        }
      } catch (error) {
        console.error('Failed to enrich new item:', error)
      }
      setGeneratingNotes(false)
    }

    setInventory(newInventory)
    return newInventory
  }

  const saveAndAddAnother = async () => {
    const shouldPersist = persistModalOnSave
    const newInventory = await saveModalItem()
    await clearSelectedShoppingMatches()
    if (shouldPersist && newInventory) {
      await saveInventory(newInventory, { keepEditing: true })
      closeAddItemModal()
      openScanner()
      return
    }
    // Clear form for next item
    setModalItem(createEmptyInventoryItem())
    setModalBottleUnit('ml')
    setModalRemainingUnit('ml')
    setLookupStatus('')
    setLookupSource('')
  }

  const saveAndClose = async () => {
    const shouldPersist = persistModalOnSave
    const newInventory = await saveModalItem()
    await clearSelectedShoppingMatches()
    closeAddItemModal()
    if (shouldPersist && newInventory) {
      await saveInventory(newInventory, { keepEditing: editingInventory })
    }
  }

  const updateModalItem = (field, value) => {
    setModalItem({ ...modalItem, [field]: value })
  }

  const updateInventoryItem = (index, field, value) => {
    const newInventory = [...inventory]
    newInventory[index][field] = value
    setInventory(newInventory)
  }

  const removeInventoryItem = (index) => {
    const newInventory = inventory.filter((_, i) => i !== index)
    setInventory(newInventory)
  }

  const toggleTypeCollapse = (type) => {
    setCollapsedTypes(prev => {
      const currentState = prev[type] !== false // true if collapsed or undefined
      return { ...prev, [type]: currentState ? false : true }
    })
  }

  // Export/Import Functions
  const exportToCSV = () => {
    const headers = ['Type', 'Brand', 'Name', 'Proof', 'Bottle Size (ml)', 'Amount Remaining (ml)', 'Quantity', 'Barcode', 'Flavor Notes']
    const rows = inventory.map(item => [
      item.type || '', item.brand || '', item.name || '', item.proof || '',
      item.bottleSizeMl || '', item.amountRemaining || '', item.bottleCount || '1',
      item.barcode || '', item.flavorNotes || ''
    ])
    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    ].join('\n')
    const blob = new Blob([csvContent], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `bar-inventory-${new Date().toISOString().split('T')[0]}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const exportToJSON = () => {
    const blob = new Blob([JSON.stringify(inventory, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `bar-inventory-${new Date().toISOString().split('T')[0]}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const importFromJSON = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = (e) => {
      const file = e.target.files[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = (event) => {
        try {
          const imported = JSON.parse(event.target.result)
          if (Array.isArray(imported)) {
            const normalized = ensureInventoryShape(imported)
            setInventory(normalized)
            alert(`Imported ${normalized.length} items. Remember to save!`)
          } else {
            alert('Invalid file format. Expected JSON array.')
          }
        } catch (error) {
          alert('Failed to parse JSON file.')
        }
      }
      reader.readAsText(file)
    }
    input.click()
  }

  // Bulk Operations
  const bulkDelete = () => {
    if (selectedItems.size === 0) return
    if (!confirm(`Delete ${selectedItems.size} selected items?`)) return
    const newInventory = inventory.filter((_, idx) => !selectedItems.has(idx))
    setInventory(newInventory)
    setSelectedItems(new Set())
    setBulkSelectMode(false)
  }

  const bulkAdjust = (mlChange) => {
    if (selectedItems.size === 0) return
    const newInventory = [...inventory]
    selectedItems.forEach(idx => {
      const current = parseFloat(newInventory[idx].amountRemaining) || 0
      newInventory[idx].amountRemaining = String(Math.max(0, current + mlChange))
    })
    setInventory(newInventory)
  }

  const selectAll = () => {
    const { newItems, grouped } = getGroupedInventory()
    const allIndexes = new Set()
    newItems.forEach(item => allIndexes.add(item.originalIndex))
    Object.values(grouped).forEach(items => {
      items.forEach(item => allIndexes.add(item.originalIndex))
    })
    setSelectedItems(allIndexes)
  }

  // Recipe Functions
  const saveRecipe = (recipeData) => {
    if (editingRecipe) {
      setCustomRecipes(customRecipes.map(r => r.id === recipeData.id ? recipeData : r))
    } else {
      setCustomRecipes([...customRecipes, recipeData])
    }
    setCreatingRecipe(false)
    setEditingRecipe(null)
  }

  const deleteRecipe = (recipeId) => {
    // Remove from recipes
    const updatedRecipes = customRecipes.filter(r => r.id !== recipeId)
    setCustomRecipes(updatedRecipes)

    // Also remove from menu if it exists there (cascade delete)
    // This prevents orphaned menu items when a recipe is deleted
    if (menu.some(item => item.favoriteId === recipeId)) {
      const updatedMenu = menu.filter(item => item.favoriteId !== recipeId)
      setMenu(updatedMenu)
    }
  }

  const makeRecipe = (updates) => {
    const newInventory = [...inventory]
    updates.forEach(({ name, subtract }) => {
      const idx = newInventory.findIndex(item => item.name === name)
      if (idx !== -1) {
        const current = parseFloat(newInventory[idx].amountRemaining) || 0
        newInventory[idx].amountRemaining = String(Math.max(0, current - subtract))
      }
    })
    setInventory(newInventory)
    saveInventory(newInventory)
  }

  // Quick Adjust Function for inventory
  const quickAdjust = (index, ozAmount) => {
    const mlAmount = ozAmount * 29.5735
    const newInventory = [...inventory]
    const current = parseFloat(newInventory[index].amountRemaining) || 0
    newInventory[index].amountRemaining = String(Math.max(0, current - mlAmount))
    setInventory(newInventory)
  }

  // Shopping List Functions
  const addToShoppingList = (item) => {
    const normalize = (value) => (value || '').toLowerCase()
    if (shoppingList.some(i =>
      normalize(i.name) === normalize(item.name) &&
      normalize(i.brand) === normalize(item.brand)
    )) {
      // Already exists - skip silently
      return
    }
    setShoppingList([...shoppingList, {
      name: item.name,
      brand: item.brand || '',
      type: item.type || 'Recipe Ingredient',
      size: item.bottleSizeMl || item.size,
      amount: item.amount, // For recipe ingredients
      added: Date.now()
    }])
  }

  // #5: Pull-to-refresh handlers for inventory
  const inventoryRef = useRef(null)
  const pullStartY = useRef(0)
  const pullThreshold = 80

  const handlePullStart = (e) => {
    if (currentView !== 'inventory' || !inventoryRef.current) return
    const scrollTop = inventoryRef.current.scrollTop
    if (scrollTop === 0) {
      pullStartY.current = e.touches[0].clientY
    }
  }

  const handlePullMove = (e) => {
    if (currentView !== 'inventory' || !inventoryRef.current) return
    const scrollTop = inventoryRef.current.scrollTop

    if (scrollTop === 0 && pullStartY.current > 0) {
      const currentY = e.touches[0].clientY
      const distance = Math.max(0, currentY - pullStartY.current)

      if (distance > 0) {
        e.preventDefault()
        setPullDistance(Math.min(distance, pullThreshold * 1.5))
      }
    }
  }

  const handlePullEnd = async () => {
    if (currentView !== 'inventory') return

    if (pullDistance >= pullThreshold && !refreshing) {
      setRefreshing(true)
      hapticFeedback('success')

      try {
        await loadInventory()
        await new Promise(resolve => setTimeout(resolve, 500)) // Brief delay for UX
        hapticFeedback('light')
      } catch (error) {
        console.error('Refresh failed:', error)
        hapticFeedback('error')
      } finally {
        setRefreshing(false)
      }
    }

    setPullDistance(0)
    pullStartY.current = 0
  }

  // Group inventory by type and apply search filter
  // Separate new/unsaved items (no name) from grouped items
  const getGroupedInventory = () => {
    const normalizedQuery = normalizeSearchText(searchQuery)
    const queryTokens = normalizedQuery ? normalizedQuery.split(' ') : []

    const filtered = inventory.filter(item => {
      if (queryTokens.length === 0) return true
      const searchableText = buildItemSearchText(item)
      if (!searchableText) return false
      return queryTokens.every(token => searchableText.includes(token))
    })

    const newItems = []
    const grouped = {}

    filtered.forEach((item, index) => {
      const originalIndex = inventory.indexOf(item)

      // New items (no name) should appear ungrouped at the top
      if (!item.name || item.name.trim() === '') {
        newItems.push({ ...item, originalIndex })
      } else {
        const type = item.type || 'Other'
        if (!grouped[type]) grouped[type] = []
        grouped[type].push({ ...item, originalIndex })
      }
    })

    // Sort items alphabetically by name within each category (only when not editing)
    if (!editingInventory) {
      Object.keys(grouped).forEach(type => {
        grouped[type].sort((a, b) => {
          const nameA = (a.name || '').toLowerCase()
          const nameB = (b.name || '').toLowerCase()
          return nameA.localeCompare(nameB)
        })
      })
    }

    return { newItems, grouped }
  }

  const bottomTabBarOffset = isMobile && currentView === 'chat'
    ? 'calc(96px + env(safe-area-inset-bottom))'
    : '0'

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100dvh',
      maxWidth: '800px',
      margin: '0 auto',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      background: 'var(--bg)',
      color: 'var(--text)'
    }}>
      {/* Header - Desktop Only or Simplified Mobile */}
      {!isMobile && (
        <div style={{
          padding: '16px',
          background: 'var(--header-gradient)',
          color: 'white'
        }}>
          {/* Purple Moonz Branding */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <div>
              <a
                href="https://barmenu.tawiah.net"
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  textDecoration: 'none',
                  color: 'white',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <PurpleMoonIcon size={26} />
                <span style={{ fontSize: '24px', fontWeight: 700 }}>Purple Moonz</span>
              </a>
              <p style={{ margin: '4px 0 0 0', fontSize: '14px', opacity: 0.9 }}>
                AI-powered home bartending
              </p>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              {/* #7: Dark mode toggle */}
              <button
                type="button"
                onClick={() => {
                  hapticFeedback('light')
                  setDarkMode(prev => !prev)
                }}
                style={{
                  padding: '10px 12px',
                  fontSize: '18px',
                  background: 'rgba(255,255,255,0.2)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  minHeight: '44px',
                  minWidth: '44px'
                }}
                title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              >
                {darkMode ? '☀️' : <PurpleMoonIcon size={20} />}
              </button>
              <button
                type="button"
                onClick={() => { hapticFeedback('light'); setShowTomInfo(prev => !prev); }}
                style={{
                  padding: '10px 12px',
                  fontSize: '12px',
                  background: 'rgba(255,255,255,0.2)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  minHeight: '44px'
                }}
              >
                powered by Tom Bullock
              </button>
            </div>
          </div>

          {showTomInfo && (
            <div
              id="tom-bullock-info"
              style={{
                marginBottom: '12px',
                background: 'rgba(255,255,255,0.15)',
                borderRadius: '8px',
                padding: '12px',
                fontSize: '13px',
                lineHeight: 1.5,
                color: 'white'
              }}
            >
              <strong>Who is Tom Bullock?</strong> Tom Bullock (1872–1964) was an influential American bartender and the first African American to publish a cocktail book, titled "The Ideal Bartender." Born in Louisville, Kentucky, to a former slave and a Union Army veteran, he worked at prestigious clubs like the Pendennis Club and the St. Louis Country Club. His 1917 book is one of the last cocktail manuals released before Prohibition, preserving a unique snapshot of pre-Prohibition recipes and American drinking culture.
            </div>
          )}

          {/* Desktop Navigation - Hidden on Mobile */}
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={() => setCurrentView('chat')}
              style={{
                flex: 1,
                padding: '12px',
                minHeight: '48px',
                background: currentView === 'chat' ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.1)',
                border: 'none',
                color: 'white',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '15px',
                fontWeight: currentView === 'chat' ? '600' : '400',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              Chat
            </button>
            <button
              onClick={() => setCurrentView('inventory')}
              style={{
                flex: 1,
                padding: '12px',
                minHeight: '48px',
                background: currentView === 'inventory' ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.1)',
                border: 'none',
                color: 'white',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '15px',
                fontWeight: currentView === 'inventory' ? '600' : '400',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              Inventory ({inventory.length})
            </button>
            <button
              onClick={() => setCurrentView('recipes')}
              style={{
                flex: 1,
                padding: '12px',
                minHeight: '48px',
                background: currentView === 'recipes' ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.1)',
                border: 'none',
                color: 'white',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '15px',
                fontWeight: currentView === 'recipes' ? '600' : '400',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              Favorites ({customRecipes.length})
            </button>
            <button
              onClick={() => setCurrentView('menu')}
              style={{
                flex: 1,
                padding: '12px',
                minHeight: '48px',
                background: currentView === 'menu' ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.1)',
                border: 'none',
                color: 'white',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '15px',
                fontWeight: currentView === 'menu' ? '600' : '400',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              📋 Menu
            </button>
          </div>
        </div>
      )}

      {/* Mobile Header - Simplified */}
      {isMobile && (
        <div style={{
          padding: '12px 16px',
          background: 'var(--header-gradient)',
          color: 'white',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          minHeight: '56px'
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            flex: 1,
            minWidth: 0
          }}>
            <PurpleMoonIcon size={20} />
            <span style={{ fontSize: '16px', fontWeight: '700', whiteSpace: 'nowrap' }}>Tom Bullock</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => { hapticFeedback('light'); setShowTomInfo(prev => !prev); }}
              style={{
                padding: '8px 12px',
                fontSize: '16px',
                background: 'rgba(255,255,255,0.2)',
                color: 'white',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                minHeight: '44px',
                minWidth: '44px'
              }}
              title="About Tom Bullock"
            >
              ℹ️
            </button>
            <button
              type="button"
              onClick={() => {
                hapticFeedback('light')
                setDarkMode(prev => !prev)
              }}
              style={{
                padding: '8px 12px',
                fontSize: '16px',
                background: 'rgba(255,255,255,0.2)',
                color: 'white',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
                minHeight: '44px',
                minWidth: '44px'
              }}
              title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {darkMode ? '☀️' : '🌙'}
            </button>
          </div>
        </div>
      )}

      {showTomInfo && isMobile && (
        <div
          id="tom-bullock-info"
          style={{
            padding: '12px 16px',
            background: '#667eea',
            color: 'white',
            fontSize: '12px',
            lineHeight: 1.5,
            borderBottom: '1px solid rgba(255,255,255,0.2)'
          }}
        >
          <strong>Tom Bullock (1872–1964)</strong> was the first African American to publish a cocktail book. A legendary bartender, his work preserved pre-Prohibition recipes and techniques.
        </div>
      )}

      {/* Main Content - Three-Way View Switching */}
      {currentView === 'chat' && (
        <>
          {/* Chat Messages */}
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '16px',
              paddingBottom: isMobile ? 'calc(100px + 64px + env(safe-area-inset-bottom))' : '16px', // #2: Space for fixed input + bottom tab bar on mobile
              background: 'var(--bg)'
            }}
          >
            {messages.length > 0 && (
              <button
                onClick={() => {
                  if (confirm('Clear all chat history?')) {
                    setMessages([])
                  }
                }}
                style={{
                  padding: '8px 16px',
                  background: '#ef4444',
                  color: 'white',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontSize: isMobile ? '12px' : '14px',
                  marginBottom: '16px'
                }}
              >
                🗑️ Clear Chat History
              </button>
            )}

            {messages.length === 0 && (
              <div style={{
                textAlign: 'center',
                color: 'var(--text-muted)',
                marginTop: '40px'
              }}>
                <p style={{ fontSize: '18px', marginBottom: '16px' }}>👋 Welcome!</p>
                <p style={{ fontSize: '14px', lineHeight: '1.6' }}>
                  Ask me to make you a drink, suggest cocktails based on your ingredients,<br/>
                  or help you manage your bar inventory.
                </p>
                <p style={{ fontSize: '12px', marginTop: '16px', color: 'var(--text-faint)' }}>
                  Try: "Make me a margarita" or "What can I make with vodka?"
                </p>
              </div>
            )}

            {messages.map((msg, idx) => (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  justifyContent: msg.role === 'user' ? 'flex-end' : 'flex-start',
                  marginBottom: '12px'
                }}
              >
                <div
                  style={{
                    maxWidth: '80%',
                    padding: '12px 16px',
                    borderRadius: '16px',
                    background: msg.role === 'user' ? '#667eea' : 'var(--chat-assistant-bg)',
                    color: msg.role === 'user' ? 'white' : 'var(--chat-assistant-text)',
                    boxShadow: 'var(--shadow)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word'
                  }}
                >
                  {msg.content}
                </div>
              </div>
            ))}

            {loading && (
              <div style={{ display: 'flex', justifyContent: 'flex-start', marginBottom: '12px' }}>
                <div style={{
                  padding: '12px 16px',
                  borderRadius: '16px',
                  background: 'var(--surface)',
                  boxShadow: 'var(--shadow)'
                }}>
                  <span style={{ color: 'var(--accent)' }}>Mixing up a response...</span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input - #2: Sticky on mobile */}
          <div style={{
            padding: '16px',
            paddingBottom: isMobile ? `calc(16px + env(safe-area-inset-bottom))` : '16px',
            background: 'var(--surface)',
            borderTop: '1px solid var(--border)',
            ...(isMobile ? {
              position: 'fixed',
              bottom: 0,
              left: 0,
              right: 0,
              zIndex: 1000,
              boxShadow: '0 -2px 10px rgba(0,0,0,0.1)'
            } : {})
          }}>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyPress={handleKeyPress}
                placeholder="Ask for a drink or inventory help..."
                disabled={loading}
                style={{
                  flex: 1,
                  padding: '12px 16px',
                  borderRadius: '24px',
                  border: '2px solid var(--border)',
                  fontSize: '14px',
                  outline: 'none'
                }}
              />
              <button
                onClick={sendMessage}
                disabled={loading || !input.trim()}
                style={{
                  background: loading || !input.trim() ? 'var(--disabled)' : 'var(--header-gradient)',
                  color: 'white',
                  border: 'none',
                  borderRadius: '24px',
                  padding: '12px 24px',
                  minHeight: '44px', // #4: Larger touch target
                  minWidth: '80px', // #4: Larger touch target
                  cursor: loading || !input.trim() ? 'not-allowed' : 'pointer',
                  fontSize: '16px',
                  fontWeight: '600'
                }}
              >
                Send
              </button>
            </div>
          </div>
        </>
      )}

      {currentView === 'inventory' && (
        // Inventory View with Export/Import and Bulk Operations
        <div
          ref={inventoryRef}
          onTouchStart={handlePullStart}
          onTouchMove={handlePullMove}
          onTouchEnd={handlePullEnd}
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '16px',
            background: 'var(--bg)',
            position: 'relative'
          }}
        >
          {/* #5: Pull-to-refresh indicator */}
          {pullDistance > 0 && (
            <div style={{
              position: 'absolute',
              top: '0',
              left: '50%',
              transform: `translateX(-50%) translateY(${Math.min(pullDistance - 20, 60)}px)`,
              zIndex: 1000,
              transition: refreshing ? 'transform 0.3s ease' : 'none',
              pointerEvents: 'none'
            }}>
              <div style={{
                background: 'var(--surface)',
                borderRadius: '50%',
                width: '40px',
                height: '40px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
                opacity: Math.min(pullDistance / pullThreshold, 1)
              }}>
                {refreshing ? (
                  <div style={{
                    width: '20px',
                    height: '20px',
                    border: '3px solid #667eea',
                    borderTopColor: 'transparent',
                    borderRadius: '50%',
                    animation: 'spin 1s linear infinite'
                  }} />
                ) : (
                  <span style={{
                    fontSize: '20px',
                    transform: pullDistance >= pullThreshold ? 'rotate(180deg)' : 'rotate(0deg)',
                    transition: 'transform 0.2s'
                  }}>
                    ↓
                  </span>
                )}
              </div>
            </div>
          )}
          <div style={{
            background: 'var(--surface)',
            borderRadius: '12px',
            padding: '20px',
            boxShadow: 'var(--shadow)'
          }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '20px',
              flexWrap: 'wrap',
              gap: '12px'
            }}>
              <h2 style={{ margin: 0, fontSize: '20px' }}>Bar Inventory</h2>
              {!editingInventory ? (
                <div style={{ display: 'flex', gap: '8px', position: 'relative', alignItems: 'center' }}>
                  <button
                    onClick={openScanner}
                    data-testid="scan-inventory"
                    style={{
                      background: '#10b981',
                      color: 'white',
                      border: 'none',
                      padding: '8px 16px',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      fontSize: '14px',
                      minHeight: '40px',
                      fontWeight: '600'
                    }}
                  >
                    Scan
                  </button>
                  <button
                    onClick={() => {
                      hapticFeedback('light')
                      setMaintenanceMenuOpen(!maintenanceMenuOpen)
                    }}
                    style={{
                      background: maintenanceMenuOpen ? '#6b7280' : '#8b5cf6',
                      color: 'white',
                      border: 'none',
                      padding: '8px 12px',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      fontSize: '18px',
                      minHeight: '40px',
                      minWidth: '40px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}
                    aria-label="Maintenance menu"
                  >
                    ⋮
                  </button>

                  {/* Maintenance dropdown menu */}
                  {maintenanceMenuOpen && (
                    <>
                      {/* Backdrop to close menu */}
                      <div
                        onClick={() => setMaintenanceMenuOpen(false)}
                        style={{
                          position: 'fixed',
                          top: 0,
                          left: 0,
                          right: 0,
                          bottom: 0,
                          zIndex: 999
                        }}
                      />

                      {/* Menu popup */}
                      <div style={{
                        position: 'absolute',
                        top: '48px',
                        right: '0',
                        background: 'var(--surface)',
                        borderRadius: '12px',
                        boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                        padding: '8px',
                        zIndex: 1000,
                        minWidth: '200px',
                        animation: 'fadeIn 0.2s ease'
                      }}>
                        <button
                          onClick={() => {
                            setMaintenanceMenuOpen(false)
                            exportToCSV()
                          }}
                          style={{
                            width: '100%',
                            background: 'transparent',
                            color: 'var(--text)',
                            border: 'none',
                            padding: '12px 16px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontSize: '14px',
                            textAlign: 'left',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            transition: 'background 0.2s'
                          }}
                          onMouseEnter={(e) => e.target.style.background = 'var(--surface-hover)'}
                          onMouseLeave={(e) => e.target.style.background = 'transparent'}
                        >
                          <span>📥</span> Export CSV
                        </button>
                        <button
                          onClick={() => {
                            setMaintenanceMenuOpen(false)
                            exportToJSON()
                          }}
                          style={{
                            width: '100%',
                            background: 'transparent',
                            color: 'var(--text)',
                            border: 'none',
                            padding: '12px 16px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontSize: '14px',
                            textAlign: 'left',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            transition: 'background 0.2s'
                          }}
                          onMouseEnter={(e) => e.target.style.background = 'var(--surface-hover)'}
                          onMouseLeave={(e) => e.target.style.background = 'transparent'}
                        >
                          <span>📤</span> Export JSON
                        </button>
                        <button
                          onClick={() => {
                            setMaintenanceMenuOpen(false)
                            importFromJSON()
                          }}
                          style={{
                            width: '100%',
                            background: 'transparent',
                            color: 'var(--text)',
                            border: 'none',
                            padding: '12px 16px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontSize: '14px',
                            textAlign: 'left',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            transition: 'background 0.2s'
                          }}
                          onMouseEnter={(e) => e.target.style.background = 'var(--surface-hover)'}
                          onMouseLeave={(e) => e.target.style.background = 'transparent'}
                        >
                          <span>📂</span> Import JSON
                        </button>
                        <button
                          onClick={async () => {
                            setMaintenanceMenuOpen(false)
                      const initialMissing = countItemsMissingFlavorNotes(inventory)

                      if (initialMissing === 0) {
                        alert('All items already have flavor notes!')
                        return
                      }

                      const batchSize = 5
                      const estimatedBatches = Math.ceil(initialMissing / batchSize)

                      if (!confirm(`Generate AI flavor notes for ${initialMissing} item(s)? This will auto-run in batches of ${batchSize} (about ${estimatedBatches} batch(es)).`)) {
                        return
                      }

                      setGeneratingNotes(true)
                      let currentInventory = ensureInventoryShape(inventory)
                      let processedCount = 0
                      let remainingMissing = initialMissing
                      let iteration = 1

                      try {
                        while (remainingMissing > 0) {
                          setNoteStatus(`Batch ${iteration}: ${remainingMissing} item(s) still missing notes...`)

                          const enrichResponse = await fetch(`${WORKER_URL}/enrich-inventory`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ inventory: currentInventory })
                          })

                          if (!enrichResponse.ok) {
                            setNoteStatus(`Stopped at batch ${iteration}. ${processedCount} notes generated before error.`)
                            break
                          }

                          const enrichData = await enrichResponse.json()
                          const updatedInventory = ensureInventoryShape(enrichData.inventory || currentInventory)

                          const newRemaining = countItemsMissingFlavorNotes(updatedInventory)
                          const generatedThisBatch = Math.max(0, remainingMissing - newRemaining)

                          processedCount += generatedThisBatch
                          remainingMissing = newRemaining
                          currentInventory = updatedInventory
                          setInventory(currentInventory)

                          if (remainingMissing === 0) {
                            setNoteStatus(`Success: generated and saved ${processedCount} flavor notes!`)

                            await fetch(`${WORKER_URL}/inventory`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ inventory: currentInventory })
                            })

                            hapticFeedback('success')
                            break
                          }

                          await new Promise(resolve => setTimeout(resolve, 700))
                          iteration += 1
                        }

                        if (remainingMissing > 0) {
                          if (processedCount > 0) {
                            await fetch(`${WORKER_URL}/inventory`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ inventory: currentInventory })
                            })
                          }

                          setNoteStatus(`${remainingMissing} item(s) still missing notes. Please run again later.`)
                          hapticFeedback('medium')
                        }
                      } catch (error) {
                        console.error('Failed to generate flavor notes:', error)
                        setNoteStatus(`Failed after ${processedCount} notes. Please try again.`)
                        hapticFeedback('error')
                      } finally {
                        setGeneratingNotes(false)
                      }
                    }}
                    disabled={generatingNotes}
                    style={{
                      width: '100%',
                      background: generatingNotes ? 'transparent' : 'transparent',
                      color: generatingNotes ? '#a78bfa' : 'var(--text)',
                      border: 'none',
                      padding: '12px 16px',
                      borderRadius: '8px',
                      cursor: generatingNotes ? 'not-allowed' : 'pointer',
                      fontSize: '14px',
                      textAlign: 'left',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      transition: 'background 0.2s'
                    }}
                    onMouseEnter={(e) => !generatingNotes && (e.target.style.background = 'var(--surface-hover)')}
                    onMouseLeave={(e) => e.target.style.background = 'transparent'}
                  >
                    <span>✨</span> {generatingNotes ? 'Generating...' : 'Generate Flavor Notes'}
                  </button>
                      </div>
                    </>
                  )}

                  <button
                    onClick={() => {
                      hapticFeedback('light')
                      setMaintenanceMenuOpen(false)
                      setEditingInventory(true)
                      setNoteStatus('')
                    }}
                    style={{
                      background: '#667eea',
                      color: 'white',
                      border: 'none',
                      padding: '8px 16px',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      fontSize: '14px',
                      minHeight: '40px',
                      fontWeight: '600'
                    }}
                  >
                    Edit
                  </button>
                </div>
              ) : (
                <div>
                  <div style={{ display: 'flex', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
                    <button
                      onClick={openScanner}
                      style={{
                        background: '#0ea5e9',
                        color: 'white',
                        border: 'none',
                        padding: '8px 16px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        fontSize: '14px',
                        fontWeight: '600'
                      }}
                    >
                      Scan
                    </button>
                    <button
                      onClick={() => openAddItemModal()}
                      style={{
                        background: '#10b981',
                        color: 'white',
                        border: 'none',
                        padding: '8px 16px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        fontSize: '14px',
                        fontWeight: '600'
                      }}
                    >
                      + Add Item
                    </button>
                    <button
                      onClick={() => setBulkSelectMode(!bulkSelectMode)}
                      style={{
                        background: bulkSelectMode ? '#ef4444' : '#6b7280',
                        color: 'white',
                        border: 'none',
                        padding: '8px 16px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        fontSize: '14px'
                      }}
                    >
                      {bulkSelectMode ? 'Cancel Bulk' : 'Bulk Select'}
                    </button>
                    {bulkSelectMode && (
                      <>
                        <button
                          onClick={selectAll}
                          style={{
                            background: '#6b7280',
                            color: 'white',
                            border: 'none',
                            padding: '8px 16px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontSize: '14px'
                          }}
                        >
                          Select All
                        </button>
                        <button
                          onClick={bulkDelete}
                          disabled={selectedItems.size === 0}
                          style={{
                            background: selectedItems.size === 0 ? 'var(--disabled)' : '#ef4444',
                            color: 'white',
                            border: 'none',
                            padding: '8px 16px',
                            borderRadius: '8px',
                            cursor: selectedItems.size === 0 ? 'not-allowed' : 'pointer',
                            fontSize: '14px'
                          }}
                        >
                          Delete ({selectedItems.size})
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => saveInventory(inventory)}
                      disabled={savingInventory}
                      style={{
                        background: savingInventory ? '#6ee7b7' : '#10b981',
                        color: 'white',
                        border: 'none',
                        padding: '8px 16px',
                        borderRadius: '8px',
                        cursor: savingInventory ? 'not-allowed' : 'pointer',
                        fontSize: '14px',
                        transition: 'background 0.2s ease'
                      }}
                    >
                      {savingInventory ? 'Saving...' : 'Save'}
                    </button>
                    <button
                      onClick={() => {
                        loadInventory()
                        setEditingInventory(false)
                        setNoteStatus('')
                        setBulkSelectMode(false)
                        setSelectedItems(new Set())
                      }}
                      style={{
                        background: '#ef4444',
                        color: 'white',
                        border: 'none',
                        padding: '8px 16px',
                        borderRadius: '8px',
                        cursor: 'pointer',
                        fontSize: '14px'
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                  {noteStatus && (
                    <p style={{
                      marginTop: '12px',
                      fontSize: '13px',
                      color: generatingNotes ? 'var(--status-info)' : 'var(--status-ok)'
                    }}>
                      {noteStatus}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Search Bar */}
            <div style={{ marginBottom: '16px' }}>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, type, or flavor notes..."
                style={{
                  width: '100%',
                  padding: '12px 16px',
                  borderRadius: '8px',
                  border: '2px solid var(--border)',
                  fontSize: isMobile ? '12px' : '14px',
                  outline: 'none'
                }}
              />
            </div>

            {/* Shopping List Section */}
            {shoppingList.length > 0 && (
              <div style={{
                background: 'var(--warning-bg)',
                border: '2px solid var(--warning-border)',
                borderRadius: '8px',
                padding: '16px',
                marginBottom: '16px'
              }}>
                <h3 style={{ margin: '0 0 12px 0', fontSize: isMobile ? '14px' : '16px' }}>
                  🛒 Shopping List ({shoppingList.length})
                </h3>
                {shoppingList.map((item, idx) => (
                  <div key={idx} style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '8px',
                    background: 'var(--surface)',
                    borderRadius: '4px',
                    marginBottom: '8px',
                    flexDirection: isMobile ? 'column' : 'row',
                    gap: isMobile ? '8px' : '0'
                  }}>
                    <span style={{ fontSize: isMobile ? '13px' : '14px' }}>
                      <strong>
                        {item.brand ? `${item.brand} · ${item.name}` : item.name}
                      </strong>
                      {item.type && ` (${item.type})`}
                      {item.amount && ` - ${item.amount}`}
                      {item.size && ` - ${item.size}ml`}
                    </span>
                    <button
                      onClick={() => { hapticFeedback('light'); setShoppingList(shoppingList.filter((_, i) => i !== idx)); }}
                      style={{
                        padding: isMobile ? '12px 16px' : '8px 12px',
                        minHeight: '44px',
                        minWidth: '44px',
                        background: '#ef4444',
                        color: 'white',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer',
                        fontSize: isMobile ? '13px' : '13px',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  onClick={() => {
                    if (confirm('Clear entire shopping list?')) {
                      setShoppingList([])
                    }
                  }}
                  style={{
                    padding: '8px 16px',
                    background: '#6b7280',
                    color: 'white',
                    border: 'none',
                    borderRadius: '4px',
                    cursor: 'pointer',
                    fontSize: isMobile ? '12px' : '14px',
                    marginTop: '8px'
                  }}
                >
                  Clear All
                </button>
              </div>
            )}

            {inventory.length === 0 ? (
              <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '40px 0' }}>
                <p>Your bar is empty!</p>
                <button
                  onClick={addInventoryItem}
                  style={{
                    background: '#667eea',
                    color: 'white',
                    border: 'none',
                    padding: '10px 20px',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    marginTop: '12px',
                    fontSize: '14px'
                  }}
                >
                  Add Your First Item
                </button>
              </div>
            ) : (
              <div>
                {(() => {
                  const { newItems, grouped } = getGroupedInventory()

                  return (
                    <>
                      {/* New/Unsaved Items - Show at top when editing */}
                      {editingInventory && newItems.length > 0 && (
                        <div style={{ marginBottom: '16px' }}>
                          <div style={{
                            padding: '12px 16px',
                            background: '#f59e0b',
                            color: 'white',
                            borderRadius: '8px',
                            marginBottom: '8px'
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                              <span style={{ fontSize: '16px', fontWeight: '600' }}>✏️ New Items</span>
                              <span style={{
                                fontSize: '14px',
                                background: 'rgba(255,255,255,0.2)',
                                padding: '2px 8px',
                                borderRadius: '12px'
                              }}>
                                {newItems.length}
                              </span>
                            </div>
                          </div>
                          {newItems.map((item) => {
                        const idx = item.originalIndex
                        const typeOptions = item.type && !SPIRIT_TYPES.includes(item.type)
                          ? [item.type, ...SPIRIT_TYPES]
                          : SPIRIT_TYPES

                        return (
                    <div
                      key={idx}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '12px',
                        padding: '12px',
                        background: 'var(--surface-muted)',
                        border: '1px solid var(--border)',
                        borderRadius: '8px',
                        marginBottom: '8px'
                      }}
                    >
                      {editingInventory ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                          {bulkSelectMode && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <input
                                type="checkbox"
                                checked={selectedItems.has(idx)}
                                onChange={(e) => {
                                  const newSelected = new Set(selectedItems)
                                  if (e.target.checked) {
                                    newSelected.add(idx)
                                  } else {
                                    newSelected.delete(idx)
                                  }
                                  setSelectedItems(newSelected)
                                }}
                                style={{ width: '20px', height: '20px' }}
                              />
                              <span style={{ fontSize: '14px', fontWeight: '600' }}>Select this item</span>
                            </div>
                          )}
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                            <div style={{ flex: '1 1 150px', minWidth: '140px' }}>
                              <label style={fieldLabelStyle}>Type</label>
                              <select
                                value={item.type}
                                onChange={(e) => updateInventoryItem(idx, 'type', e.target.value)}
                                style={fieldInputStyle}
                              >
                                {typeOptions.map((type) => (
                                  <option key={type} value={type}>
                                    {type}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div style={{ flex: '1 1 200px', minWidth: '160px' }}>
                              <label style={fieldLabelStyle}>Brand</label>
                              <input
                                type="text"
                                value={item.brand}
                                onChange={(e) => updateInventoryItem(idx, 'brand', e.target.value)}
                                placeholder="e.g. Absolut"
                                style={fieldInputStyle}
                              />
                            </div>
                            <div style={{ flex: '2 1 240px', minWidth: '200px' }}>
                              <label style={fieldLabelStyle}>Name</label>
                              <input
                                type="text"
                                value={item.name}
                                onChange={(e) => updateInventoryItem(idx, 'name', e.target.value)}
                                placeholder="Bottle name"
                                style={fieldInputStyle}
                              />
                            </div>
                          </div>

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                            <div style={{ flex: '1 1 120px', minWidth: '120px' }}>
                              <label style={fieldLabelStyle}>Proof</label>
                              <input
                                type="number"
                                min="0"
                                value={item.proof}
                                onChange={(e) => updateInventoryItem(idx, 'proof', e.target.value)}
                                placeholder="e.g. 80"
                                style={fieldInputStyle}
                              />
                            </div>
                            <div style={{ flex: '1 1 150px', minWidth: '140px' }}>
                              <label style={fieldLabelStyle}>Bottle Size (ml)</label>
                              <div style={{ display: 'flex', gap: '4px' }}>
                                <input
                                  type="number"
                                  min="0"
                                  value={convertFromMl(
                                    item.bottleSizeMl,
                                    itemUnits[`${idx}-bottle`] || 'ml'
                                  )}
                                  onChange={(e) => {
                                    const unit = itemUnits[`${idx}-bottle`] || 'ml'
                                    const mlValue = convertToMl(e.target.value, unit)
                                    updateInventoryItem(idx, 'bottleSizeMl', mlValue)
                                  }}
                                  placeholder="e.g. 750"
                                  style={{ ...fieldInputStyle, flex: 1 }}
                                />
                                <select
                                  value={itemUnits[`${idx}-bottle`] || 'ml'}
                                  onChange={(e) => {
                                    const newUnit = e.target.value
                                    setItemUnits({ ...itemUnits, [`${idx}-bottle`]: newUnit })
                                  }}
                                  style={{ padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '12px' }}
                                >
                                  <option value="ml">ml</option>
                                  <option value="L">L</option>
                                  <option value="oz">oz</option>
                                </select>
                              </div>
                            </div>
                            <div style={{ flex: '1 1 150px', minWidth: '140px' }}>
                              <label style={fieldLabelStyle}>Amount Remaining</label>
                              <div style={{ display: 'flex', gap: '4px' }}>
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={convertFromMl(
                                    item.amountRemaining,
                                    itemUnits[`${idx}-remaining`] || 'ml'
                                  )}
                                  onChange={(e) => {
                                    const unit = itemUnits[`${idx}-remaining`] || 'ml'
                                    const mlValue = convertToMl(e.target.value, unit)
                                    updateInventoryItem(idx, 'amountRemaining', mlValue)
                                  }}
                                  placeholder="e.g. 300"
                                  style={{ ...fieldInputStyle, flex: 1 }}
                                />
                                <select
                                  value={itemUnits[`${idx}-remaining`] || 'ml'}
                                  onChange={(e) => {
                                    const newUnit = e.target.value
                                    setItemUnits({ ...itemUnits, [`${idx}-remaining`]: newUnit })
                                  }}
                                  style={{ padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '12px' }}
                                >
                                  <option value="ml">ml</option>
                                  <option value="L">L</option>
                                  <option value="oz">oz</option>
                                </select>
                              </div>
                            </div>
                          </div>

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                            <div style={{ flex: '1 1 120px', minWidth: '120px' }}>
                              <label style={fieldLabelStyle}>Quantity (bottles)</label>
                              <input
                                type="number"
                                min="1"
                                value={item.bottleCount || '1'}
                                onChange={(e) => updateInventoryItem(idx, 'bottleCount', e.target.value)}
                                style={fieldInputStyle}
                              />
                            </div>
                            <div style={{ flex: '1 1 180px', minWidth: '160px' }}>
                              <label style={fieldLabelStyle}>Barcode</label>
                              <input
                                type="text"
                                inputMode="numeric"
                                value={item.barcode || ''}
                                onChange={(e) => updateInventoryItem(idx, 'barcode', e.target.value.replace(/\D/g, ''))}
                                placeholder="UPC or EAN"
                                style={fieldInputStyle}
                              />
                            </div>
                          </div>

                          <div>
                            <label style={fieldLabelStyle}>Flavor Notes</label>
                            <textarea
                              value={item.flavorNotes}
                              onChange={(e) => updateInventoryItem(idx, 'flavorNotes', e.target.value)}
                              placeholder="Tasting notes, cocktail uses, etc."
                              rows={3}
                              style={{ ...fieldInputStyle, resize: 'vertical' }}
                            />
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              onClick={() => removeInventoryItem(idx)}
                              style={{
                                background: '#ef4444',
                                color: 'white',
                                border: 'none',
                                padding: '8px 12px',
                                borderRadius: '6px',
                                cursor: 'pointer',
                                fontSize: '14px'
                              }}
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          <div style={{ fontWeight: 600, fontSize: isMobile ? '14px' : '15px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                            {item.brand ? (
                              <>
                                <span>{item.brand}</span>
                                <span style={{ opacity: 0.85 }}>{item.name || 'Unnamed Bottle'}</span>
                              </>
                            ) : (
                              item.name || 'Unnamed Bottle'
                            )}
                            {shouldShowProgress(item.type) && (() => {
                              const stockStatus = getStockLevel(
                                parseFloat(item.amountRemaining) || 0,
                                (parseFloat(item.bottleSizeMl) || 0) * parseBottleCount(item.bottleCount)
                              )
                              return (stockStatus.level === 'critical' || stockStatus.level === 'low') ? (
                                <span style={{
                                  fontSize: '11px',
                                  padding: '2px 6px',
                                  borderRadius: '4px',
                                  background: stockStatus.color,
                                  color: 'white',
                                  marginLeft: '8px'
                                }}>
                                  {stockStatus.label}
                                </span>
                              ) : null
                            })()}
                          </div>
                          <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                            {item.type || 'Type not set'}
                          </div>
                          <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                            {item.proof ? `Proof: ${item.proof}` : 'Proof not set'}
                          </div>
                          <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                            {item.bottleSizeMl ? `Bottle size: ${item.bottleSizeMl} ml` : 'Bottle size not set'}
                          </div>
                          <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                            {item.amountRemaining
                              ? `Remaining: ${item.amountRemaining} ml`
                              : 'Amount remaining not set'}
                          </div>
                          {parseBottleCount(item.bottleCount) > 1 && (
                            <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                              Qty: {parseBottleCount(item.bottleCount)} bottles
                            </div>
                          )}
                          {item.barcode && (
                            <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                              Barcode: {item.barcode}
                            </div>
                          )}
                          {shouldShowProgress(item.type) && item.bottleSizeMl && item.amountRemaining && (
                            <ProgressBar
                              current={parseFloat(item.amountRemaining) || 0}
                              total={(parseFloat(item.bottleSizeMl) || 0) * parseBottleCount(item.bottleCount)}
                            />
                          )}
                          {item.flavorNotes && (
                            <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                              Notes: {item.flavorNotes}
                            </div>
                          )}
                          {!editingInventory && (
                            <>
                              <div style={{
                                display: 'flex',
                                flexDirection: isMobile && window.innerWidth < 360 ? 'column' : 'row',
                                gap: isMobile && window.innerWidth < 360 ? '6px' : '4px',
                                marginTop: '8px',
                                flexWrap: isMobile && window.innerWidth >= 360 ? 'wrap' : 'nowrap'
                              }}>
                                <button
                                  onClick={() => { hapticFeedback('light'); quickAdjust(idx, 1); }}
                                  style={{
                                    fontSize: isMobile ? '13px' : '12px',
                                    padding: isMobile && window.innerWidth < 360 ? '10px 16px' : (isMobile ? '10px 10px' : '8px 12px'),
                                    minHeight: isMobile && window.innerWidth < 360 ? '44px' : '44px',
                                    flex: isMobile && window.innerWidth < 360 ? '1' : 'initial',
                                    width: isMobile && window.innerWidth < 360 ? '100%' : 'auto',
                                    background: '#3b82f6',
                                    color: 'white',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer',
                                    fontWeight: '500'
                                  }}
                                  title="Remove 1 oz"
                                >
                                  -1 oz
                                </button>
                                <button
                                  onClick={() => { hapticFeedback('light'); quickAdjust(idx, 1.5); }}
                                  style={{
                                    fontSize: isMobile ? '13px' : '12px',
                                    padding: isMobile && window.innerWidth < 360 ? '10px 16px' : (isMobile ? '10px 10px' : '8px 12px'),
                                    minHeight: isMobile && window.innerWidth < 360 ? '44px' : '44px',
                                    flex: isMobile && window.innerWidth < 360 ? '1' : 'initial',
                                    width: isMobile && window.innerWidth < 360 ? '100%' : 'auto',
                                    background: '#3b82f6',
                                    color: 'white',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer',
                                    fontWeight: '500'
                                  }}
                                  title="Remove 1 shot (1.5 oz)"
                                >
                                  -Shot
                                </button>
                                <button
                                  onClick={() => { hapticFeedback('light'); quickAdjust(idx, 2); }}
                                  style={{
                                    fontSize: isMobile ? '13px' : '12px',
                                    padding: isMobile && window.innerWidth < 360 ? '10px 16px' : (isMobile ? '10px 10px' : '8px 12px'),
                                    minHeight: isMobile && window.innerWidth < 360 ? '44px' : '44px',
                                    flex: isMobile && window.innerWidth < 360 ? '1' : 'initial',
                                    width: isMobile && window.innerWidth < 360 ? '100%' : 'auto',
                                    background: '#3b82f6',
                                    color: 'white',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer',
                                    fontWeight: '500'
                                  }}
                                  title="Remove 2 oz"
                                >
                                  -2 oz
                                </button>
                              </div>
                              {shouldShowProgress(item.type) && (() => {
                                const stockStatus = getStockLevel(
                                  parseFloat(item.amountRemaining) || 0,
                                  (parseFloat(item.bottleSizeMl) || 0) * parseBottleCount(item.bottleCount)
                                )
                                return (stockStatus.level === 'critical' || stockStatus.level === 'low') && (
                                  <button
                                    onClick={() => { hapticFeedback('light'); addToShoppingList(item); }}
                                    style={{
                                      fontSize: isMobile ? '12px' : '13px',
                                      padding: isMobile ? '12px 16px' : '8px 12px',
                                      minHeight: '44px',
                                      background: '#10b981',
                                      color: 'white',
                                      border: 'none',
                                      borderRadius: '4px',
                                      cursor: 'pointer',
                                      marginTop: '4px',
                                      width: isMobile ? '100%' : 'auto'
                                    }}
                                  >
                                    📝 Add to Shopping List
                                  </button>
                                )
                              })()}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
                        </div>
                      )}

                      {/* Grouped by Type */}
                      {Object.entries(grouped).sort(([typeA], [typeB]) => typeA.localeCompare(typeB)).map(([type, items]) => {
                        // Default to collapsed (true) if not explicitly set
                        const isCollapsed = collapsedTypes[type] !== false

                        return (
                          <div key={type} style={{ marginBottom: '16px' }}>
                            {/* Type Header */}
                            <div
                              onClick={() => toggleTypeCollapse(type)}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '12px 16px',
                                background: '#667eea',
                                color: 'white',
                                borderRadius: '8px',
                                cursor: 'pointer',
                                userSelect: 'none',
                                marginBottom: '8px'
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <span style={{ fontSize: '18px', fontWeight: '600' }}>
                                  {isCollapsed ? '▶' : '▼'}
                                </span>
                                <span style={{ fontSize: '16px', fontWeight: '600' }}>{type}</span>
                                <span style={{
                                  fontSize: '14px',
                                  background: 'rgba(255,255,255,0.2)',
                                  padding: '2px 8px',
                                  borderRadius: '12px'
                                }}>
                                  {items.length}
                                </span>
                              </div>
                            </div>

                            {/* Items in this type */}
                            {!isCollapsed && items.map((item) => {
                              const idx = item.originalIndex
                              const typeOptions = item.type && !SPIRIT_TYPES.includes(item.type)
                                ? [item.type, ...SPIRIT_TYPES]
                                : SPIRIT_TYPES

                              return (
                          <div
                            key={idx}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '12px',
                              padding: isMobile ? '16px' : '12px',
                              background: 'var(--surface-muted)',
                              border: '1px solid var(--border)',
                              borderRadius: '8px',
                              marginBottom: '8px'
                            }}
                          >
                            {editingInventory ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                {bulkSelectMode && (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <input
                                      type="checkbox"
                                      checked={selectedItems.has(idx)}
                                      onChange={(e) => {
                                        const newSelected = new Set(selectedItems)
                                        if (e.target.checked) {
                                          newSelected.add(idx)
                                        } else {
                                          newSelected.delete(idx)
                                        }
                                        setSelectedItems(newSelected)
                                      }}
                                      style={{ width: '28px', height: '28px', cursor: 'pointer', accentColor: '#667eea' }}
                                    />
                                    <span style={{ fontSize: '14px', fontWeight: '600' }}>Select this item</span>
                                  </div>
                                )}
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                                  <div style={{ flex: '1 1 150px', minWidth: '140px' }}>
                                    <label style={fieldLabelStyle}>Type</label>
                                    <select
                                      value={item.type}
                                      onChange={(e) => updateInventoryItem(idx, 'type', e.target.value)}
                                      style={fieldInputStyle}
                                    >
                                      {typeOptions.map((type) => (
                                        <option key={type} value={type}>
                                          {type}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div style={{ flex: '1 1 200px', minWidth: '160px' }}>
                                    <label style={fieldLabelStyle}>Brand</label>
                                    <input
                                      type="text"
                                      value={item.brand}
                                      onChange={(e) => updateInventoryItem(idx, 'brand', e.target.value)}
                                      placeholder="e.g. Absolut"
                                      style={fieldInputStyle}
                                    />
                                  </div>
                                  <div style={{ flex: '2 1 240px', minWidth: '200px' }}>
                                    <label style={fieldLabelStyle}>Name</label>
                                    <input
                                      type="text"
                                      value={item.name}
                                      onChange={(e) => updateInventoryItem(idx, 'name', e.target.value)}
                                      placeholder="Bottle name"
                                      style={fieldInputStyle}
                                    />
                                  </div>
                                </div>

                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                                  <div style={{ flex: '1 1 120px', minWidth: '120px' }}>
                                    <label style={fieldLabelStyle}>Proof</label>
                                    <input
                                      type="number"
                                      min="0"
                                      value={item.proof}
                                      onChange={(e) => updateInventoryItem(idx, 'proof', e.target.value)}
                                      placeholder="e.g. 80"
                                      style={fieldInputStyle}
                                    />
                                  </div>
                                  <div style={{ flex: '1 1 150px', minWidth: '140px' }}>
                                    <label style={fieldLabelStyle}>Bottle Size (ml)</label>
                                    <div style={{ display: 'flex', gap: '4px' }}>
                                      <input
                                        type="number"
                                        min="0"
                                        value={convertFromMl(item.bottleSizeMl, itemUnits[`${idx}-bottle`] || 'ml')}
                                        onChange={(e) => {
                                          const unit = itemUnits[`${idx}-bottle`] || 'ml'
                                          const mlValue = convertToMl(e.target.value, unit)
                                          updateInventoryItem(idx, 'bottleSizeMl', mlValue)
                                        }}
                                        placeholder="e.g. 750"
                                        style={{ ...fieldInputStyle, flex: 1 }}
                                      />
                                      <select
                                        value={itemUnits[`${idx}-bottle`] || 'ml'}
                                        onChange={(e) => {
                                          const newUnit = e.target.value
                                          setItemUnits({ ...itemUnits, [`${idx}-bottle`]: newUnit })
                                        }}
                                        style={{ padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '12px' }}
                                      >
                                        <option value="ml">ml</option>
                                        <option value="L">L</option>
                                        <option value="oz">oz</option>
                                      </select>
                                    </div>
                                  </div>
                                  <div style={{ flex: '1 1 150px', minWidth: '140px' }}>
                                    <label style={fieldLabelStyle}>Amount Remaining</label>
                                    <div style={{ display: 'flex', gap: '4px' }}>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        value={convertFromMl(item.amountRemaining, itemUnits[`${idx}-remaining`] || 'ml')}
                                        onChange={(e) => {
                                          const unit = itemUnits[`${idx}-remaining`] || 'ml'
                                          const mlValue = convertToMl(e.target.value, unit)
                                          updateInventoryItem(idx, 'amountRemaining', mlValue)
                                        }}
                                        placeholder="e.g. 300"
                                        style={{ ...fieldInputStyle, flex: 1 }}
                                      />
                                      <select
                                        value={itemUnits[`${idx}-remaining`] || 'ml'}
                                        onChange={(e) => {
                                          const newUnit = e.target.value
                                          setItemUnits({ ...itemUnits, [`${idx}-remaining`]: newUnit })
                                        }}
                                        style={{ padding: '8px', borderRadius: '6px', border: '1px solid var(--border-strong)', fontSize: '12px' }}
                                      >
                                        <option value="ml">ml</option>
                                        <option value="L">L</option>
                                        <option value="oz">oz</option>
                                      </select>
                                    </div>
                                  </div>
                                </div>

                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                                  <div style={{ flex: '1 1 120px', minWidth: '120px' }}>
                                    <label style={fieldLabelStyle}>Quantity (bottles)</label>
                                    <input
                                      type="number"
                                      min="1"
                                      value={item.bottleCount || '1'}
                                      onChange={(e) => updateInventoryItem(idx, 'bottleCount', e.target.value)}
                                      style={fieldInputStyle}
                                    />
                                  </div>
                                  <div style={{ flex: '1 1 180px', minWidth: '160px' }}>
                                    <label style={fieldLabelStyle}>Barcode</label>
                                    <input
                                      type="text"
                                      inputMode="numeric"
                                      value={item.barcode || ''}
                                      onChange={(e) => updateInventoryItem(idx, 'barcode', e.target.value.replace(/\D/g, ''))}
                                      placeholder="UPC or EAN"
                                      style={fieldInputStyle}
                                    />
                                  </div>
                                </div>

                                <div>
                                  <label style={fieldLabelStyle}>Flavor Notes</label>
                                  <textarea
                                    value={item.flavorNotes}
                                    onChange={(e) => updateInventoryItem(idx, 'flavorNotes', e.target.value)}
                                    placeholder="Tasting notes, cocktail uses, etc."
                                    rows={3}
                                    style={{ ...fieldInputStyle, resize: 'vertical' }}
                                  />
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                  <button
                                    onClick={() => removeInventoryItem(idx)}
                                    style={{
                                      background: '#ef4444',
                                      color: 'white',
                                      border: 'none',
                                      padding: '8px 12px',
                                      borderRadius: '6px',
                                      cursor: 'pointer',
                                      fontSize: '14px'
                                    }}
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                <div style={{ fontWeight: 600, fontSize: isMobile ? '14px' : '15px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                                  {item.brand ? (
                                    <>
                                      <span>{item.brand}</span>
                                      <span style={{ opacity: 0.85 }}>{item.name || 'Unnamed Bottle'}</span>
                                    </>
                                  ) : (
                                    item.name || 'Unnamed Bottle'
                                  )}
                                  {shouldShowProgress(item.type) && (() => {
                                    const stockStatus = getStockLevel(
                                      parseFloat(item.amountRemaining) || 0,
                                      (parseFloat(item.bottleSizeMl) || 0) * parseBottleCount(item.bottleCount)
                                    )
                                    return (stockStatus.level === 'critical' || stockStatus.level === 'low') ? (
                                      <span style={{
                                        fontSize: '11px',
                                        padding: '2px 6px',
                                        borderRadius: '4px',
                                        background: stockStatus.color,
                                        color: 'white',
                                        marginLeft: '8px'
                                      }}>
                                        {stockStatus.label}
                                      </span>
                                    ) : null
                                  })()}
                                </div>
                                <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                                  {item.type || 'Type not set'}
                                </div>
                                <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                                  {item.proof ? `Proof: ${item.proof}` : 'Proof not set'}
                                </div>
                                <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                                  {item.bottleSizeMl ? `Bottle size: ${item.bottleSizeMl} ml` : 'Bottle size not set'}
                                </div>
                                <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                                  {item.amountRemaining
                                    ? `Remaining: ${item.amountRemaining} ml`
                                    : 'Amount remaining not set'}
                                </div>
                                {parseBottleCount(item.bottleCount) > 1 && (
                                  <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                                    Qty: {parseBottleCount(item.bottleCount)} bottles
                                  </div>
                                )}
                                {item.barcode && (
                                  <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                                    Barcode: {item.barcode}
                                  </div>
                                )}
                                {shouldShowProgress(item.type) && item.bottleSizeMl && item.amountRemaining && (
                                  <ProgressBar
                                    current={parseFloat(item.amountRemaining) || 0}
                                    total={(parseFloat(item.bottleSizeMl) || 0) * parseBottleCount(item.bottleCount)}
                                  />
                                )}
                                {item.flavorNotes && (
                                  <div style={{ fontSize: isMobile ? '12px' : '13px', color: 'var(--text-secondary)' }}>
                                    Notes: {item.flavorNotes}
                                  </div>
                                )}
                                {!editingInventory && (
                                  <>
                                    <div style={{
                                      display: 'flex',
                                      flexDirection: isMobile && window.innerWidth < 360 ? 'column' : 'row',
                                      gap: isMobile && window.innerWidth < 360 ? '6px' : '4px',
                                      marginTop: '8px',
                                      flexWrap: isMobile && window.innerWidth >= 360 ? 'wrap' : 'nowrap'
                                    }}>
                                      <button
                                        onClick={() => { hapticFeedback('light'); quickAdjust(idx, 1); }}
                                        style={{
                                          fontSize: isMobile ? '13px' : '12px',
                                          padding: isMobile && window.innerWidth < 360 ? '10px 16px' : (isMobile ? '10px 10px' : '8px 12px'),
                                          minHeight: '44px',
                                          flex: isMobile && window.innerWidth < 360 ? '1' : 'initial',
                                          width: isMobile && window.innerWidth < 360 ? '100%' : 'auto',
                                          background: '#3b82f6',
                                          color: 'white',
                                          border: 'none',
                                          borderRadius: '4px',
                                          cursor: 'pointer',
                                          fontWeight: '500'
                                        }}
                                        title="Remove 1 oz"
                                      >
                                        -1 oz
                                      </button>
                                      <button
                                        onClick={() => { hapticFeedback('light'); quickAdjust(idx, 1.5); }}
                                        style={{
                                          fontSize: isMobile ? '13px' : '12px',
                                          padding: isMobile && window.innerWidth < 360 ? '10px 16px' : (isMobile ? '10px 10px' : '8px 12px'),
                                          minHeight: '44px',
                                          flex: isMobile && window.innerWidth < 360 ? '1' : 'initial',
                                          width: isMobile && window.innerWidth < 360 ? '100%' : 'auto',
                                          background: '#3b82f6',
                                          color: 'white',
                                          border: 'none',
                                          borderRadius: '4px',
                                          cursor: 'pointer',
                                          fontWeight: '500'
                                        }}
                                        title="Remove 1 shot (1.5 oz)"
                                      >
                                        -Shot
                                      </button>
                                      <button
                                        onClick={() => { hapticFeedback('light'); quickAdjust(idx, 2); }}
                                        style={{
                                          fontSize: isMobile ? '13px' : '12px',
                                          padding: isMobile && window.innerWidth < 360 ? '10px 16px' : (isMobile ? '10px 10px' : '8px 12px'),
                                          minHeight: '44px',
                                          flex: isMobile && window.innerWidth < 360 ? '1' : 'initial',
                                          width: isMobile && window.innerWidth < 360 ? '100%' : 'auto',
                                          background: '#3b82f6',
                                          color: 'white',
                                          border: 'none',
                                          borderRadius: '4px',
                                          cursor: 'pointer',
                                          fontWeight: '500'
                                        }}
                                        title="Remove 2 oz"
                                      >
                                        -2 oz
                                      </button>
                                    </div>
                                    {shouldShowProgress(item.type) && (() => {
                                      const stockStatus = getStockLevel(
                                        parseFloat(item.amountRemaining) || 0,
                                        (parseFloat(item.bottleSizeMl) || 0) * parseBottleCount(item.bottleCount)
                                      )
                                      return (stockStatus.level === 'critical' || stockStatus.level === 'low') && (
                                        <button
                                          onClick={() => { hapticFeedback('light'); addToShoppingList(item); }}
                                          style={{
                                            fontSize: isMobile ? '12px' : '13px',
                                            padding: isMobile ? '12px 16px' : '8px 12px',
                                            minHeight: '44px',
                                            background: '#10b981',
                                            color: 'white',
                                            border: 'none',
                                            borderRadius: '4px',
                                            cursor: 'pointer',
                                            marginTop: '4px',
                                            width: isMobile ? '100%' : 'auto'
                                          }}
                                        >
                                          📝 Add to Shopping List
                                        </button>
                                      )
                                    })()}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                          </div>
                        )
                      })}
                    </>
                  )
                })()}

                {editingInventory && (
                  <button
                    onClick={() => openAddItemModal()}
                    style={{
                      width: '100%',
                      background: 'var(--surface-hover)',
                      color: 'var(--accent)',
                      border: '2px dashed var(--border-strong)',
                      padding: '12px',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      marginTop: '8px',
                      fontSize: '14px',
                      fontWeight: '600'
                    }}
                  >
                    + Add Item
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {currentView === 'recipes' && (
        // Recipes View
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '16px',
            background: 'var(--bg)'
          }}
        >
          <div style={{
            background: 'var(--surface)',
            borderRadius: '12px',
            padding: '20px',
            boxShadow: 'var(--shadow)'
          }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '20px'
            }}>
              <h2 style={{ margin: 0, fontSize: '20px' }}>Custom Recipes & Favorites</h2>
              {!creatingRecipe && !editingRecipe && (
                <button
                  onClick={() => setCreatingRecipe(true)}
                  style={{
                    background: '#667eea',
                    color: 'white',
                    border: 'none',
                    padding: '8px 16px',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    fontSize: '14px'
                  }}
                >
                  + New Recipe
                </button>
              )}
            </div>

            {creatingRecipe || editingRecipe ? (
              <RecipeBuilder
                recipe={editingRecipe}
                inventory={inventory}
                onSave={saveRecipe}
                onCancel={() => {
                  setCreatingRecipe(false)
                  setEditingRecipe(null)
                }}
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {customRecipes.length === 0 ? (
                  <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '40px 0' }}>
                    <p>No recipes yet!</p>
                    <p style={{ fontSize: '14px', marginTop: '8px' }}>Create your first custom recipe to get started.</p>
                  </div>
                ) : (
                  customRecipes.map(recipe => (
                    <RecipeCard
                      key={`${recipe.id}-${inventory.length}`}
                      recipe={recipe}
                      inventory={inventory}
                      onEdit={setEditingRecipe}
                      onDelete={deleteRecipe}
                      onMake={makeRecipe}
                      onAddToShoppingList={addToShoppingList}
                    />
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* #9: Floating Action Button (FAB) */}
      {isMobile && !fabMenuOpen && (
        <button
          onClick={() => {
            hapticFeedback('medium')
            setFabMenuOpen(true)
          }}
          style={{
            position: 'fixed',
            bottom: 'calc(96px + env(safe-area-inset-bottom))',
            right: '24px',
            width: '56px',
            height: '56px',
            borderRadius: '50%',
            background: 'var(--header-gradient)',
            color: 'white',
            border: 'none',
            fontSize: '24px',
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(102, 126, 234, 0.4)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transition: 'transform 0.2s ease',
            transform: fabMenuOpen ? 'rotate(45deg)' : 'rotate(0deg)'
          }}
        >
          +
        </button>
      )}

      {/* #9: FAB Quick Action Menu */}
      {isMobile && fabMenuOpen && (
        <>
          {/* Backdrop */}
          <div
            onClick={() => {
              hapticFeedback('light')
              setFabMenuOpen(false)
            }}
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: 'rgba(0, 0, 0, 0.5)',
              zIndex: 999,
              animation: 'fadeIn 0.2s ease'
            }}
          />

          {/* Action buttons */}
          <div style={{
            position: 'fixed',
            bottom: 'calc(96px + env(safe-area-inset-bottom))',
            right: '24px',
            zIndex: 1001,
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            alignItems: 'flex-end'
          }}>
            <button
              onClick={() => {
                hapticFeedback('light')
                setFabMenuOpen(false)
                setCurrentView('inventory')
                openScanner()
              }}
              style={{
                padding: '12px 20px',
                background: '#0ea5e9',
                color: 'white',
                border: 'none',
                borderRadius: '24px',
                fontSize: '14px',
                fontWeight: '600',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(14, 165, 233, 0.3)',
                minHeight: '44px',
                whiteSpace: 'nowrap',
                animation: 'slideUp 0.15s ease'
              }}
            >
              Scan bottle
            </button>
            <button
              onClick={() => {
                hapticFeedback('light')
                setFabMenuOpen(false)
                openAddItemModal()
              }}
              style={{
                padding: '12px 20px',
                background: '#10b981',
                color: 'white',
                border: 'none',
                borderRadius: '24px',
                fontSize: '14px',
                fontWeight: '600',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(16, 185, 129, 0.3)',
                minHeight: '44px',
                whiteSpace: 'nowrap',
                animation: 'slideUp 0.2s ease'
              }}
            >
              📦 Add Inventory
            </button>
            <button
              onClick={() => {
                hapticFeedback('light')
                setFabMenuOpen(false)
                setCurrentView('chat')
                setInput('What cocktail can I make?')
              }}
              style={{
                padding: '12px 20px',
                background: '#3b82f6',
                color: 'white',
                border: 'none',
                borderRadius: '24px',
                fontSize: '14px',
                fontWeight: '600',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(59, 130, 246, 0.3)',
                minHeight: '44px',
                whiteSpace: 'nowrap',
                animation: 'slideUp 0.25s ease'
              }}
            >
              🍹 Ask for Cocktail
            </button>
            <button
              onClick={() => {
                hapticFeedback('medium')
                setFabMenuOpen(false)
              }}
              style={{
                width: '56px',
                height: '56px',
                borderRadius: '50%',
                background: 'var(--header-gradient)',
                color: 'white',
                border: 'none',
                fontSize: '24px',
                cursor: 'pointer',
                boxShadow: '0 4px 12px rgba(102, 126, 234, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transform: 'rotate(45deg)',
                animation: 'slideUp 0.3s ease'
              }}
            >
              +
            </button>
          </div>
        </>
      )}

      {/* Menu Editor View */}
      {currentView === 'menu' && (
        <div style={{ flex: 1, overflow: 'auto', background: 'var(--bg)', color: 'var(--text)', minHeight: 0, paddingBottom: '80px' }}>
          <MenuEditor
            inventory={inventory}
            customRecipes={customRecipes}
            onClose={() => setCurrentView('chat')}
          />
        </div>
      )}

      {/* Add Inventory Modal */}
      <AddInventoryModal
        isOpen={addItemModalOpen}
        onClose={closeAddItemModal}
        item={modalItem}
        onUpdateItem={updateModalItem}
        onSaveAndAddAnother={saveAndAddAnother}
        onSaveAndClose={saveAndClose}
        bottleUnit={modalBottleUnit}
        remainingUnit={modalRemainingUnit}
        onBottleUnitChange={setModalBottleUnit}
        onRemainingUnitChange={setModalRemainingUnit}
        isMobile={isMobile}
        isGenerating={generatingNotes}
        lookupStatus={lookupStatus}
        lookupSource={lookupSource}
        shoppingMatches={shoppingMatches}
        selectedShoppingMatchIndices={selectedShoppingMatchIndices}
        onToggleShoppingMatch={toggleShoppingMatch}
      />

      <BarcodeScanner
        isOpen={scanOpen}
        streamPromise={scanStreamPromise}
        onRequestCamera={requestScanCamera}
        onDetected={handleScannedBarcode}
        onClose={closeScanner}
        isMobile={isMobile}
      />

      <ExistingBottleSheet
        item={scanMatch}
        onBump={bumpMatchedBottle}
        onClose={() => setScanMatch(null)}
        isMobile={isMobile}
      />

      {/* Bottom Tab Bar - Mobile Only */}
      <BottomTabBar
        currentView={currentView}
        setCurrentView={setCurrentView}
        inventoryCount={inventory.length}
        recipesCount={customRecipes.length}
        isMobile={isMobile}
        bottomOffset={bottomTabBarOffset}
      />
    </div>
  )
}

export default App
