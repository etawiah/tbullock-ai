/**
 * Enable camera is a recovery control, not a live-preview control.
 * Hide it while the preview is live and while the first/retry start is in flight.
 */
export function shouldShowEnableCamera({ cameraLive = false, starting = false, liveFailed = false } = {}) {
  if (cameraLive) return false
  if (starting && !liveFailed) return false
  return true
}
