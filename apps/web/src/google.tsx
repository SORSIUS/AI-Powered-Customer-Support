import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import type { Session } from '@relaydesk/types'
import { errorText, stored, useSession } from './data'
import { Brand, Spinner } from './ui'

const storageKey = 'relay.google.verifier'

type GoogleExchangeResponse = Session & {
  intent?: 'customer' | 'create_business' | 'join_business'
  next?: string | null
}

async function credentials() {
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)),
    value => value.toString(16).padStart(2, '0')).join('')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return { verifier, challenge }
}

export function GoogleSignIn({
  disabled,
  intent = 'customer',
  nextPath,
}: {
  disabled: boolean
  intent?: 'customer' | 'create_business' | 'join_business'
  nextPath?: string
}) {
  const { api } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const config = useQuery({
    queryKey: ['google-enabled'],
    queryFn: () => api.json<{ enabled: boolean }>('/auth/google', { token: null }),
  })
  if (!config.data?.enabled) return null

  async function start() {
    setBusy(true)
    setError('')
    try {
      const { verifier, challenge } = await credentials()
      stored(storageKey, verifier)
      if (stored(storageKey) !== verifier) throw new Error('Allow browser session storage to continue with Google.')
      const flow = await api.json<{ url: string }>('/auth/google/start', {
        method: 'POST',
        token: null,
        body: { platform: 'web', challenge, intent, next: nextPath || null },
      })
      window.location.assign(flow.url)
    } catch (failure) {
      stored(storageKey, null)
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <button className="secondary" type="button" disabled={disabled || busy} onClick={() => void start()}>
        Continue with Google
      </button>
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  )
}

export function GoogleCallback() {
  const { api, update } = useSession()
  const navigate = useNavigate()
  const [failure, setFailure] = useState('')
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    const hash = new URLSearchParams(window.location.hash.slice(1))
    const verifier = stored(storageKey)
    stored(storageKey, null)
    window.history.replaceState(window.history.state, '', window.location.pathname)
    const code = hash.get('code')
    if (!code || !verifier) {
      setFailure(hash.get('error') === 'cancelled' ? 'Google sign-in was cancelled.' : 'Google sign-in could not be verified. Start again.')
      return
    }
    void api.json<GoogleExchangeResponse>('/auth/google/exchange', { method: 'POST', token: null, body: { code, verifier } })
      .then(result => {
        update(result)
        if (result.next && result.next.startsWith('/') && !result.next.startsWith('//')) {
          navigate(result.next, { replace: true })
          return
        }
        if (result.intent === 'create_business') navigate('/business/create', { replace: true })
        else if (result.intent === 'join_business') navigate('/business/join', { replace: true })
        else if (result.user.default_mode === 'business') navigate('/app', { replace: true })
        else navigate('/customer/dashboard', { replace: true })
      })
      .catch(error => setFailure(errorText(error)))
  }, [api, navigate, update])

  return (
    <main className="auth-layout">
      <Link to="/"><Brand/></Link>
      <section className="card auth-card">
        <h1>Continue with Google</h1>
        {failure ? <><div className="error" role="alert">{failure}</div><Link to="/login">Return to sign-in</Link></>
          : <Spinner text="Signing in…"/>}
      </section>
    </main>
  )
}
