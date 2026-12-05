import { isPlausibleBarcode, normalizeBarcode } from '../shared/barcode.js'
import { normalizeCameraError, prepareVideoElement } from './camera.js'

export const SCANNER_MIN_WIDTH = 280
export const SCANNER_MIN_HEIGHT = 210

/** html5-qrcode applyConstraints({aspectRatio}) can black the Firefox preview. */
export const HTML5_CAMERA_SCAN_CONFIG = {
  fps: 8
}

/** Prefer a rear/environment camera on Firefox Android when facingMode fails. */
export function pickRearCamera(cameras = []) {
  if (!cameras.length) return null
  const rear = cameras.find((camera) => /back|rear|environment|facing back/i.test(camera.label || ''))
  if (rear) return rear
  if (cameras.length > 1) return cameras[cameras.length - 1]
  return cameras[0]
}

export function sizeScannerElement(el, { minWidth = SCANNER_MIN_WIDTH, minHeight = SCANNER_MIN_HEIGHT } = {}) {
  if (!el) {
    const error = new Error('Scanner preview is not in the page.')
    error.name = 'NotFoundError'
    throw error
  }

  const width = Math.max(el.offsetWidth || 0, el.clientWidth || 0, minWidth)
  const height = Math.max(el.offsetHeight || 0, el.clientHeight || 0, minHeight)
  el.style.boxSizing = 'border-box'
  el.style.position = 'relative'
  el.style.display = 'block'
  el.style.width = `${width}px`
  el.style.height = `${height}px`
  el.style.minWidth = `${width}px`
  el.style.minHeight = `${height}px`
  return { width, height }
}

export async function waitForScannerLayout(el, {
  timeoutMs = 1500,
  minWidth = 100,
  minHeight = 100
} = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const width = el?.offsetWidth || el?.clientWidth || 0
    const height = el?.offsetHeight || el?.clientHeight || 0
    if (width >= minWidth && height >= minHeight) {
      return sizeScannerElement(el, { minWidth: width, minHeight: height })
    }
    await new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => resolve())
      } else {
        setTimeout(resolve, 16)
      }
    })
  }
  return sizeScannerElement(el, { minWidth: SCANNER_MIN_WIDTH, minHeight: SCANNER_MIN_HEIGHT })
}

export async function patchHtml5Video(video) {
  if (!video) {
    const error = new Error('html5-qrcode started without a video element.')
    error.name = 'InvalidStateError'
    throw error
  }
  prepareVideoElement(video)
  video.style.width = '100%'
  video.style.height = '100%'
  video.style.objectFit = 'cover'
  video.style.background = '#000'
  try {
    await video.play()
  } catch (err) {
    if (err?.name === 'AbortError') return video
    throw err
  }
  return video
}

export async function stopHtml5QrcodeScanner(scanner) {
  if (!scanner) return
  try {
    if (scanner.isScanning) {
      await scanner.stop()
    }
  } catch {
    try {
      await scanner.stop()
    } catch {
      // Already stopped.
    }
  }
  try {
    await scanner.clear()
  } catch {
    // Container already gone.
  }
}

export async function startHtml5QrcodeScanner({
  elementId,
  onDetected,
  html5QrcodeModule,
  waitForLayout = waitForScannerLayout
}) {
  const mod = html5QrcodeModule || await import('html5-qrcode')
  const { Html5Qrcode, Html5QrcodeSupportedFormats } = mod
  const el = typeof document !== 'undefined' ? document.getElementById(elementId) : null
  if (!el) {
    const error = new Error('Scanner preview is not in the page.')
    error.name = 'NotFoundError'
    throw error
  }

  await waitForLayout(el)
  const box = sizeScannerElement(el)
  if (box.width < 50 || box.height < 50) {
    const error = new Error('Scanner preview has no width or height.')
    error.name = 'InvalidStateError'
    throw error
  }

  const scannerOptions = {
    verbose: false,
    formatsToSupport: [
      Html5QrcodeSupportedFormats.EAN_13,
      Html5QrcodeSupportedFormats.EAN_8,
      Html5QrcodeSupportedFormats.UPC_A,
      Html5QrcodeSupportedFormats.UPC_E,
      Html5QrcodeSupportedFormats.CODE_128
    ]
  }
  const makeScanner = () => new Html5Qrcode(elementId, scannerOptions)
  const onScanSuccess = (decodedText) => {
    if (isPlausibleBarcode(decodedText)) onDetected(normalizeBarcode(decodedText))
  }

  let scanner = makeScanner()
  try {
    await scanner.start({ facingMode: 'environment' }, HTML5_CAMERA_SCAN_CONFIG, onScanSuccess)
  } catch (firstErr) {
    const normalized = normalizeCameraError(firstErr)
    const retryable = normalized.name === 'OverconstrainedError'
      || normalized.name === 'ConstraintNotSatisfiedError'
      || normalized.name === 'NotFoundError'
      || /Overconstrained|NotFound|no camera/i.test(normalized.message || '')
    if (!retryable) throw normalized

    await stopHtml5QrcodeScanner(scanner)
    sizeScannerElement(el)
    let cameras = []
    try {
      cameras = await Html5Qrcode.getCameras()
    } catch {
      throw normalized
    }
    const rear = pickRearCamera(cameras)
    if (!rear) throw normalized
    scanner = makeScanner()
    try {
      await scanner.start(rear.id, HTML5_CAMERA_SCAN_CONFIG, onScanSuccess)
    } catch (secondErr) {
      throw normalizeCameraError(secondErr)
    }
  }

  const video = el.querySelector('video')
  await patchHtml5Video(video)
  return scanner
}
