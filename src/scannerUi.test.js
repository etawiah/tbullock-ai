import { describe, expect, it } from 'vitest'
import { shouldShowEnableCamera } from './scannerUi.js'

describe('shouldShowEnableCamera', () => {
  it('hides the button during the initial auto-start', () => {
    expect(shouldShowEnableCamera({
      cameraLive: false,
      starting: true,
      liveFailed: false
    })).toBe(false)
  })

  it('hides the button once the preview is live', () => {
    expect(shouldShowEnableCamera({
      cameraLive: true,
      starting: false,
      liveFailed: false
    })).toBe(false)
  })

  it('shows the button after live camera fails or times out', () => {
    expect(shouldShowEnableCamera({
      cameraLive: false,
      starting: false,
      liveFailed: true
    })).toBe(true)
  })

  it('hides the button while a retry is in progress', () => {
    expect(shouldShowEnableCamera({
      cameraLive: false,
      starting: true,
      liveFailed: false
    })).toBe(false)
  })

  it('shows the button again if the retry fails', () => {
    expect(shouldShowEnableCamera({
      cameraLive: false,
      starting: false,
      liveFailed: true
    })).toBe(true)
  })

  it('hides the button if the retry succeeds (live)', () => {
    expect(shouldShowEnableCamera({
      cameraLive: true,
      starting: false,
      liveFailed: false
    })).toBe(false)
  })

  it('shows the button when the camera is not running and not starting', () => {
    expect(shouldShowEnableCamera({
      cameraLive: false,
      starting: false,
      liveFailed: false
    })).toBe(true)
  })
})
