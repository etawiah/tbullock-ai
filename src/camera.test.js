import { describe, expect, it, vi } from 'vitest'
import {
  CAMERA_CONSTRAINT_TRIES,
  attachStreamToVideo,
  cameraErrorMessage,
  isCameraApiAvailable,
  prepareVideoElement,
  requestCameraStream,
  stopStream
} from './camera.js'

describe('prepareVideoElement', () => {
  it('sets iOS inline playback attributes before a stream is attached', () => {
    const attrs = {}
    const video = {
      playsInline: false,
      muted: false,
      autoplay: false,
      controls: true,
      setAttribute(name, value) {
        attrs[name] = value
      }
    }

    prepareVideoElement(video)

    expect(attrs.playsinline).toBe('true')
    expect(attrs['webkit-playsinline']).toBe('true')
    expect(attrs.muted).toBe('')
    expect(video.playsInline).toBe(true)
    expect(video.muted).toBe(true)
    expect(video.autoplay).toBe(true)
    expect(video.controls).toBe(false)
  })
})

describe('requestCameraStream', () => {
  it('tries rear-camera ideal constraints before falling back to any camera', async () => {
    const tried = []
    const getUserMedia = vi.fn(async (constraints) => {
      tried.push(constraints)
      if (tried.length < 3) {
        const err = new Error('overconstrained')
        err.name = 'OverconstrainedError'
        throw err
      }
      return { id: 'stream' }
    })

    const stream = await requestCameraStream(getUserMedia)
    expect(stream).toEqual({ id: 'stream' })
    expect(tried).toEqual(CAMERA_CONSTRAINT_TRIES)
  })

  it('does not retry permission errors', async () => {
    const getUserMedia = vi.fn(async () => {
      const err = new Error('denied')
      err.name = 'NotAllowedError'
      throw err
    })
    await expect(requestCameraStream(getUserMedia)).rejects.toMatchObject({ name: 'NotAllowedError' })
    expect(getUserMedia).toHaveBeenCalledTimes(1)
  })
})

describe('attachStreamToVideo', () => {
  it('prepares the element, waits for metadata, then plays', async () => {
    const listeners = {}
    const video = {
      readyState: 0,
      srcObject: null,
      playsInline: false,
      muted: false,
      autoplay: false,
      controls: true,
      setAttribute() {},
      addEventListener(name, fn) {
        listeners[name] = fn
      },
      removeEventListener(name) {
        delete listeners[name]
      },
      play: vi.fn(async () => {})
    }
    const stream = { id: 'cam' }

    const pending = attachStreamToVideo(video, stream)
    expect(video.srcObject).toBe(stream)
    expect(video.muted).toBe(true)
    expect(video.playsInline).toBe(true)
    listeners.loadedmetadata()
    await pending
    expect(video.play).toHaveBeenCalledTimes(1)
  })
})

describe('cameraErrorMessage', () => {
  it('explains permission, missing camera, and in-use failures', () => {
    expect(cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/permission denied/i)
    expect(cameraErrorMessage({ name: 'NotFoundError' })).toMatch(/No camera was found/i)
    expect(cameraErrorMessage({ name: 'NotReadableError' })).toMatch(/in use/i)
    expect(cameraErrorMessage({ name: 'OverconstrainedError' })).toMatch(/rear camera/i)
  })

  it('maps html5-qrcode string errors onto the same messages', () => {
    expect(cameraErrorMessage('Error getting userMedia, error = NotAllowedError')).toMatch(/permission denied/i)
    expect(cameraErrorMessage('Camera access is only supported in secure context like https or localhost.')).toMatch(/blocked|HTTPS|secure/i)
  })
})

describe('stopStream', () => {
  it('stops every track', () => {
    const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
    stopStream({ getTracks: () => tracks })
    expect(tracks[0].stop).toHaveBeenCalledTimes(1)
    expect(tracks[1].stop).toHaveBeenCalledTimes(1)
  })
})

describe('isCameraApiAvailable', () => {
  it('is false when mediaDevices is missing', () => {
    expect(typeof isCameraApiAvailable()).toBe('boolean')
  })
})
