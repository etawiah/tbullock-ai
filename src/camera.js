export const CAMERA_CONSTRAINT_TRIES = [
  { audio: false, video: { facingMode: { ideal: 'environment' } } },
  { audio: false, video: { facingMode: 'environment' } },
  { audio: false, video: true }
]

export const GESTURE_CAMERA_CONSTRAINTS = CAMERA_CONSTRAINT_TRIES[0]
export const ANY_CAMERA_CONSTRAINTS = CAMERA_CONSTRAINT_TRIES[2]
export const CAMERA_STEP_TIMEOUT_MS = 8000

export function cameraStepTimeoutMs() {
  if (typeof window !== 'undefined' && Number.isFinite(window.__CAMERA_STEP_TIMEOUT_MS)) {
    return window.__CAMERA_STEP_TIMEOUT_MS
  }
  return CAMERA_STEP_TIMEOUT_MS
}

export function timeoutError(step) {
  const error = new Error(`Camera didn't start (waiting on ${step})`)
  error.name = 'TimeoutError'
  error.step = step
  return error
}

export async function withTimeout(promise, step, ms = cameraStepTimeoutMs()) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(timeoutError(step)), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Invoke getUserMedia in the same turn as a user tap. Do not await anything
 * before calling this — Firefox Android drops the permission prompt otherwise.
 */
export function beginUserMedia(getUserMedia) {
  const request = getUserMedia
    || (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
      ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      : null)

  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    const error = new Error('Camera requires a secure context (HTTPS).')
    error.name = 'SecurityError'
    return Promise.reject(error)
  }
  if (typeof request !== 'function') {
    const error = new Error('Camera API is not available in this browser.')
    error.name = 'NotSupportedError'
    return Promise.reject(error)
  }

  let first
  try {
    first = request(GESTURE_CAMERA_CONSTRAINTS)
  } catch (err) {
    return Promise.reject(err)
  }

  return Promise.resolve(first).catch((err) => {
    const retryable = err?.name === 'OverconstrainedError'
      || err?.name === 'ConstraintNotSatisfiedError'
      || err?.name === 'NotFoundError'
      || err?.name === 'DevicesNotFoundError'
    if (!retryable) throw err
    return request(ANY_CAMERA_CONSTRAINTS)
  })
}

export function prepareVideoElement(video) {
  if (!video) return video
  video.setAttribute('playsinline', 'true')
  video.setAttribute('webkit-playsinline', 'true')
  video.setAttribute('autoplay', '')
  video.setAttribute('muted', '')
  video.playsInline = true
  video.muted = true
  video.autoplay = true
  video.controls = false
  return video
}

export function stopStream(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return
  stream.getTracks().forEach((track) => {
    try {
      track.stop()
    } catch {
      // Ignore already-stopped tracks.
    }
  })
}

export function isCameraApiAvailable() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  if (window.isSecureContext === false) return false
  return Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function')
}

export function normalizeCameraError(err) {
  if (err instanceof Error && err.name && err.name !== 'Error') return err
  const raw = typeof err === 'string' ? err : (err?.message || String(err || 'Camera failed to start'))
  const error = new Error(raw)
  if (/NotAllowedError|PermissionDenied|permission denied|denied camera/i.test(raw)) {
    error.name = 'NotAllowedError'
  } else if (/NotFoundError|DevicesNotFound|no cameras|no camera/i.test(raw)) {
    error.name = 'NotFoundError'
  } else if (/OverconstrainedError|ConstraintNotSatisfied/i.test(raw)) {
    error.name = 'OverconstrainedError'
  } else if (/NotReadableError|TrackStartError/i.test(raw)) {
    error.name = 'NotReadableError'
  } else if (/AbortError/i.test(raw)) {
    error.name = 'AbortError'
  } else if (/insecure|secure context|https/i.test(raw)) {
    error.name = 'SecurityError'
  } else if (err?.name) {
    error.name = err.name
  } else {
    error.name = 'CameraError'
  }
  return error
}

export function cameraErrorMessage(err) {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return 'Camera needs HTTPS. Open this app at bartender.tawiah.net, then tap Enable camera — or type the barcode.'
  }

  const normalized = err ? normalizeCameraError(err) : null
  const name = normalized?.name || ''
  const blob = `${name} ${normalized?.message || ''}`
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /permission denied|NotAllowedError/i.test(blob)) {
    return 'Camera permission denied. Allow camera access for this site in Firefox, Safari, or Chrome settings, tap Enable camera, or type the barcode.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || /No camera was found|no cameras/i.test(blob)) {
    return 'No camera was found on this device. Type the barcode instead.'
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'Could not switch to the rear camera. Tap Enable camera to try another camera, or type the barcode.'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'The camera is in use by another app, or the previous scan did not release it. Close other camera apps, tap Enable camera, or type the barcode.'
  }
  if (name === 'TimeoutError' || /didn't start \(waiting on/i.test(blob)) {
    const step = normalized.step || (normalized.message.match(/waiting on (.+)\)$/) || [])[1] || 'the camera'
    return `Camera didn't start (waiting on ${step}). Take a photo of the barcode, or type it.`
  }
  if (name === 'SecurityError' || /insecure|secure context/i.test(blob)) {
    return 'Camera is blocked on this page. Type the barcode, or allow camera in site settings.'
  }
  if (normalized?.message) {
    return `Camera failed: ${normalized.message}. Type the barcode instead.`
  }
  if (typeof navigator !== 'undefined' && !navigator.mediaDevices?.getUserMedia) {
    return 'This browser cannot use the camera. Type the barcode instead.'
  }
  return 'Camera failed to start. Type the barcode instead.'
}

export async function requestCameraStream(getUserMedia) {
  const request = getUserMedia
    || (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
      ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      : null)

  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    const error = new Error('Camera requires a secure context (HTTPS).')
    error.name = 'SecurityError'
    throw error
  }
  if (typeof request !== 'function') {
    const error = new Error('Camera API is not available in this browser.')
    error.name = 'NotSupportedError'
    throw error
  }

  let lastError
  for (const constraints of CAMERA_CONSTRAINT_TRIES) {
    try {
      return await request(constraints)
    } catch (err) {
      lastError = err
      const retryable = err?.name === 'OverconstrainedError'
        || err?.name === 'ConstraintNotSatisfiedError'
        || err?.name === 'NotFoundError'
        || err?.name === 'DevicesNotFoundError'
      if (!retryable) throw err
    }
  }
  throw lastError
}

export async function attachStreamToVideo(video, stream) {
  if (!video) {
    throw new Error('Video element is not mounted.')
  }
  prepareVideoElement(video)
  if (video.srcObject !== stream) {
    video.srcObject = stream
  }

  // Play first — waiting on loadedmetadata before play() hangs on some Firefox
  // Android builds even after the user has allowed the camera.
  try {
    await withTimeout(Promise.resolve(video.play()), 'video.play')
  } catch (err) {
    if (err?.name !== 'AbortError') throw err
  }

  if (video.readyState >= 2) return video

  await withTimeout(new Promise((resolve, reject) => {
    const onReady = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('The camera stream could not be attached to the video element.'))
    }
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onReady)
      video.removeEventListener('playing', onReady)
      video.removeEventListener('error', onError)
    }
    video.addEventListener('loadedmetadata', onReady)
    video.addEventListener('playing', onReady)
    video.addEventListener('error', onError)
  }), 'video metadata')
  return video
}
