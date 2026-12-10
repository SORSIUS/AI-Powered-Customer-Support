import { mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 1440, height: 960 } })

test('shows Google sign-in with onboarding options and exchanges a verifier-bound callback', async ({ page }) => {
  let challenge = ''
  const code = 'c'.repeat(54)
  await page.route('**/api/v1/auth/google', route => route.fulfill({ json: { enabled: true } }))
  await page.route('**/api/v1/auth/google/start', route => {
    const body = route.request().postDataJSON()
    expect(body.platform).toBe('web')
    expect(body.intent).toBe('create_business')
    challenge = body.challenge
    return route.fulfill({ json: { url: `/google/callback#code=${code}` } })
  })
  await page.route('**/api/v1/auth/google/exchange', route => {
    const body = route.request().postDataJSON()
    expect(body.code).toBe(code)
    expect(createHash('sha256').update(body.verifier).digest('base64url')).toBe(challenge)
    return route.fulfill({
      json: {
        access_token: 'browser-fixture-access',
        refresh_token: 'browser-fixture-refresh',
        intent: 'create_business',
        user: { id: 'fixture-user', name: 'Test User', email: 'test@example.com', default_mode: 'business' },
      },
    })
  })
  await page.route('**/api/v1/workspaces', route => route.fulfill({ json: [] }))
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible()
  await page.goto('/register')
  await page.getByRole('button', { name: /Create a Business Workspace/i }).click()
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  await expect(page.getByRole('heading', { name: 'Create a business workspace' })).toBeVisible()
  await expect(page).toHaveURL(/\/business\/create$/)
})

test('runs full two-sided customer & business workflows with isolation', async ({ page, browser }) => {
  const stamp = Date.now()
  const code = `papertrail-${stamp}`
  const customerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  try {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Good support')
    if (process.env.RELAY_SCREENSHOTS) {
      await mkdir(process.env.RELAY_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/landing.png`, fullPage: true })
    }

    // 1. Business Owner registers and creates a public business workspace
    await page.getByRole('link', { name: 'Create a business workspace' }).click()
    await page.getByLabel('Name').fill('Sam Rivers')
    await page.getByLabel('Email').fill(`staff-${stamp}@example.com`)
    await page.getByLabel('Password').fill('An independent browser test password')
    await page.getByRole('button', { name: /Create account/i }).click()
    await expect(page.getByRole('heading', { name: 'Create a business workspace' })).toBeVisible()
    await page.getByLabel('Business name').fill('Papertrail Supply')
    await page.getByLabel('Unique business code / slug').fill(code)
    await expect(page.getByLabel('Directory visibility')).toHaveValue('private')
    await page.getByLabel('Directory visibility').selectOption('public')
    await page.getByRole('button', { name: 'Create workspace' }).click()
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible()
    await expect(page.locator(`a[href="/chat/${code}"]`)).toHaveCount(0)

    // 2. Configure AI assistant & knowledge article
    await page.getByRole('link', { name: 'AI Assistant' }).click()
    await page.getByLabel('Welcome message').fill('Welcome to Papertrail. How can we help?')
    await page.getByRole('button', { name: 'Save settings' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Assistant settings saved' })).toBeVisible()

    await page.getByRole('link', { name: 'Knowledge Base' }).click()
    await page.getByRole('button', { name: 'Add FAQ or article' }).click()
    await page.getByLabel('Title', { exact: true }).fill('Delivery policy')
    await page.getByLabel('Content', { exact: true }).fill('Standard shipping takes five business days.')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Delivery policy', { exact: true })).toBeVisible()

    // 3. Authenticated Customer registers WITHOUT any business code, discovers Papertrail, and creates a ticket
    const custPage = await customerContext.newPage()
    await custPage.goto(new URL('/register', page.url()).href)
    await custPage.getByLabel('Name').fill('Alice Customer')
    await custPage.getByLabel('Email').fill(`customer-${stamp}@example.com`)
    await custPage.getByLabel('Password').fill('Customer secure passphrase 123')
    await custPage.getByRole('button', { name: /Create customer account/i }).click()
    await expect(custPage.getByRole('heading', { name: 'Customer overview' })).toBeVisible()

    await custPage.getByRole('link', { name: 'Discover Businesses', exact: true }).click()
    await expect(custPage.getByText('Papertrail Supply')).toBeVisible()
    await custPage.getByRole('link', { name: 'Papertrail Supply', exact: true }).click()
    await custPage.getByRole('button', { name: 'Create support ticket' }).click()
    await custPage.getByLabel('Subject').fill('Order missing item')
    await custPage.getByLabel('Description').fill('One notebook is missing from my box.')
    await custPage.getByRole('button', { name: 'Submit ticket' }).click()
    await expect(custPage.getByRole('heading', { name: /TKT-[A-F0-9]{4} · Order missing item/ })).toBeVisible()

    // 4. Business sees Alice in CRM & Tickets, responds, and updates status
    await page.getByRole('link', { name: 'Customers' }).click()
    await expect(page.getByText('Alice Customer')).toBeVisible()
    await page.getByRole('link', { name: 'Tickets' }).click()
    await page.getByRole('button', { name: /Order missing item/i }).click()
    await expect(page.getByRole('heading', { name: 'Order missing item', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Information', exact: true }).click()
    await page.getByRole('combobox', { name: 'Ticket status', exact: true }).selectOption('in_progress')

    // 5. Customer refreshes browser and sees persisted ticket & updated status
    await custPage.reload()
    await expect(custPage.getByText('In progress', { exact: true })).toBeVisible()

    // 6. Guest public chat still works on mobile viewport
    const guest = await mobile.newPage()
    await guest.goto(new URL(`/businesses/${code}`, page.url()).href)
    await guest.getByRole('link', { name: 'Quick guest chat' }).click()
    await expect(guest.getByText('Welcome to Papertrail. How can we help?')).toBeVisible()
    await guest.getByRole('button', { name: 'Start chat' }).click()
    await expect(guest.getByRole('textbox', { name: 'Message' })).toBeVisible()

    if (process.env.RELAY_SCREENSHOTS) {
      const toast = page.getByRole('button', { name: 'Dismiss notification' })
      if (await toast.isVisible()) await toast.click()
      await page.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/support-workspace.png`, fullPage: true })
      await guest.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/customer-chat.png`, fullPage: true })
    }
  } finally {
    await customerContext.close()
    await mobile.close()
  }
})
