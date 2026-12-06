import React, { useEffect, useRef, useState } from 'react'
import { isPlausibleBarcode, normalizeBarcode, parseBottleCount } from '../../shared/barcode.js'
import { decodeBarcodeFromFile, startLiveDecode } from '../barcodeDecode.js'
import {
  attachStreamToVideo,
  cameraErrorMessage,
  prepareVideoElement,
  stopStream,
  withTimeout
} from '../camera.js'
import { shouldShowEnableCamera } from '../scannerUi.js'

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

export default function BarcodeScanner({
  isOpen,
  streamPromise,
  onRequestCamera,
  onDetected,
  onClose,
  isMobile
}) {
  const videoRef = useRef(null)
  const stoppedRef = useRef(false)
  const handledRef = useRef(false)
  const heldStreamRef = useRef(null)
  const stopDecodeRef = useRef(null)
  const startGenerationRef = useRef(0)
  const [manualCode, setManualCode] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('Starting camera…')
  const [stage, setStage] = useState('')
  const [busy, setBusy] = useState(false)
  const [liveFailed, setLiveFailed] = useState(false)
  const [cameraLive, setCameraLive] = useState(false)
  const [starting, setStarting] = useState(() => Boolean(streamPromise))
  const [decodingPhoto, setDecodingPhoto] = useState(false)

  const onDetectedRef = useRef(onDetected)
  onDetectedRef.current = onDetected

  const handleDetected = (code) => {
    if (handledRef.current) return
    handledRef.current = true
    stoppedRef.current = true
    onDetectedRef.current(code)
  }

  const releaseCamera = () => {
    if (stopDecodeRef.current) {
      stopDecodeRef.current()
      stopDecodeRef.current = null
    }
    stopStream(heldStreamRef.current)
    heldStreamRef.current = null
    const video = videoRef.current
    if (video) video.srcObject = null
  }

  useEffect(() => {
    if (!isOpen) return undefined

    stoppedRef.current = false
    handledRef.current = false
    setManualCode('')
    setError('')
    setLiveFailed(false)
    setBusy(false)
    setCameraLive(false)
    setStarting(Boolean(streamPromise))
    setStage(streamPromise ? 'permission/getUserMedia' : '')
    setStatus(streamPromise ? 'Starting camera…' : 'Take a photo of the barcode, or type it.')

    const generation = ++startGenerationRef.current
    const isStopped = () => stoppedRef.current || generation !== startGenerationRef.current
    let cancelled = false

    const fail = (err) => {
      if (cancelled || isStopped()) return
      console.error('Barcode scanner failed to start:', err)
      releaseCamera()
      setCameraLive(false)
      setStarting(false)
      setLiveFailed(true)
      setBusy(false)
      setStage('')
      setStatus('')
      setError(cameraErrorMessage(err))
    }

    const start = async () => {
      releaseCamera()
      if (cancelled || isStopped()) return
      if (!streamPromise) {
        setStarting(false)
        setCameraLive(false)
        setLiveFailed(true)
        return
      }

      try {
        setStage('permission/getUserMedia')
        setStatus('Starting camera… (waiting on permission/getUserMedia)')
        const stream = await withTimeout(streamPromise, 'permission/getUserMedia')
        if (cancelled || isStopped()) {
          stopStream(stream)
          return
        }
        heldStreamRef.current = stream

        const video = videoRef.current
        if (!video) {
          throw new Error('Camera preview is not in the page.')
        }

        setStage('video.play')
        setStatus('Starting camera… (waiting on video.play)')
        await attachStreamToVideo(video, stream)
        if (cancelled || isStopped()) return

        setStage('barcode decoder')
        setStatus('Starting camera… (waiting on barcode decoder)')
        stopDecodeRef.current = await withTimeout(
          startLiveDecode(video, handleDetected, isStopped),
          'barcode decoder'
        )
        if (cancelled || isStopped()) return
        setStage('')
        setStatus('Point the camera at the barcode')
        setError('')
        setLiveFailed(false)
        setBusy(false)
        setStarting(false)
        setCameraLive(true)
      } catch (err) {
        fail(err)
      }
    }

    start()

    return () => {
      cancelled = true
      stoppedRef.current = true
      startGenerationRef.current += 1
      releaseCamera()
      setCameraLive(false)
      setStarting(false)
    }
  }, [isOpen, streamPromise])

  if (!isOpen) return null

  const submitManual = () => {
    const code = normalizeBarcode(manualCode)
    if (!isPlausibleBarcode(code)) {
      setError('Enter a UPC or EAN barcode (numbers only).')
      return
    }
    handleDetected(code)
  }

  const enableCamera = () => {
    if (typeof onRequestCamera !== 'function' || busy) return
    setBusy(true)
    setError('')
    setLiveFailed(false)
    setCameraLive(false)
    setStarting(true)
    setStatus('Starting camera…')
    try {
      onRequestCamera()
    } catch (err) {
      setBusy(false)
      setStarting(false)
      setCameraLive(false)
      setLiveFailed(true)
      setError(cameraErrorMessage(err))
    }
  }

  const onPhoto = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setDecodingPhoto(true)
    setError('')
    setStatus('Reading barcode from photo…')
    try {
      const code = await decodeBarcodeFromFile(file)
      handleDetected(code)
    } catch (err) {
      setStatus('')
      setLiveFailed(true)
      setError(err?.message || 'Could not read a barcode from that photo. Try again, or type the numbers.')
    } finally {
      setDecodingPhoto(false)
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
        <p
          data-testid="scanner-status"
          style={{ margin: '0 0 16px 0', fontSize: '14px', color: 'var(--text-muted)' }}
        >
          {status || 'Use the camera, take a photo, or type the numbers under the barcode.'}
        </p>
        {stage ? (
          <p data-testid="scanner-stage" style={{ margin: '-8px 0 16px 0', fontSize: '12px', color: 'var(--text-muted)' }}>
            Stage: {stage}
          </p>
        ) : null}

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
          <video
            ref={(node) => {
              videoRef.current = node
              if (node) prepareVideoElement(node)
            }}
            data-testid="scanner-video"
            playsInline
            muted
            autoPlay
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              background: '#000'
            }}
          />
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

        <label
          data-testid="take-photo"
          style={{
            ...primaryButtonStyle(true, isMobile, liveFailed ? '#f59e0b' : '#d97706'),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            flex: 'none',
            marginBottom: '12px',
            position: 'relative',
            overflow: 'hidden'
          }}
        >
          {decodingPhoto ? 'Reading photo…' : 'Take a photo of the barcode'}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            data-testid="take-photo-input"
            onChange={onPhoto}
            style={{
              position: 'absolute',
              inset: 0,
              opacity: 0,
              cursor: 'pointer',
              width: '100%',
              height: '100%'
            }}
          />
        </label>

        {shouldShowEnableCamera({ cameraLive, starting, liveFailed }) && (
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
        )}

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
