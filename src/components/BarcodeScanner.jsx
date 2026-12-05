import React, { useEffect, useRef, useState } from 'react'
import { isPlausibleBarcode, normalizeBarcode, parseBottleCount } from '../../shared/barcode.js'

const fieldInputStyle = (isMobile) => ({
  padding: isMobile ? '12px 10px' : '10px 8px',
  minHeight: '48px',
  border: '1px solid #d1d5db',
  borderRadius: '6px',
  fontSize: isMobile ? '16px' : '14px',
  width: '100%',
  boxSizing: 'border-box',
  background: 'white'
})

const primaryButtonStyle = (enabled, isMobile, color = '#667eea') => ({
  flex: 1,
  minHeight: '44px',
  padding: isMobile ? '12px' : '10px',
  background: enabled ? color : '#d1d5db',
  color: 'white',
  border: 'none',
  borderRadius: '8px',
  cursor: enabled ? 'pointer' : 'not-allowed',
  fontSize: isMobile ? '16px' : '14px',
  fontWeight: 600
})

async function detectWithNative(video, onDetected, isStopped) {
  if (typeof window === 'undefined' || typeof window.BarcodeDetector !== 'function') {
    return false
  }

  let detector
  try {
    detector = new window.BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128']
    })
  } catch {
    try {
      detector = new window.BarcodeDetector()
    } catch {
      return false
    }
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280 },
      height: { ideal: 720 }
    }
  })

  video.srcObject = stream
  video.setAttribute('playsinline', 'true')
  video.muted = true
  await video.play()

  const tick = async () => {
    if (isStopped()) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    try {
      if (video.readyState >= 2) {
        const barcodes = await detector.detect(video)
        const value = barcodes?.[0]?.rawValue
        if (value && isPlausibleBarcode(value)) {
          stream.getTracks().forEach((track) => track.stop())
          onDetected(normalizeBarcode(value))
          return
        }
      }
    } catch {
      // Keep scanning while the frame isn't readable yet.
    }
    requestAnimationFrame(tick)
  }

  requestAnimationFrame(tick)
  return true
}

async function detectWithZxing(elementId, onDetected, isStopped) {
  const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode')
  const scanner = new Html5Qrcode(elementId, { verbose: false })
  await scanner.start(
    { facingMode: 'environment' },
    {
      fps: 8,
      aspectRatio: 1.777,
      formatsToSupport: [
        Html5QrcodeSupportedFormats.EAN_13,
        Html5QrcodeSupportedFormats.EAN_8,
        Html5QrcodeSupportedFormats.UPC_A,
        Html5QrcodeSupportedFormats.UPC_E,
        Html5QrcodeSupportedFormats.CODE_128
      ]
    },
    (decodedText) => {
      if (isStopped()) return
      if (isPlausibleBarcode(decodedText)) {
        onDetected(normalizeBarcode(decodedText))
      }
    }
  )
  return scanner
}

export default function BarcodeScanner({ isOpen, onDetected, onClose, isMobile }) {
  const videoRef = useRef(null)
  const fallbackIdRef = useRef(`barcode-reader-${Math.random().toString(36).slice(2)}`)
  const stoppedRef = useRef(false)
  const zxingRef = useRef(null)
  const handledRef = useRef(false)
  const [manualCode, setManualCode] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('Starting camera…')

  const onDetectedRef = useRef(onDetected)
  onDetectedRef.current = onDetected

  const handleDetected = (code) => {
    if (handledRef.current) return
    handledRef.current = true
    stoppedRef.current = true
    onDetectedRef.current(code)
  }

  useEffect(() => {
    if (!isOpen) return undefined

    stoppedRef.current = false
    handledRef.current = false
    setError('')
    setManualCode('')
    setStatus('Starting camera…')

    const isStopped = () => stoppedRef.current
    let cancelled = false

    const start = async () => {
      let nativeStarted = false
      try {
        if (videoRef.current) {
          nativeStarted = await detectWithNative(videoRef.current, handleDetected, isStopped)
        }
      } catch (err) {
        console.warn('Native barcode detector unavailable:', err)
      }

      if (nativeStarted) {
        if (!cancelled) setStatus('Point the camera at the barcode')
        return
      }

      try {
        if (!cancelled) setStatus('Loading scanner…')
        zxingRef.current = await detectWithZxing(fallbackIdRef.current, handleDetected, isStopped)
        if (!cancelled) setStatus('Point the camera at the barcode')
      } catch (err) {
        console.error('Barcode scanner failed to start:', err)
        if (!cancelled) {
          setStatus('')
          setError('Camera unavailable. Type the barcode instead, or allow camera access and try again.')
        }
      }
    }

    start()

    return () => {
      cancelled = true
      stoppedRef.current = true
      const stream = videoRef.current?.srcObject
      if (stream && typeof stream.getTracks === 'function') {
        stream.getTracks().forEach((track) => track.stop())
      }
      if (videoRef.current) videoRef.current.srcObject = null
      const scanner = zxingRef.current
      zxingRef.current = null
      if (scanner) {
        scanner.stop().then(() => scanner.clear()).catch(() => {})
      }
    }
  }, [isOpen])

  if (!isOpen) return null

  const submitManual = () => {
    const code = normalizeBarcode(manualCode)
    if (!isPlausibleBarcode(code)) {
      setError('Enter a UPC or EAN barcode (numbers only).')
      return
    }
    handleDetected(code)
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
        background: 'rgba(0, 0, 0, 0.72)',
        display: 'flex',
        alignItems: 'flex-end',
        zIndex: 10000,
        animation: 'fadeIn 0.2s ease'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#111827',
          color: 'white',
          borderRadius: isMobile ? '20px 20px 0 0' : '12px',
          padding: isMobile ? '20px' : '24px',
          paddingBottom: isMobile ? 'calc(20px + env(safe-area-inset-bottom))' : '24px',
          maxWidth: isMobile ? '100%' : '520px',
          width: '100%',
          margin: isMobile ? '0' : '16px auto',
          boxShadow: '0 -10px 25px -5px rgba(0, 0, 0, 0.3)',
          animation: 'slideUp 0.3s ease',
          position: 'relative'
        }}
      >
        <button
          onClick={onClose}
          aria-label="Close scanner"
          style={{
            position: 'absolute',
            top: '12px',
            right: '12px',
            width: '44px',
            height: '44px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(255,255,255,0.12)',
            border: 'none',
            borderRadius: '50%',
            fontSize: '20px',
            cursor: 'pointer',
            color: 'white'
          }}
        >
          ✕
        </button>
        <h2 style={{ margin: '0 0 8px 0', fontSize: isMobile ? '20px' : '18px', paddingRight: '40px' }}>
          Scan bottle barcode
        </h2>
        <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: '#d1d5db' }}>
          {status || 'Use the camera or type the numbers under the barcode.'}
        </p>

        <div
          style={{
            position: 'relative',
            width: '100%',
            aspectRatio: '4 / 3',
            background: '#000',
            borderRadius: '12px',
            overflow: 'hidden',
            marginBottom: '16px'
          }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
          <div id={fallbackIdRef.current} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '10%',
              right: '10%',
              top: '38%',
              height: '24%',
              border: '2px solid rgba(102, 126, 234, 0.95)',
              borderRadius: '8px',
              pointerEvents: 'none',
              boxShadow: '0 0 0 9999px rgba(0,0,0,0.28)'
            }}
          />
        </div>

        {error && (
          <div style={{
            background: 'rgba(239, 68, 68, 0.18)',
            color: '#fecaca',
            padding: '10px 12px',
            borderRadius: '8px',
            fontSize: '14px',
            marginBottom: '12px'
          }}>
            {error}
          </div>
        )}

        <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: 600 }}>
          Or type the barcode
        </label>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submitManual()
              }
            }}
            placeholder="UPC or EAN"
            style={fieldInputStyle(isMobile)}
          />
          <button
            onClick={submitManual}
            style={{ ...primaryButtonStyle(true, isMobile, '#10b981'), flex: '0 0 auto', minWidth: '88px' }}
          >
            Look up
          </button>
        </div>
        <button
          onClick={onClose}
          style={{ ...primaryButtonStyle(true, isMobile, '#6b7280'), width: '100%', flex: 'none' }}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

export function ExistingBottleSheet({ item, onBump, onClose, isMobile }) {
  if (!item) return null
  const count = parseBottleCount(item.bottleCount)
  const size = item.bottleSizeMl ? `${item.bottleSizeMl} ml` : 'unknown size'
  const remaining = item.amountRemaining ? `${item.amountRemaining} ml left` : 'remaining unknown'
  const label = [item.brand, item.name].filter(Boolean).join(' ') || 'This bottle'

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
        zIndex: 10000,
        animation: 'fadeIn 0.2s ease'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'white',
          borderRadius: isMobile ? '20px 20px 0 0' : '12px',
          padding: isMobile ? '20px' : '24px',
          paddingBottom: isMobile ? 'calc(20px + env(safe-area-inset-bottom))' : '24px',
          maxWidth: isMobile ? '100%' : '500px',
          width: '100%',
          margin: isMobile ? '0' : '16px auto',
          boxShadow: '0 -10px 25px -5px rgba(0, 0, 0, 0.1)',
          animation: 'slideUp 0.3s ease'
        }}
      >
        <h2 style={{ margin: '0 0 8px 0', fontSize: isMobile ? '20px' : '18px' }}>Already in inventory</h2>
        <p style={{ margin: '0 0 16px 0', color: '#4b5563', fontSize: '15px' }}>
          <strong>{label}</strong> is already on the shelf.
        </p>
        <div style={{
          background: '#f9fafb',
          borderRadius: '8px',
          padding: '12px',
          marginBottom: '20px',
          fontSize: '14px',
          color: '#374151',
          display: 'flex',
          flexDirection: 'column',
          gap: '4px'
        }}>
          <div>Quantity: {count} bottle{count === 1 ? '' : 's'}</div>
          <div>Bottle size: {size}</div>
          <div>{remaining}</div>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            onClick={onBump}
            style={primaryButtonStyle(true, isMobile, '#10b981')}
          >
            Add another bottle
          </button>
          <button
            onClick={onClose}
            style={{ ...primaryButtonStyle(true, isMobile, '#6b7280'), flex: '0 0 auto' }}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
