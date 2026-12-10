import { defineConfig } from '@playwright/test'

const baseURL = process.env.RELAY_WEB_URL || 'http://127.0.0.1:5173'

export default defineConfig({
  testDir: './tests/web',
  workers: 1,
  timeout: 45_000,
  use: { baseURL, channel: process.env.RELAY_BROWSER_CHANNEL, screenshot: 'only-on-failure' },
  webServer: process.env.RELAY_WEB_URL ? undefined : {
    command: 'npm run dev --workspace @relaydesk/web -- --host 127.0.0.1 --port 5173 --strictPort',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
})
