import { isPlausibleBarcode, normalizeBarcode } from '../shared/barcode.js'
import { withTimeout } from './camera.js'

function textFromZxingResult(result) {
  if (!result) return ''
  if (typeof result.getText === 'function') return result.getText()
  return String(result.text || result || '')
}

export async function startLiveDecode(video, onDetected, isStopped, { zxingModule, barcodeDetector } = {}) {
  const Detector = barcodeDetector || (typeof window !== 'undefined' ? window.BarcodeDetector : undefined)
  if (typeof Detector === 'function') {
    let detector
    try {
      detector = new Detector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] })
    } catch {
      detector = new Detector()
    }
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
    return () => {}
  }

  const mod = zxingModule || await import('@zxing/browser')
  const { BrowserMultiFormatReader } = mod
  const reader = new BrowserMultiFormatReader()
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null
  let timer

  const tick = () => {
    if (isStopped()) return
    try {
      if (video.readyState >= 2 && canvas && video.videoWidth > 0) {
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(video, 0, 0)
        const result = reader.decodeFromCanvas(canvas)
        const text = textFromZxingResult(result)
        if (isPlausibleBarcode(text)) {
          onDetected(normalizeBarcode(text))
          return
        }
      }
    } catch {
      // No barcode in this frame.
    }
    timer = setTimeout(tick, 200)
  }
  tick()
  return () => {
    clearTimeout(timer)
    try {
      reader.reset()
    } catch {
      // Reader already released.
    }
  }
}

export async function decodeBarcodeFromFile(file, { zxingModule, html5QrcodeModule } = {}) {
  if (!file) {
    throw new Error('Choose a photo of the barcode.')
  }

  const tryZxing = async () => {
    const mod = zxingModule || await import('@zxing/browser')
    const { BrowserMultiFormatReader } = mod
    const reader = new BrowserMultiFormatReader()
    const url = URL.createObjectURL(file)
    try {
      const result = await withTimeout(reader.decodeFromImageUrl(url), 'photo decode', 15000)
      const text = textFromZxingResult(result)
      if (!isPlausibleBarcode(text)) {
        throw new Error('No barcode found in that photo.')
      }
      return normalizeBarcode(text)
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  const tryHtml5 = async () => {
    const mod = html5QrcodeModule || await import('html5-qrcode')
    const { Html5Qrcode } = mod
    const elementId = `barcode-file-${Math.random().toString(36).slice(2)}`
    const holder = document.createElement('div')
    holder.id = elementId
    holder.style.cssText = 'width:1px;height:1px;overflow:hidden;position:absolute;left:-9999px'
    document.body.appendChild(holder)
    const scanner = new Html5Qrcode(elementId, { verbose: false })
    try {
      const text = await withTimeout(scanner.scanFile(file, false), 'photo decode', 15000)
      if (!isPlausibleBarcode(text)) {
        throw new Error('No barcode found in that photo.')
      }
      return normalizeBarcode(text)
    } finally {
      try {
        await scanner.clear()
      } catch {
        // Ignore.
      }
      holder.remove()
    }
  }

  try {
    return await tryZxing()
  } catch (zxingErr) {
    try {
      return await tryHtml5()
    } catch {
      throw zxingErr
    }
  }
}
