import { describe, expect, it, vi } from 'vitest'
import { decodeBarcodeFromFile, startLiveDecode } from './barcodeDecode.js'

describe('startLiveDecode', () => {
  it('uses BarcodeDetector on the existing video element and never opens a second stream', async () => {
    const detect = vi.fn(async () => [{ rawValue: '012345678905' }])
    class FakeDetector {
      detect = detect
    }
    const video = { readyState: 2 }
    const onDetected = vi.fn()
    let stopped = false
    globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)

    await startLiveDecode(video, onDetected, () => stopped, { barcodeDetector: FakeDetector })
    await new Promise((resolve) => setTimeout(resolve, 10))
    stopped = true

    expect(detect).toHaveBeenCalledWith(video)
    expect(onDetected).toHaveBeenCalledWith('012345678905')
  })

  it('decodes canvas frames with ZXing and does not call getUserMedia', async () => {
    const decodeFromCanvas = vi.fn(() => ({ getText: () => '012345678905' }))
    const reset = vi.fn()
    const zxingModule = {
      BrowserMultiFormatReader: class {
        decodeFromCanvas = decodeFromCanvas
        reset = reset
      }
    }
    const video = { readyState: 2, videoWidth: 320, videoHeight: 240 }
    const ctx = { drawImage: vi.fn() }
    const originalDocument = globalThis.document
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx
      })
    }
    const onDetected = vi.fn()
    try {
      const stop = await startLiveDecode(video, onDetected, () => false, { zxingModule })
      expect(decodeFromCanvas).toHaveBeenCalled()
      expect(onDetected).toHaveBeenCalledWith('012345678905')
      stop()
      expect(reset).toHaveBeenCalled()
    } finally {
      globalThis.document = originalDocument
    }
  })
})

describe('decodeBarcodeFromFile', () => {
  it('reads a UPC from a still image with ZXing', async () => {
    const decodeFromImageUrl = vi.fn(async () => ({ getText: () => '012345678905' }))
    const zxingModule = {
      BrowserMultiFormatReader: class {
        decodeFromImageUrl = decodeFromImageUrl
      }
    }
    const originalCreate = globalThis.URL?.createObjectURL
    const originalRevoke = globalThis.URL?.revokeObjectURL
    globalThis.URL = {
      createObjectURL: () => 'blob:photo',
      revokeObjectURL: vi.fn()
    }
    try {
      const code = await decodeBarcodeFromFile({ name: 'bottle.jpg' }, { zxingModule })
      expect(code).toBe('012345678905')
      expect(decodeFromImageUrl).toHaveBeenCalledWith('blob:photo')
    } finally {
      if (originalCreate) {
        globalThis.URL.createObjectURL = originalCreate
        globalThis.URL.revokeObjectURL = originalRevoke
      }
    }
  })

  it('falls back to Html5Qrcode.scanFile when ZXing cannot read the photo', async () => {
    const zxingModule = {
      BrowserMultiFormatReader: class {
        decodeFromImageUrl = async () => {
          throw new Error('not found')
        }
      }
    }
    const scanFile = vi.fn(async () => '012345678905')
    const clear = vi.fn(async () => {})
    const html5QrcodeModule = {
      Html5Qrcode: class {
        constructor() {}
        scanFile = scanFile
        clear = clear
      }
    }
    globalThis.URL = {
      createObjectURL: () => 'blob:photo',
      revokeObjectURL: vi.fn()
    }
    const holder = { id: '', style: { cssText: '' }, remove: vi.fn() }
    globalThis.document = {
      createElement: () => holder,
      body: { appendChild: vi.fn() }
    }

    const code = await decodeBarcodeFromFile({ name: 'bottle.jpg' }, { zxingModule, html5QrcodeModule })
    expect(code).toBe('012345678905')
    expect(scanFile).toHaveBeenCalled()
  })
})
