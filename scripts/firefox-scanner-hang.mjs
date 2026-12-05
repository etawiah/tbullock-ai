import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { firefox } from '@playwright/test'

const SCREENSHOT = process.env.SCANNER_SCREENSHOT
  || '/opt/cursor/artifacts/firefox-scanner-hang.png'
const FAIL_SHOT = '/opt/cursor/artifacts/firefox-scanner-hang-failure.png'
const FIREFOX_ANDROID_UA = 'Mozilla/5.0 (Android 14; Mobile; rv:137.0) Gecko/137.0 Firefox/137.0'
const VIEWPORT = { width: 390, height: 844 }

function waitForOutput(child, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for vite preview')), timeoutMs)
    const onData = (buf) => {
      const text = buf.toString()
      process.stdout.write(text)
      if (/Local:\s+http/i.test(text)) {
        clearTimeout(timer)
        child.stdout?.off('data', onData)
        child.stderr?.off('data', onData)
        resolve()
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`Preview exited ${code} before it was ready`))
    })
  })
}

function listenFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close((err) => (err ? reject(err) : resolve(port)))
    })
    server.on('error', reject)
  })
}

async function captureHang(origin) {
  const browser = await firefox.launch({
    headless: true,
    firefoxUserPrefs: {
      'media.navigator.streams.fake': true,
      'media.navigator.permission.disabled': true
    }
  })
  const context = await browser.newContext({
    viewport: VIEWPORT,
    userAgent: FIREFOX_ANDROID_UA,
    hasTouch: true
  })
  await context.addInitScript(() => {
    window.__CAMERA_STEP_TIMEOUT_MS = 8000
    const hang = () => new Promise(() => {})
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = hang
      navigator.mediaDevices.enumerateDevices = hang
    }
  })
  const page = await context.newPage()
  page.on('pageerror', (err) => console.error('firefox pageerror:', err))
  await mkdir('/opt/cursor/artifacts', { recursive: true })
  const started = Date.now()
  try {
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.getByTestId('tab-inventory').click()
    await page.getByTestId('scan-inventory').click()
    await page.getByTestId('barcode-scanner').waitFor({ timeout: 10000 })
    const error = page.getByTestId('scanner-error')
    await error.waitFor({ timeout: 12000 })
    const elapsed = Date.now() - started
    const errorText = await error.innerText()
    const photoVisible = await page.getByTestId('take-photo').isVisible()
    const manualVisible = await page.getByTestId('manual-barcode').isVisible()
    console.log({ elapsed, errorText, photoVisible, manualVisible })
    if (elapsed > 11000) {
      throw new Error(`Error took too long: ${elapsed}ms`)
    }
    if (!/waiting on permission\/getUserMedia|didn't start/i.test(errorText)) {
      throw new Error(`Unexpected error text: ${errorText}`)
    }
    if (!photoVisible || !manualVisible) {
      throw new Error('Photo fallback or manual entry missing after timeout')
    }
    await page.screenshot({ path: SCREENSHOT, fullPage: false })
  } catch (err) {
    await page.screenshot({ path: FAIL_SHOT, fullPage: true }).catch(() => {})
    throw err
  } finally {
    await browser.close()
  }
}

const port = await listenFreePort()
const origin = `http://127.0.0.1:${port}`
const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port)], {
  stdio: ['ignore', 'pipe', 'pipe']
})

let exitCode = 1
try {
  await waitForOutput(preview)
  await captureHang(origin)
  console.log(`Wrote ${SCREENSHOT}`)
  exitCode = 0
} finally {
  try {
    preview.kill('SIGKILL')
  } catch {
    // Preview already gone.
  }
}
process.exit(exitCode)
