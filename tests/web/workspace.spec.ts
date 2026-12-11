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

test('recovers the directory after a network interruption', async ({ page }) => {
  const directory = /\/api\/v1\/public\/businesses(?:\?.*)?$/
  await page.route(directory, route => route.abort('internetdisconnected'), { times: 1 })
  await page.goto('/businesses')
  await expect(page.getByRole('alert')).toBeVisible()
  const response = page.waitForResponse(result => directory.test(result.url()) && result.ok())
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await response
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('runs full two-sided customer & business workflows with isolation', async ({ page, browser }) => {
  const stamp = Date.now()
  const browserErrors: string[] = []
  const customerEvents: string[] = []
  const trackErrors = (target: typeof page) => {
    target.on('pageerror', error => browserErrors.push(error.message))
    target.on('response', response => {
      if (response.status() >= 500 && response.url().includes('/api/')) browserErrors.push(`${response.status()} ${response.url()}`)
    })
  }
  trackErrors(page)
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

    const switcher = page.getByRole('button', { name: 'Workspace: Papertrail Supply (owner)', exact: true })
    await switcher.press('Enter')
    await expect(switcher).toHaveAttribute('aria-expanded', 'true')
    if (process.env.RELAY_SCREENSHOTS) {
      await page.locator('.sidebar').screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/workspace-dropdown.png` })
    }
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Papertrail Supply (owner)', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(switcher).toBeFocused()
    await expect(switcher).toHaveAttribute('aria-expanded', 'false')

    await page.setViewportSize({ width: 390, height: 844 })
    const workspaceNav = page.getByRole('navigation', { name: 'Workspace modules' })
    const closedNav = await workspaceNav.boundingBox()
    await switcher.click()
    expect((await workspaceNav.boundingBox())?.y).toBe(closedNav?.y)
    const customerMode = page.getByRole('button', { name: 'Switch to Customer Portal', exact: true })
    await expect(customerMode).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await customerMode.click()
    await expect(page.getByRole('heading', { name: 'Customer overview' })).toBeVisible()
    await page.getByRole('button', { name: 'Switch mode: Switch to Business' }).click()
    await page.getByRole('button', { name: 'Papertrail Supply (owner)', exact: true }).click()
    await expect(switcher).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 960 })
    if (process.env.RELAY_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/business-overview.png`, fullPage: true })
    }

    // 2. Configure AI assistant & knowledge article
    await page.getByRole('link', { name: 'AI Assistant' }).click()
    await page.getByLabel('Welcome message').fill('Welcome to Papertrail. How can we help?')
    await page.getByRole('button', { name: 'Save settings' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Assistant settings saved' })).toBeVisible()

    await page.route('**/api/v1/w/*/assistant/test', route => route.fulfill({ json: {
      status: 'grounded',
      body: 'Enter **violet compass 731** and wait **17 minutes**. A literal <script> stays text.',
      sources: [{ document: 'Delivery policy' }],
    } }), { times: 1 })
    await page.getByLabel('Question', { exact: true }).fill('How should I proceed?')
    await page.getByRole('button', { name: 'Run test', exact: true }).click()
    const preview = page.locator('.bubble.assistant')
    await expect(preview.locator('strong')).toHaveText(['violet compass 731', '17 minutes'])
    await expect(preview).toContainText('A literal <script> stays text.')
    await expect(preview.getByRole('list', { name: 'Sources' })).toContainText('Delivery policy')

    await page.getByRole('link', { name: 'Knowledge Base' }).click()
    await page.getByRole('button', { name: 'Add FAQ or article' }).click()
    await page.getByLabel('Title', { exact: true }).fill('Delivery policy')
    await page.getByLabel('Content', { exact: true }).fill('Standard shipping takes five business days.')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Delivery policy', { exact: true })).toBeVisible()

    // 3. Authenticated Customer registers WITHOUT any business code, discovers Papertrail, and creates a ticket
    const custPage = await customerContext.newPage()
    trackErrors(custPage)
    custPage.on('websocket', socket => {
      if (socket.url().endsWith('/customer/live')) {
        socket.on('framereceived', event => customerEvents.push(String(event.payload)))
      }
    })
    await custPage.goto(new URL('/register', page.url()).href)
    await custPage.getByLabel('Name').fill('Alice Customer')
    await custPage.getByLabel('Email').fill(`customer-${stamp}@example.com`)
    await custPage.getByLabel('Password').fill('Customer secure passphrase 123')
    await custPage.getByRole('button', { name: /Create customer account/i }).click()
    await expect(custPage.getByRole('heading', { name: 'Customer overview' })).toBeVisible()
    for (const width of [1280, 820, 390]) {
      await custPage.setViewportSize({ width, height: 844 })
      expect(await custPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      if (process.env.RELAY_SCREENSHOTS) {
        const name = width === 1280 ? 'customer-overview' : `customer-overview-${width}`
        await custPage.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/${name}.png`, fullPage: true })
      }
    }
    await custPage.setViewportSize({ width: 1280, height: 800 })

    await custPage.getByRole('link', { name: 'Discover Businesses', exact: true }).click()
    const listing = custPage.locator('article').filter({
      has: custPage.locator(`a[href="/businesses/${code}"]`),
    })
    await expect(listing).toBeVisible()
    await expect(listing).not.toContainText(code)
    await listing.getByRole('link', { name: 'Papertrail Supply', exact: true }).click()
    await expect(custPage.getByRole('main')).not.toContainText(code)
    await custPage.getByRole('button', { name: 'Start AI / Support Chat' }).click()
    await expect(custPage.getByPlaceholder('Write a message…')).toBeVisible()
    await custPage.getByPlaceholder('Write a message…').fill('Hi')
    await custPage.getByRole('button', { name: 'Send message' }).click()
    await expect(custPage.getByText('Hi there! How can I help you today?', { exact: true })).toBeVisible()
    await custPage.getByRole('button', { name: 'Open ticket', exact: true }).click()
    await expect(custPage.getByText(/Reply with a short description/)).toBeVisible()
    await custPage.getByPlaceholder('Write a message…').fill('cancel')
    await custPage.getByRole('button', { name: 'Send message' }).click()
    await expect(custPage.getByText(/I won’t open a ticket/)).toBeVisible()
    await page.getByRole('link', { name: 'Inbox', exact: true }).click()
    await page.getByRole('button', { name: /Alice Customer/ }).click()
    page.once('dialog', dialog => dialog.accept())
    await page.getByRole('button', { name: 'Take over', exact: true }).click()
    await expect(custPage.getByText('Connected with human support')).toBeVisible()

    await custPage.getByPlaceholder('Write a message…').fill('Is my shipment on the way?')
    await custPage.getByRole('button', { name: 'Send message' }).click()
    await expect(page.getByText('Is my shipment on the way?', { exact: true })).toBeVisible()
    await page.getByRole('textbox', { name: 'Reply', exact: true }).fill('Your shipment is on the way.')
    await page.getByRole('button', { name: 'Send reply', exact: true }).click()
    await expect(custPage.getByText('Your shipment is on the way.', { exact: true })).toBeVisible()
    await custPage.getByRole('navigation', { name: 'Customer navigation' }).getByRole('link', { name: /Notifications/ }).click()
    const replyAlert = custPage.locator('.alert-row').filter({ hasText: 'New reply from Papertrail Supply' })
    await expect(replyAlert).toBeVisible()
    await replyAlert.getByRole('button', { name: 'Mark read' }).click()
    await expect(replyAlert.getByRole('button', { name: 'Mark read' })).toHaveCount(0)
    let releaseRefresh!: () => void
    const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve })
    const refreshRoute = '**/api/v1/auth/refresh'
    await custPage.route(refreshRoute, async route => {
      await refreshGate
      await route.continue()
    })
    const createTicket = custPage.getByRole('button', { name: 'Create support ticket' })
    try {
      await custPage.goto(new URL(`/businesses/${code}`, page.url()).href)
      await expect(createTicket).toBeDisabled()
    } finally {
      releaseRefresh()
    }
    await createTicket.click()
    await custPage.unroute(refreshRoute)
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
    await expect.poll(() => customerEvents.includes('ready')).toBe(true)
    customerEvents.length = 0
    await page.getByRole('combobox', { name: 'Ticket status', exact: true }).selectOption('in_progress')

    // The independent customer session receives the PostgreSQL-driven event and updates without a reload.
    await expect.poll(() => customerEvents.includes('changed')).toBe(true)
    await expect(custPage.getByText('In progress', { exact: true })).toBeVisible()
    const status = page.getByRole('combobox', { name: 'Ticket status', exact: true })
    await status.selectOption('resolved')
    await expect(status).toHaveValue('confirm_resolution')
    await custPage.getByRole('button', { name: 'I still need help' }).click()
    await expect(status).toHaveValue('awaiting_business')
    await status.selectOption('closed')
    await expect(status).toHaveValue('confirm_closure')
    await custPage.getByRole('button', { name: 'Yes, close ticket' }).click()
    await expect(status).toHaveValue('closed')
    await custPage.getByRole('link', { name: /^Notifications, \d+ unread$/ }).click()
    const confirmationAlert = custPage.locator('.alert-row').filter({ hasText: /Please confirm whether .* can be marked closed/ })
    await expect(confirmationAlert).toBeVisible()
    await confirmationAlert.getByRole('button', { name: 'Mark read' }).click()
    await expect(confirmationAlert.getByRole('button', { name: 'Mark read' })).toHaveCount(0)
    await confirmationAlert.getByRole('link', { name: 'Open', exact: true }).click()
    await expect(custPage.getByRole('heading', { name: /TKT-[A-F0-9]{4} · Order missing item/ })).toBeVisible()

    if (process.env.RELAY_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/support-workspace.png`, fullPage: true })
    }
    await page.getByRole('link', { name: 'Support Calls', exact: true }).click()
    await custPage.getByRole('link', { name: 'Support Calls', exact: true }).click()
    await custPage.getByLabel('Business', { exact: true }).selectOption(code)
    await custPage.getByLabel('Topic').fill('Question about delivery')
    await custPage.getByRole('button', { name: 'Request call' }).click()
    const staffCall = page.locator('article').filter({ hasText: 'Question about delivery' })
    const customerCall = custPage.locator('article').filter({ hasText: 'Question about delivery' })
    await expect(staffCall).toBeVisible()
    await staffCall.getByLabel('Status', { exact: true }).selectOption('scheduled')
    await staffCall.getByLabel('Scheduled time (local)').fill('2030-05-12T10:30')
    await staffCall.getByLabel('Meeting URL (optional)').fill('https://meet.example.com/relaydesk')
    await staffCall.getByRole('button', { name: 'Save update' }).click()
    await expect(customerCall.getByRole('link', { name: 'Join meeting link' })).toBeVisible()
    custPage.once('dialog', dialog => dialog.accept())
    await customerCall.getByRole('button', { name: 'Cancel' }).click()
    await expect(staffCall.locator('.badge').getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(customerCall.getByRole('link', { name: 'Join meeting link' })).toHaveCount(0)

    // 6. Guest public chat still works on mobile viewport
    const guest = await mobile.newPage()
    trackErrors(guest)
    await guest.goto(new URL(`/businesses/${code}`, page.url()).href)
    await guest.getByRole('link', { name: 'Quick guest chat' }).click()
    await expect(guest.getByText('Welcome to Papertrail. How can we help?')).toBeVisible()
    await guest.getByRole('button', { name: 'Start chat' }).click()
    await expect(guest.getByRole('textbox', { name: 'Message' })).toBeVisible()
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByRole('link', { name: 'Team', exact: true }).click()
    const expiration = page.getByRole('combobox', { name: 'Expiration', exact: true })
    await expect(expiration).toHaveValue('72')
    if (await page.evaluate(() => CSS.supports('appearance', 'base-select'))) {
      await expect(expiration).toHaveCSS('appearance', 'base-select')
      await expiration.click()
      await expect(page.locator('select[name="expires_in_hours"]:open')).toBeVisible()
      if (process.env.RELAY_SCREENSHOTS) {
        await page.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/team-dropdown.png` })
      }
      await expiration.getByRole('option', { name: '7 days' }).click()
      await expect(expiration).toHaveValue('168')
    }
    for (const role of ['admin', 'agent'] as const) {
      await page.getByLabel('Role', { exact: true }).selectOption(role)
      await page.getByRole('button', { name: 'Create invitation' }).click()
      await expect(page.getByRole('status').filter({ hasText: 'Invitation created' })).toBeVisible()
      const invitation = await page.getByRole('textbox', { name: 'Invitation code', exact: true }).inputValue()
      const memberContext = await browser.newContext()
      try {
        const member = await memberContext.newPage()
        trackErrors(member)
        const root = new URL(page.url()).origin
        const registration = await memberContext.request.post(`${root}/api/v1/auth/register`, {
          data: { name: `QA ${role}`, email: `${role}-${stamp}@example.com`, password: 'Independent invitation test 123', invitation },
        })
        expect(registration.status()).toBe(201)
        await member.goto(`${root}/business/${code}/dashboard`)
        await expect(member.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible()
        await member.getByRole('link', { name: 'Team', exact: true }).click()
        if (role === 'admin') {
          await expect(member.getByRole('button', { name: 'Create invitation' })).toBeVisible()
          await expect(member.getByRole('option', { name: 'Administrator', exact: true })).toHaveCount(0)
        } else {
          await expect(member.getByRole('button', { name: 'Create invitation' })).toHaveCount(0)
          await member.getByRole('link', { name: 'Tickets', exact: true }).click()
          await expect(member.getByRole('button', { name: /Order missing item/i })).toBeVisible()
        }
      } finally {
        await memberContext.close()
      }
      const toast = page.getByRole('button', { name: 'Dismiss notification' })
      if (await toast.isVisible()) await toast.click()
    }
    expect(browserErrors).toEqual([])

    if (process.env.RELAY_SCREENSHOTS) {
      const toast = page.getByRole('button', { name: 'Dismiss notification' })
      if (await toast.isVisible()) await toast.click()
      await guest.screenshot({ path: `${process.env.RELAY_SCREENSHOTS}/customer-chat.png`, fullPage: true })
    }
  } finally {
    await customerContext.close()
    await mobile.close()
  }
})
