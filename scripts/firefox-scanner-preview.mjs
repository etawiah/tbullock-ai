import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { firefox } from '@playwright/test'

const SCREENSHOT = process.env.SCANNER_SCREENSHOT
  || '/opt/cursor/artifacts/firefox-scanner-preview.png'
const FAIL_SHOT = '/opt/cursor/artifacts/firefox-scanner-preview-failure.png'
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

async function captureFirefoxAndroidPreview(origin) {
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
  const page = await context.newPage()
  page.on('pageerror', (err) => console.error('firefox pageerror:', err))

  await mkdir('/opt/cursor/artifacts', { recursive: true })
  try {
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.getByTestId('tab-inventory').click()
    await page.getByTestId('scan-inventory').click()
    await page.getByTestId('barcode-scanner').waitFor({ timeout: 10000 })
    await page.getByTestId('manual-barcode').waitFor()

    const video = page.locator('[data-testid="html5-scanner"] video')
    try {
      await video.first().waitFor({ timeout: 15000 })
    } catch {
      await page.getByTestId('enable-camera').click()
      await video.first().waitFor({ timeout: 15000 })
    }

    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="html5-scanner"] video')
      return Boolean(node && !node.paused && node.readyState >= 2 && node.videoWidth > 0)
    }, undefined, { timeout: 20000 })

    const stats = await page.evaluate(() => {
      const node = document.querySelector('[data-testid="html5-scanner"] video')
      const box = node?.getBoundingClientRect()
      const preview = document.querySelector('[data-testid="scanner-preview"]')?.getBoundingClientRect()
      return {
        tag: node?.tagName,
        paused: node?.paused,
        readyState: node?.readyState,
        videoWidth: node?.videoWidth,
        videoHeight: node?.videoHeight,
        playsinline: node?.getAttribute('playsinline'),
        muted: node?.muted,
        width: box?.width,
        height: box?.height,
        previewWidth: preview?.width,
        previewHeight: preview?.height,
        hasError: Boolean(document.querySelector('[data-testid="scanner-error"]')),
        hasManual: Boolean(document.querySelector('[data-testid="manual-barcode"]')),
        viewport: { w: window.innerWidth, h: window.innerHeight }
      }
    })
    console.log('firefox-android video stats:', stats)
    if (stats.paused || stats.videoWidth < 2 || stats.height < 80 || stats.previewHeight < 80 || stats.hasError) {
      throw new Error(`firefox-android camera preview did not go live: ${JSON.stringify(stats)}`)
    }
    await page.screenshot({ path: SCREENSHOT, fullPage: false })
    return stats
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

try {
  await waitForOutput(preview)
  await captureFirefoxAndroidPreview(origin)
  console.log(`Wrote ${SCREENSHOT}`)
} finally {
  try {
    preview.kill('SIGKILL')
  } catch {
    // Preview already gone.
  }
}
