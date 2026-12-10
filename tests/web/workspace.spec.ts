import { mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 1440, height: 960 } })

test('shows Google sign-in on both forms and exchanges a verifier-bound callback', async ({ page }) => {
  let challenge = ''
  const code = 'c'.repeat(54)
  await page.route('**/api/v1/auth/google', route => route.fulfill({ json: { enabled: true } }))
  await page.route('**/api/v1/auth/google/start', route => {
    const body = route.request().postDataJSON()
    expect(body.platform).toBe('web')
    challenge = body.challenge
    return route.fulfill({ json: { url: `/google/callback#code=${code}` } })
  })
  await page.route('**/api/v1/auth/google/exchange', route => {
    const body = route.request().postDataJSON()
    expect(body.code).toBe(code)
    expect(createHash('sha256').update(body.verifier).digest('base64url')).toBe(challenge)
    return route.fulfill({ json: {
      access_token: 'browser-fixture-access', refresh_token: 'browser-fixture-refresh',
      user: { id: 'fixture-user', name: 'Test User', email: 'test@example.com' },
    } })
  })
  await page.route('**/api/v1/workspaces', route => route.fulfill({ json: [] }))
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
  await page.goto('/register')
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  await expect(page.getByRole('heading', { name: 'Create a workspace' })).toBeVisible()
  await expect(page).toHaveURL(/\/app$/)
})

test('onboards a business, updates public identity and creates a knowledge article', async ({ page, browser }) => {
  const stamp = Date.now()
  const code = `papertrail-${stamp}`
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Good support')
    if (process.env.RELAY_SCREENSHOTS) {
      await mkdir(process.env.RELAY_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/landing.png`, fullPage: true })
    }
    await page.getByRole('link', { name: 'Create a workspace' }).click()
    await page.getByLabel('Name').fill('Sam Rivers')
    await page.getByLabel('Email').fill(`staff-${stamp}@example.com`)
    await page.getByLabel('Password').fill('An independent browser test password')
    await page.getByRole('button', { name: 'Create account' }).click()
    await page.getByLabel('Business name').fill('Papertrail Supply')
    await page.getByLabel('Business code').fill(code)
    await page.getByRole('button', { name: 'Create workspace' }).click()
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible()
    await expect(page.getByText('No records yet.').first()).toBeVisible()
    await page.getByRole('link', { name: 'Support requests', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Support requests' })).toBeVisible()
    await expect(page.getByText('No tickets match these filters.')).toBeVisible()
    await page.getByRole('link', { name: 'AI assistant' }).click()
    await page.getByLabel('Welcome message').fill('Welcome to Papertrail. How can we help?')
    await page.getByRole('button', { name: 'Save settings' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Assistant settings saved' })).toBeVisible()
    await page.getByRole('link', { name: 'Knowledge base' }).click()
    await page.getByRole('button', { name: 'Add FAQ or article' }).click()
    await page.getByLabel('Title', { exact: true }).fill('Delivery policy')
    await page.getByLabel('Content', { exact: true }).fill('Standard shipping takes five business days.')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Delivery policy', { exact: true })).toBeVisible()
    if (process.env.RELAY_EXPECT_WORKER) await expect(page.getByText('Completed', { exact: true })).toBeVisible({ timeout: 20_000 })
    const guest = await mobile.newPage()
    await guest.goto(new URL(`/chat/${code}`, page.url()).href)
    await expect(guest.getByText('Welcome to Papertrail. How can we help?')).toBeVisible()
    await guest.getByRole('button', { name: 'Start chat' }).click()
    await expect(guest.getByRole('textbox', { name: 'Message' })).toBeVisible()
    await page.getByRole('link', { name: 'Inbox' }).click()
    await page.getByRole('button', { name: /Guest.*AI/i }).click()
    await page.getByText('Create support ticket', { exact: true }).click()
    await page.getByLabel('Ticket title', { exact: true }).fill('Parcel is missing')
    await page.getByLabel('Issue details', { exact: true }).fill('The carrier marked the parcel delivered, but the customer has not received it.')
    await page.getByRole('combobox', { name: 'Ticket category', exact: true }).selectOption('Shipping and Delivery')
    await page.getByRole('combobox', { name: 'New ticket priority', exact: true }).selectOption('urgent')
    await page.getByRole('button', { name: 'Create ticket', exact: true }).click()
    await page.getByRole('link', { name: 'View created ticket' }).click()
    await expect(page.getByRole('heading', { name: 'Parcel is missing', exact: true })).toBeVisible()
    await expect(guest.getByText('Your tickets', { exact: true })).toBeVisible()
    await guest.getByText('Your tickets', { exact: true }).click()
    await expect(guest.getByText('Parcel is missing', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Information', exact: true }).click()
    await page.getByRole('combobox', { name: 'Ticket status', exact: true }).selectOption('in_progress')
    await expect(guest.getByText('In progress', { exact: true })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Ticket status', exact: true })).toHaveValue('in_progress')
    if (process.env.RELAY_SCREENSHOTS) {
      const toast = page.getByRole('button', { name: 'Dismiss notification' })
      if (await toast.isVisible()) await toast.click()
      await page.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/support-workspace.png`, fullPage: true })
      await guest.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/customer-chat.png`, fullPage: true })
    }
  } finally { await mobile.close() }
})
