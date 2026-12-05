import { afterEach, describe, expect, it, vi } from 'vitest'
import { HTML5_CAMERA_SCAN_CONFIG, pickRearCamera, sizeScannerElement, startHtml5QrcodeScanner } from './html5Scanner.js'

function fakeElement({ width = 320, height = 240, video } = {}) {
  const style = {}
  const el = {
    offsetWidth: width,
    offsetHeight: height,
    clientWidth: width,
    clientHeight: height,
    style,
    querySelector(selector) {
      return selector === 'video' ? video : null
    }
  }
  return el
}

describe('HTML5_CAMERA_SCAN_CONFIG', () => {
  it('does not request aspectRatio (html5-qrcode applyConstraints blacks Firefox)', () => {
    expect(HTML5_CAMERA_SCAN_CONFIG).toEqual({ fps: 8 })
    expect('aspectRatio' in HTML5_CAMERA_SCAN_CONFIG).toBe(false)
  })
})

describe('pickRearCamera', () => {
  it('prefers a rear-facing camera label on Firefox Android', () => {
    expect(pickRearCamera([
      { id: 'front', label: 'camera2 1, facing front' },
      { id: 'back', label: 'camera2 0, facing back' }
    ])).toEqual({ id: 'back', label: 'camera2 0, facing back' })
  })

  it('uses the last camera when labels are missing (Android often lists rear last)', () => {
    expect(pickRearCamera([{ id: 'a' }, { id: 'b' }])).toEqual({ id: 'b' })
  })
})

describe('sizeScannerElement', () => {
  it('writes real pixel width and height so html5-qrcode does not start at 0', () => {
    const el = fakeElement({ width: 0, height: 0 })
    const box = sizeScannerElement(el)
    expect(box.width).toBeGreaterThanOrEqual(280)
    expect(box.height).toBeGreaterThanOrEqual(210)
    expect(el.style.width).toBe(`${box.width}px`)
    expect(el.style.height).toBe(`${box.height}px`)
    expect(el.style.position).toBe('relative')
  })
})

describe('startHtml5QrcodeScanner', () => {
  const originalGetElementById = globalThis.document?.getElementById

  afterEach(() => {
    if (typeof document === 'undefined') {
      globalThis.document = undefined
    } else if (originalGetElementById) {
      document.getElementById = originalGetElementById
    }
  })

  it('starts with facingMode environment, no aspectRatio, then patches playsinline video', async () => {
    const video = {
      style: {},
      playsInline: false,
      muted: false,
      autoplay: false,
      controls: true,
      setAttribute: vi.fn(),
      play: vi.fn(async () => {})
    }
    const el = fakeElement({ video })
    globalThis.document = { getElementById: () => el, querySelector: () => video }

    const starts = []
    const Html5Qrcode = class {
      static getCameras = vi.fn()
      isScanning = false
      start(camera, config) {
        starts.push({ camera, config })
        return Promise.resolve()
      }
      stop() { return Promise.resolve() }
      clear() { return Promise.resolve() }
    }
    const Html5QrcodeSupportedFormats = {
      EAN_13: 1, EAN_8: 2, UPC_A: 3, UPC_E: 4, CODE_128: 5
    }

    await startHtml5QrcodeScanner({
      elementId: 'reader',
      onDetected: () => {},
      html5QrcodeModule: { Html5Qrcode, Html5QrcodeSupportedFormats },
      waitForLayout: async (node) => sizeScannerElement(node)
    })

    expect(starts).toEqual([{ camera: { facingMode: 'environment' }, config: HTML5_CAMERA_SCAN_CONFIG }])
    expect(HTML5_CAMERA_SCAN_CONFIG.aspectRatio).toBeUndefined()
    expect(video.muted).toBe(true)
    expect(video.playsInline).toBe(true)
    expect(video.setAttribute).toHaveBeenCalledWith('playsinline', 'true')
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(Html5Qrcode.getCameras).not.toHaveBeenCalled()
  })

  it('falls back to the first camera from getCameras when environment facingMode fails', async () => {
    const video = {
      style: {},
      setAttribute: vi.fn(),
      play: vi.fn(async () => {})
    }
    const el = fakeElement({ video })
    globalThis.document = { getElementById: () => el }

    const starts = []
    const Html5Qrcode = class {
      static getCameras = vi.fn(async () => [{ id: 'cam-0', label: 'Fake Camera' }])
      isScanning = false
      start(camera, config) {
        starts.push({ camera, config })
        if (camera?.facingMode === 'environment') {
          const err = new Error('OverconstrainedError')
          err.name = 'OverconstrainedError'
          return Promise.reject(err)
        }
        return Promise.resolve()
      }
      stop() { return Promise.resolve() }
      clear() { return Promise.resolve() }
    }

    await startHtml5QrcodeScanner({
      elementId: 'reader',
      onDetected: () => {},
      html5QrcodeModule: {
        Html5Qrcode,
        Html5QrcodeSupportedFormats: { EAN_13: 1, EAN_8: 2, UPC_A: 3, UPC_E: 4, CODE_128: 5 }
      },
      waitForLayout: async (node) => sizeScannerElement(node)
    })

    expect(starts[0].camera).toEqual({ facingMode: 'environment' })
    expect(starts[1].camera).toBe('cam-0')
    expect(starts[1].config.aspectRatio).toBeUndefined()
  })

  it('starts the rear camera from getCameras when labels include facing back', async () => {
    const video = {
      style: {},
      setAttribute: vi.fn(),
      play: vi.fn(async () => {})
    }
    const el = fakeElement({ video })
    globalThis.document = { getElementById: () => el }

    const starts = []
    const Html5Qrcode = class {
      static getCameras = vi.fn(async () => [
        { id: 'front', label: 'facing front' },
        { id: 'back', label: 'facing back' }
      ])
      isScanning = false
      start(camera) {
        starts.push(camera)
        if (camera?.facingMode === 'environment') {
          const err = new Error('OverconstrainedError')
          err.name = 'OverconstrainedError'
          return Promise.reject(err)
        }
        return Promise.resolve()
      }
      stop() { return Promise.resolve() }
      clear() { return Promise.resolve() }
    }

    await startHtml5QrcodeScanner({
      elementId: 'reader',
      onDetected: () => {},
      html5QrcodeModule: {
        Html5Qrcode,
        Html5QrcodeSupportedFormats: { EAN_13: 1, EAN_8: 2, UPC_A: 3, UPC_E: 4, CODE_128: 5 }
      },
      waitForLayout: async (node) => sizeScannerElement(node)
    })

    expect(starts[1]).toBe('back')
  })
})
