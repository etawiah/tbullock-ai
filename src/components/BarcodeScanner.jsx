import React, { useLayoutEffect, useRef, useState } from 'react'
import { isPlausibleBarcode, normalizeBarcode, parseBottleCount } from '../../shared/barcode.js'
import {
  attachStreamToVideo,
  cameraErrorMessage,
  prepareVideoElement,
  requestCameraStream,
  stopStream
} from '../camera.js'
import { startHtml5QrcodeScanner, stopHtml5QrcodeScanner } from '../html5Scanner.js'

const SCANNER_PREVIEW_HEIGHT = 240

const fieldInputStyle = (isMobile) => ({
  padding: isMobile ? '12px 10px' : '10px 8px',
  minHeight: '48px',
  border: '1px solid var(--border-strong)',
  borderRadius: '6px',
  fontSize: isMobile ? '16px' : '14px',
  width: '100%',
  boxSizing: 'border-box',
  background: 'var(--input-bg)',
  color: 'var(--text)'
})

const primaryButtonStyle = (enabled, isMobile, color = '#667eea') => ({
  flex: 1,
  minHeight: '44px',
  padding: isMobile ? '12px' : '10px',
  background: enabled ? color : 'var(--disabled)',
  color: 'white',
  border: 'none',
  borderRadius: '8px',
  cursor: enabled ? 'pointer' : 'not-allowed',
  fontSize: isMobile ? '16px' : '14px',
  fontWeight: 600
})

function canUseBarcodeDetector() {
  return typeof window !== 'undefined' && typeof window.BarcodeDetector === 'function'
}

async function startNativeDecode(video, stream, onDetected, isStopped) {
  let detector
  try {
    detector = new window.BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128']
    })
  } catch {
    detector = new window.BarcodeDetector()
  }

  await attachStreamToVideo(video, stream)

  const tick = async () => {
    if (isStopped()) return
    try {
      if (video.readyState >= 2) {
        const barcodes = await detector.detect(video)
        const value = barcodes?.[0]?.rawValue
        if (value && isPlausibleBarcode(value)) {
          onDetected(normalizeBarcode(value))
          return
        }
      }
    } catch {
      // Frame not readable yet.
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

export default function BarcodeScanner({ isOpen, onDetected, onClose, isMobile }) {
  const videoRef = useRef(null)
  const fallbackIdRef = useRef(`barcode-reader-${Math.random().toString(36).slice(2)}`)
  const stoppedRef = useRef(false)
  const handledRef = useRef(false)
  const html5Ref = useRef(null)
  const nativeStreamRef = useRef(null)
  const startGenerationRef = useRef(0)
  const [manualCode, setManualCode] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('Starting camera…')
  const [busy, setBusy] = useState(false)
  const [engine, setEngine] = useState(() => (canUseBarcodeDetector() ? 'native' : 'html5'))

  const onDetectedRef = useRef(onDetected)
  onDetectedRef.current = onDetected

  const handleDetected = (code) => {
    if (handledRef.current) return
    handledRef.current = true
    stoppedRef.current = true
    onDetectedRef.current(code)
  }

  const releaseCamera = async () => {
    stopStream(nativeStreamRef.current)
    nativeStreamRef.current = null
    const video = videoRef.current
    if (video) video.srcObject = null
    const scanner = html5Ref.current
    html5Ref.current = null
    await stopHtml5QrcodeScanner(scanner)
  }

  useLayoutEffect(() => {
    if (!isOpen) return undefined

    stoppedRef.current = false
    handledRef.current = false
    setManualCode('')
    setError('')
    setStatus('Starting camera…')
    setEngine(canUseBarcodeDetector() ? 'native' : 'html5')

    const generation = ++startGenerationRef.current
    const isStopped = () => stoppedRef.current || generation !== startGenerationRef.current
    let cancelled = false

    const start = async () => {
      await releaseCamera()
      if (cancelled || isStopped()) return

      if (canUseBarcodeDetector() && videoRef.current) {
        try {
          const stream = await requestCameraStream()
          if (cancelled || isStopped()) {
            stopStream(stream)
            return
          }
          nativeStreamRef.current = stream
          await startNativeDecode(videoRef.current, stream, handleDetected, isStopped)
          if (!cancelled && !isStopped()) {
            setStatus('Point the camera at the barcode')
            setError('')
          }
          return
        } catch (err) {
          console.warn('Native barcode detector unavailable, trying html5-qrcode:', err)
          stopStream(nativeStreamRef.current)
          nativeStreamRef.current = null
          if (cancelled || isStopped()) return
          setEngine('html5')
        }
      }

      try {
        if (!cancelled) setStatus('Starting camera…')
        html5Ref.current = await startHtml5QrcodeScanner({
          elementId: fallbackIdRef.current,
          onDetected: handleDetected
        })
        if (!cancelled && !isStopped()) {
          setStatus('Point the camera at the barcode')
          setError('')
        }
      } catch (err) {
        console.error('Barcode scanner failed to start:', err)
        if (!cancelled && !isStopped()) {
          setStatus('')
          setError(cameraErrorMessage(err))
        }
      }
    }

    start()

    return () => {
      cancelled = true
      stoppedRef.current = true
      startGenerationRef.current += 1
      releaseCamera()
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

  const enableCamera = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    setStatus('Starting camera…')
    stoppedRef.current = false
    handledRef.current = false
    const generation = ++startGenerationRef.current
    const isStopped = () => stoppedRef.current || generation !== startGenerationRef.current
    try {
      await releaseCamera()
      if (isStopped()) return
      if (canUseBarcodeDetector() && videoRef.current) {
        try {
          const stream = await requestCameraStream()
          if (isStopped()) {
            stopStream(stream)
            return
          }
          nativeStreamRef.current = stream
          await startNativeDecode(videoRef.current, stream, handleDetected, isStopped)
          if (!isStopped()) {
            setEngine('native')
            setStatus('Point the camera at the barcode')
            setError('')
          }
          return
        } catch (err) {
          console.warn('Native barcode detector unavailable, trying html5-qrcode:', err)
          stopStream(nativeStreamRef.current)
          nativeStreamRef.current = null
          setEngine('html5')
        }
      } else {
        setEngine('html5')
      }
      html5Ref.current = await startHtml5QrcodeScanner({
        elementId: fallbackIdRef.current,
        onDetected: handleDetected
      })
      if (!isStopped()) {
        setStatus('Point the camera at the barcode')
        setError('')
      }
    } catch (err) {
      console.error('Barcode scanner failed to start:', err)
      if (!isStopped()) {
        setStatus('')
        setError(cameraErrorMessage(err))
      }
    } finally {
      setBusy(false)
    }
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
        zIndex: 10000
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        data-testid="barcode-scanner"
        style={{
          background: 'var(--surface)',
          color: 'var(--text)',
          borderRadius: isMobile ? '20px 20px 0 0' : '12px',
          padding: isMobile ? '20px' : '24px',
          paddingBottom: isMobile ? 'calc(20px + env(safe-area-inset-bottom))' : '24px',
          maxWidth: isMobile ? '100%' : '520px',
          width: '100%',
          maxHeight: '92dvh',
          overflowY: 'auto',
          margin: isMobile ? '0' : '16px auto',
          boxShadow: 'var(--shadow)',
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
            background: 'var(--overlay-btn-bg)',
            border: 'none',
            borderRadius: '50%',
            fontSize: '20px',
            cursor: 'pointer',
            color: 'var(--text)'
          }}
        >
          ✕
        </button>
        <h2 style={{ margin: '0 0 8px 0', fontSize: isMobile ? '20px' : '18px', paddingRight: '40px' }}>
          Scan bottle barcode
        </h2>
        <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: 'var(--text-muted)' }}>
          {status || 'Use the camera or type the numbers under the barcode.'}
        </p>

        <div
          data-testid="scanner-preview"
          style={{
            position: 'relative',
            width: '100%',
            height: SCANNER_PREVIEW_HEIGHT,
            minHeight: SCANNER_PREVIEW_HEIGHT,
            background: '#000',
            borderRadius: '12px',
            overflow: 'hidden',
            marginBottom: '16px'
          }}
        >
          <div
            id={fallbackIdRef.current}
            data-testid="html5-scanner"
            style={{
              position: 'relative',
              width: '100%',
              height: '100%',
              minHeight: SCANNER_PREVIEW_HEIGHT
            }}
          />
          {engine === 'native' && (
            <video
              ref={(node) => {
                videoRef.current = node
                if (node) prepareVideoElement(node)
              }}
              data-testid="native-scanner-video"
              playsInline
              muted
              autoPlay
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                background: '#000'
              }}
            />
          )}
        </div>

        {error && (
          <div
            role="alert"
            data-testid="scanner-error"
            style={{
              background: 'var(--error-bg)',
              color: 'var(--error-text)',
              border: '1px solid var(--error-border)',
              padding: '10px 12px',
              borderRadius: '8px',
              fontSize: '14px',
              marginBottom: '12px'
            }}
          >
            {error}
          </div>
        )}

        <button
          onClick={enableCamera}
          disabled={busy}
          data-testid="enable-camera"
          style={{
            ...primaryButtonStyle(!busy, isMobile, '#0ea5e9'),
            width: '100%',
            flex: 'none',
            marginBottom: '16px'
          }}
        >
          {busy ? 'Starting camera…' : 'Enable camera'}
        </button>

        <label style={{ display: 'block', marginBottom: '6px', fontSize: '14px', fontWeight: 600 }}>
          Or type the barcode
        </label>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            data-testid="manual-barcode"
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
            data-testid="lookup-barcode"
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
        zIndex: 10000
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--surface)',
          color: 'var(--text)',
          borderRadius: isMobile ? '20px 20px 0 0' : '12px',
          padding: isMobile ? '20px' : '24px',
          paddingBottom: isMobile ? 'calc(20px + env(safe-area-inset-bottom))' : '24px',
          maxWidth: isMobile ? '100%' : '500px',
          width: '100%',
          margin: isMobile ? '0' : '16px auto',
          boxShadow: 'var(--shadow)',
          animation: 'slideUp 0.3s ease',
          position: 'relative'
        }}
      >
        <h2 style={{ margin: '0 0 8px 0', fontSize: isMobile ? '20px' : '18px' }}>Already in inventory</h2>
        <p style={{ margin: '0 0 16px 0', color: 'var(--text-secondary)', fontSize: '15px' }}>
          <strong>{label}</strong> is already on the shelf.
        </p>
        <div style={{
          background: 'var(--surface-muted)',
          borderRadius: '8px',
          padding: '12px',
          marginBottom: '20px',
          fontSize: '14px',
          color: 'var(--text-secondary)',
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
