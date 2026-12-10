import assert from 'node:assert/strict'
import test from 'node:test'
import { Api, ApiError } from '../../packages/api-client/index.ts'

const user = { id: 'user-1', name: 'Test user', email: 'test@example.com' }
const expired = { user, access_token: 'expired-access', refresh_token: 'old-refresh' }
const renewed = { user, access_token: 'new-access', refresh_token: 'new-refresh' }

test('concurrent requests share one refresh and retry with the new access token', async t => {
  let refreshes = 0
  const sessions = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/auth/refresh')) {
      refreshes++
      assert.deepEqual(JSON.parse(options.body), { token: expired.refresh_token })
      assert.equal(options.headers.Authorization, undefined)
      return Response.json(renewed)
    }
    const token = options.headers.Authorization
    assert.ok([expired, renewed].some(session => token === `Bearer ${session.access_token}`))
    return token === `Bearer ${renewed.access_token}` ? Response.json({ ok: true }) : new Response(null, { status: 401 })
  })
  const api = new Api('https://api.example.com/', session => sessions.push(session))
  api.setSession(expired)
  assert.deepEqual(await Promise.all([api.json('/workspaces'), api.json('/workspaces')]), [{ ok: true }, { ok: true }])
  assert.equal(refreshes, 1)
  assert.deepEqual(sessions, [expired, renewed])
})

test('guest authentication and validation errors stay separate from staff refresh tokens', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url, options.headers.Authorization])
    return Response.json({ detail: [{ msg: 'First error' }, { msg: 'Second error' }] }, { status: 401 })
  })
  const api = new Api('https://api.example.com', () => {})
  api.setSession(expired)
  await assert.rejects(api.json('/public/shop/conversation', { token: 'guest-token' }),
    error => error instanceof ApiError && error.status === 401 && error.message === 'First error. Second error')
  assert.deepEqual(calls, [['https://api.example.com/api/v1/public/shop/conversation', 'Bearer guest-token']])
})

test('logout revokes the rotated refresh token when a refresh is already underway', async t => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const sessions = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/auth/refresh')) {
      started.resolve()
      await release.promise
      return Response.json(renewed)
    }
    if (url.endsWith('/auth/logout')) {
      assert.deepEqual(JSON.parse(options.body), { token: renewed.refresh_token })
      return new Response(null, { status: 204 })
    }
    const valid = options.headers.Authorization === `Bearer ${renewed.access_token}`
    return valid ? Response.json({ ok: true }) : new Response(null, { status: 401 })
  })
  const api = new Api('https://api.example.com', session => sessions.push(session))
  api.setSession(expired)
  const request = api.json('/workspaces')
  await started.promise
  const logout = api.logout()
  release.resolve()
  await Promise.all([request, logout])
  assert.equal(sessions.at(-1), null)
})
