import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight, BookOpen, Building2, CheckCircle2, Globe, Headset, LifeBuoy,
  Mail, MessageCircle, Paperclip, Phone, Send, ShieldCheck, Ticket as TicketIcon, UserCheck,
} from 'lucide-react'
import {
  businessCategories, ticketRef,
  type Action, type GuestHistory, type GuestSession, type PublicBusiness,
  type PublicBusinessCard, type Session,
} from '@relaydesk/types'
import { subscribe } from '@relaydesk/api'
import { base, errorText, stored, useSession } from './data'
import { GoogleSignIn } from './google'
import { Avatar, Badge, Brand, Empty, Load, Messages, SearchBox, Spinner, downloadFile } from './ui'

type OnboardingIntent = 'customer' | 'create_business' | 'join_business'

function safeNextPath(raw: string | null): string | null {
  if (!raw) return null
  const val = raw.trim()
  if (!val.startsWith('/') || val.startsWith('//') || val.includes('\\')) return null
  return val
}

export function Landing({ features = false }: { features?: boolean }) {
  const { session } = useSession()
  return (
    <div className="landing">
      <nav className="site-nav">
        <Link to="/" aria-label="Relaydesk home"><Brand/></Link>
        <Link to="/businesses">Businesses</Link>
        <Link to="/features">Features</Link>
        {session ? (
          <Link className="button primary" to={session.user.default_mode === 'business' ? '/app' : '/customer/dashboard'}>
            Open dashboard <ArrowRight size={16}/>
          </Link>
        ) : (
          <>
            <Link to="/login">Sign in</Link>
            <Link className="button primary" to="/register">Get started <ArrowRight size={16}/></Link>
          </>
        )}
      </nav>
      <main>
        <section className="hero">
          <div>
            <div className="eyebrow"><span/> TWO-SIDED AI CUSTOMER SUPPORT</div>
            <h1>{features ? 'Tools for customers and support teams.' : 'Good support starts with the right answer.'}</h1>
            <p>Customers discover businesses, get instant AI answers, open tickets, and request calls. Support teams manage every customer relationship in one isolated workspace.</p>
            <div className="hero-actions">
              <Link className="button primary" to="/businesses">Browse businesses <ArrowRight size={17}/></Link>
              <Link className="button secondary" to="/register?intent=create_business">Create a business workspace</Link>
              {!session && <Link className="button secondary" to="/register?intent=customer">Customer sign up</Link>}
            </div>
          </div>
          <div className="hero-illustration" aria-label="Relaydesk support workflow">
            <div className="hero-card"><Building2/><div><strong>Discover registered businesses</strong><p>Browse support portals and channels</p></div></div>
            <div className="hero-card"><MessageCircle/><div><strong>Grounded AI &amp; human handoff</strong><p>Business-specific knowledge with seamless agent escalation</p></div></div>
            <div className="hero-card"><Headset/><div><strong>Tickets, calls &amp; CRM history</strong><p>Persistent customer portal and tenant-isolated team queue</p></div></div>
          </div>
        </section>
        <section className="feature-grid" aria-label="Platform features">
          <article><UserCheck/><h2>Customer portal</h2><p>Track all your tickets across businesses, resume conversations, schedule support calls, and rate resolutions.</p></article>
          <article><BookOpen/><h2>Knowledge that stays isolated</h2><p>Each business workspace owns its own documents, vector collection, AI assistant, and customer CRM records.</p></article>
          <article><LifeBuoy/><h2>Team queue &amp; escalation</h2><p>Invite agents with expiring tokens, assign tickets, manage call requests, and step in from web or mobile.</p></article>
        </section>
      </main>
    </div>
  )
}

export function BusinessDirectory({ embedded = false }: { embedded?: boolean }) {
  const { api } = useSession()
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const params = new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}) })
  const list = useQuery({
    queryKey: ['public-businesses', q, category],
    queryFn: () => api.json<PublicBusinessCard[]>(`/public/businesses?${params}`, { token: null }),
  })
  const content = (
    <div className="stack">
      <div className="filters">
        <SearchBox placeholder="Search businesses by name or topic…" value={q} onChange={setQ}/>
        <select aria-label="Filter by category" value={category} onChange={e => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {businessCategories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
        </select>
      </div>
      {list.data ? list.data.length ? (
        <div className="directory-grid">
          {list.data.map(biz => (
            <article className="card directory-card" key={biz.id} style={{ '--brand-accent': biz.accent } as CSSProperties}>
              <div className="row spread">
                <div className="row">
                  {biz.logo_url ? <img className="biz-logo" src={biz.logo_url} alt="" referrerPolicy="no-referrer"/> : <Avatar name={biz.name}/>}
                  <div className="directory-heading">
                    <Link to={`/businesses/${biz.code}`}><strong>{biz.name}</strong></Link>
                    <small>{biz.category}</small>
                  </div>
                </div>
                {biz.verified && <span className="badge badge-resolved"><CheckCircle2 size={12}/> Verified</span>}
              </div>
              <p className="muted">{biz.description || 'Customer support portal and knowledge assistant.'}</p>
              <div className="row wrap">
                {biz.channels?.chat !== false && <span className="badge">{biz.channels?.ai === false ? 'Support Chat' : 'AI Chat'}</span>}
                {biz.channels?.tickets !== false && <span className="badge">Tickets</span>}
                {biz.channels?.calls !== false && <span className="badge">Support Calls</span>}
              </div>
              <div className="row spread">
                <Link className="button primary" to={`/businesses/${biz.code}`}>Open support portal</Link>
                {biz.channels?.chat !== false && <Link className="text-button" to={`/chat/${biz.code}`}>Guest chat</Link>}
              </div>
            </article>
          ))}
        </div>
      ) : <section className="card"><Empty>No public businesses match your search yet.</Empty></section> : <Load error={list.error} retry={() => void list.refetch()}/>}
    </div>
  )
  if (embedded) return content
  return (
    <div className="landing">
      <nav className="site-nav">
        <Link to="/" aria-label="Relaydesk home"><Brand/></Link>
        <Link to="/businesses">Businesses</Link>
        <Link to="/customer/dashboard">Customer portal</Link>
        <Link className="button primary" to="/register">Get started</Link>
      </nav>
      <main className="stack" style={{ paddingTop: 28 }}>
        <header className="page-title">
          <div><h1>Registered Business Directory</h1><p>Find a business to start a support chat, open a ticket, or request a support call.</p></div>
          <Link className="button secondary" to="/register?intent=create_business">Register your business</Link>
        </header>
        {content}
      </main>
    </div>
  )
}

export function BusinessPublicProfile() {
  const { slug = '' } = useParams()
  const { api, session, ready } = useSession()
  const navigate = useNavigate()
  const [mode, setMode] = useState<'none' | 'ticket' | 'call'>('none')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const business = useQuery({
    queryKey: ['public', slug],
    queryFn: () => api.json<PublicBusiness>(`/public/${encodeURIComponent(slug)}`, { token: null }),
  })

  async function startAuthenticatedChat() {
    if (!session) {
      navigate(`/login?next=${encodeURIComponent(`/businesses/${slug}`)}`)
      return
    }
    setBusy(true); setFailure('')
    try {
      const conv = await api.json<{ id: string }>(`/customer/businesses/${encodeURIComponent(slug)}/conversations`, { method: 'POST' })
      navigate(`/customer/conversations/${conv.id}`)
    } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }

  async function submitTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true); setFailure('')
    try {
      const ticket = await api.json<{ id: string }>(`/customer/businesses/${encodeURIComponent(slug)}/tickets`, { method: 'POST', body })
      navigate(`/customer/tickets/${ticket.id}`)
    } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }

  async function submitCall(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true); setFailure('')
    try {
      await api.json(`/customer/businesses/${encodeURIComponent(slug)}/calls`, { method: 'POST', body })
      navigate('/customer/calls')
    } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }

  if (!business.data) return <main className="public-chat"><Load error={business.error}/></main>
  const biz = business.data

  return (
    <div className="landing">
      <nav className="site-nav">
        <Link to="/" aria-label="Relaydesk home"><Brand/></Link>
        <Link to="/businesses">All businesses</Link>
        {session ? <Link to="/customer/dashboard">Customer portal</Link> : <Link to="/login">Sign in</Link>}
      </nav>
      <main className="stack" style={{ paddingTop: 28, '--brand-accent': biz.accent } as CSSProperties}>
        <section className="card chat-card">
          <header className="chat-head">
            {biz.logo_url ? <img src={biz.logo_url} alt="" referrerPolicy="no-referrer"/> : <Headset size={29}/>}
            <div style={{ flex: 1 }}>
              <div className="row wrap">
                <h1>{biz.name}</h1>
                {biz.verified && <span className="badge badge-resolved">Verified</span>}
              </div>
              <p>{biz.category}{biz.support_hours ? ` · ${biz.support_hours}` : ''}</p>
            </div>
          </header>
          <div className="section stack">
            <p>{biz.description || 'Welcome to our customer support portal.'}</p>
            <div className="row wrap muted">
              {biz.email && <span className="row"><Mail size={15}/> {biz.email}</span>}
              {biz.phone && <span className="row"><Phone size={15}/> {biz.phone}</span>}
              {biz.website_url && <a className="row" href={biz.website_url} target="_blank" rel="noreferrer"><Globe size={15}/> Website</a>}
            </div>
            <div className="row wrap">
              <button className="primary" disabled={busy || !ready} onClick={() => void startAuthenticatedChat()}>
                <MessageCircle size={17}/> {session ? 'Start AI / Support Chat' : 'Sign in for tracked chat'}
              </button>
              {biz.channels?.tickets !== false && (
                <button className="secondary" disabled={busy || !ready} onClick={() => {
                  if (!session) navigate(`/login?next=${encodeURIComponent(`/businesses/${slug}`)}`)
                  else setMode(mode === 'ticket' ? 'none' : 'ticket')
                }}><TicketIcon size={17}/> Create support ticket</button>
              )}
              {biz.channels?.calls !== false && (
                <button className="secondary" disabled={busy || !ready} onClick={() => {
                  if (!session) navigate(`/login?next=${encodeURIComponent(`/businesses/${slug}`)}`)
                  else setMode(mode === 'call' ? 'none' : 'call')
                }}><Phone size={17}/> Request support call</button>
              )}
              <Link className="button secondary" to={`/chat/${biz.code}`}>Quick guest chat</Link>
            </div>
            {failure && <p className="error" role="alert">{failure}</p>}
          </div>
        </section>

        {mode === 'ticket' && session && (
          <section className="card section stack">
            <h2>Submit a support ticket to {biz.name}</h2>
            <form className="stack" onSubmit={submitTicket}>
              <label>Subject<input name="title" required minLength={3} maxLength={160} placeholder="Brief summary of your issue"/></label>
              <label>Category<select name="category" defaultValue="General Inquiry">
                {['General Inquiry', 'Product Issue', 'Payment and Billing', 'Shipping and Delivery', 'Return and Refund', 'Technical Support', 'Complaint', 'Other'].map(c => <option key={c}>{c}</option>)}
              </select></label>
              <label>Priority<select name="priority" defaultValue="medium">
                <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option>
              </select></label>
              <label>Description<textarea name="description" required maxLength={4000} rows={4} placeholder="Describe what happened and what you need help with…"/></label>
              <div className="row"><button className="primary" disabled={busy}>Submit ticket</button><button type="button" className="secondary" onClick={() => setMode('none')}>Cancel</button></div>
            </form>
          </section>
        )}

        {mode === 'call' && session && (
          <section className="card section stack">
            <h2>Request a support call with {biz.name}</h2>
            <form className="stack" onSubmit={submitCall}>
              <label>Call topic<input name="topic" required minLength={3} maxLength={160} placeholder="e.g. Order replacement consultation"/></label>
              <label>Preferred time window<input name="preferred_time" maxLength={120} placeholder="e.g. Tomorrow 2:00 PM – 4:00 PM EST"/></label>
              <label>Phone number (optional)<input name="customer_phone" maxLength={40} placeholder="+1 555 0100"/></label>
              <label>Notes<textarea name="notes" maxLength={1500} rows={3} placeholder="Context for the support agent…"/></label>
              <div className="row"><button className="primary" disabled={busy}>Request call</button><button type="button" className="secondary" onClick={() => setMode('none')}>Cancel</button></div>
            </form>
          </section>
        )}
      </main>
    </div>
  )
}

export function Auth({ mode }: { mode: 'login' | 'register' | 'recover' | 'reset' | 'join' }) {
  const { api, session, ready, update } = useSession()
  const navigate = useNavigate()
  const { token: paramToken } = useParams()
  const [params] = useSearchParams()
  const initialToken = paramToken || params.get('token') || ''
  const [inviteCode, setInviteCode] = useState(initialToken)
  const initialIntent = (params.get('intent') as OnboardingIntent) || (mode === 'join' ? 'join_business' : 'customer')
  const [intent, setIntent] = useState<OnboardingIntent>(
    ['customer', 'create_business', 'join_business'].includes(initialIntent) ? initialIntent : 'customer',
  )
  const [register, setRegister] = useState(mode === 'register')
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const nextPath = safeNextPath(params.get('next'))

  const invitePreview = useQuery({
    queryKey: ['invite-preview', inviteCode.trim()],
    enabled: (mode === 'join' || intent === 'join_business') && inviteCode.trim().length >= 6,
    queryFn: () => api.json<{ business_name: string; business_code: string; role: string; email_restricted: boolean }>(
      `/workspaces/invitations/${encodeURIComponent(inviteCode.trim())}`, { token: null },
    ),
  })

  if (!ready) return <main className="auth-layout"><Link to="/"><Brand/></Link><Load/></main>

  const emailOnly = mode === 'recover'
  const passwordOnly = mode === 'reset'
  const joining = mode === 'join' || intent === 'join_business'

  if (session && ['login', 'register'].includes(mode) && !joining && intent === 'customer') {
    if (nextPath) return <Navigate to={nextPath} replace/>
    return <Navigate to={session.user.default_mode === 'business' ? '/app' : '/customer/dashboard'} replace/>
  }
  if (session && mode === 'register' && intent === 'create_business') {
    return <Navigate to="/business/create" replace/>
  }

  const title = mode === 'join'
    ? 'Join a business workspace'
    : emailOnly
      ? 'Recover your account'
      : passwordOnly
        ? 'Set a new password'
        : register
          ? 'Create your account'
          : 'Welcome back'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true); setFailure('')
    try {
      if (emailOnly) {
        const result = await api.json<{ message: string }>('/auth/recover', { method: 'POST', body: values, token: null })
        setNotice(result.message)
      } else if (passwordOnly) {
        await api.json('/auth/reset', { method: 'POST', body: { ...values, token: inviteCode }, token: null })
        update(null)
        navigate('/login', { replace: true })
      } else {
        let activeSession = session
        if (!activeSession) {
          const defaultMode = intent === 'customer' ? 'customer' : 'business'
          const payload = {
            ...values,
            ...(register ? { default_mode: defaultMode } : {}),
            ...(joining && register && inviteCode.trim() ? { invitation: inviteCode.trim() } : {}),
          }
          activeSession = await api.json<Session>(register ? '/auth/register' : '/auth/login', {
            method: 'POST', body: payload, token: null,
          })
          update(activeSession)
        }
        if (joining && (!register || session)) {
          if (!inviteCode.trim()) throw new Error('Enter your workspace invitation code or token.')
          await api.json('/workspaces/join', { method: 'POST', body: { token: inviteCode.trim() } })
          navigate('/app', { replace: true })
          return
        }
        if (nextPath) { navigate(nextPath, { replace: true }); return }
        if (intent === 'create_business') navigate('/business/create', { replace: true })
        else if (intent === 'join_business') navigate('/app', { replace: true })
        else if (!register && activeSession.user.default_mode === 'business') navigate('/app', { replace: true })
        else navigate('/customer/dashboard', { replace: true })
      }
    } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }

  return (
    <main className="auth-layout">
      <Link to="/"><Brand/></Link>
      <section className="card auth-card">
        <h1>{title}</h1>

        {(mode === 'login' || mode === 'register') && (
          <div className="intent-picker" role="group" aria-label="Choose how to continue">
            <button type="button" className={intent === 'customer' ? 'intent-option active' : 'intent-option'}
              onClick={() => setIntent('customer')}>
              <strong>Continue as a Customer</strong>
              <small>Browse businesses, chat, and track support tickets</small>
            </button>
            <button type="button" className={intent === 'create_business' ? 'intent-option active' : 'intent-option'}
              onClick={() => setIntent('create_business')}>
              <strong>Create a Business Workspace</strong>
              <small>Set up your company portal, AI assistant &amp; team</small>
            </button>
            <button type="button" className={intent === 'join_business' ? 'intent-option active' : 'intent-option'}
              onClick={() => setIntent('join_business')}>
              <strong>Join an Existing Business Workspace</strong>
              <small>Use an invitation link or code from your team</small>
            </button>
          </div>
        )}

        {(mode === 'join' || passwordOnly) && !inviteCode.trim() && (
          <div className="error">This link is missing its token. Paste your invitation or reset token below.</div>
        )}

        {invitePreview.data && (
          <div className="notice">
            Invitation to <strong>{invitePreview.data.business_name}</strong> (@{invitePreview.data.business_code}) as <strong>{invitePreview.data.role}</strong>
          </div>
        )}

        <form className="stack" onSubmit={submit}>
          {register && !session && <label>Name<input required name="name" autoComplete="name" maxLength={120}/></label>}
          {!passwordOnly && !(joining && session) && !session && (
            <label>Email<input required type="email" name="email" autoComplete="email"/></label>
          )}
          {!emailOnly && !(joining && session) && !session && (
            <label>Password<input required type="password" name="password"
              autoComplete={register || passwordOnly ? 'new-password' : 'current-password'}
              minLength={register || passwordOnly ? 12 : 1} maxLength={128}/></label>
          )}
          {(joining || passwordOnly) && (
            <label>{passwordOnly ? 'Reset token' : 'Invitation token or code'}
              <input required value={inviteCode} onChange={e => setInviteCode(e.target.value)}
                placeholder={passwordOnly ? 'Paste reset token' : 'Paste invitation token or code'}/>
            </label>
          )}
          {failure && <div role="alert" className="error">{failure}</div>}
          {notice && <div role="status" className="notice">{notice}</div>}
          <button className="primary" disabled={busy || ((joining || passwordOnly) && !inviteCode.trim())}>
            {busy ? 'Working…' : emailOnly ? 'Send reset link' : passwordOnly ? 'Save password'
              : joining ? 'Join workspace' : register
                ? (intent === 'create_business' ? 'Create account & continue' : 'Create customer account')
                : 'Sign in'}
          </button>
        </form>

        {(mode === 'login' || mode === 'register') && !session && (
          <GoogleSignIn disabled={busy} intent={intent} nextPath={nextPath || undefined}/>
        )}

        {joining && !session ? (
          <button className="text-button" onClick={() => setRegister(!register)}>
            {register ? 'I already have an account' : 'Create an account to join'}
          </button>
        ) : (
          <div className="auth-links">
            <Link to={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create an account'}</Link>
            {mode === 'login' && <Link to="/recover">Forgot password?</Link>}
          </div>
        )}
      </section>
    </main>
  )
}

export function PublicChat() {
  const { code = '' } = useParams()
  return <Chat key={code} code={code}/>
}

function Chat({ code }: { code: string }) {
  const { api } = useSession()
  const [params] = useSearchParams()
  const root = `/public/${encodeURIComponent(code)}`
  const [token, setToken] = useState(stored(`relay.guest.${code}`))
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [message, setMessage] = useState('')
  const business = useQuery({ queryKey: ['public', code], queryFn: () => api.json<PublicBusiness>(root, { token: null }) })
  const history = useQuery({
    queryKey: ['guest', code, token],
    enabled: !!token,
    refetchInterval: 3500,
    queryFn: () => api.json<GuestHistory>(`${root}/conversation`, { token }),
  })
  const client = useQueryClient()
  useEffect(() => {
    if (token) {
      return subscribe(base || window.location.origin, `${root}/live`, token, () => {
        void client.invalidateQueries({ queryKey: ['guest', code, token] })
      })
    }
  }, [client, code, root, token])
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setFailure(''); setMessage('')
    try { await work() } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }
  const send = (action: Action, ticket_id?: string, text = draft) => {
    if (!text.trim() || busy) return
    if (action !== 'message' && (action !== 'create_ticket' || draft.trim()) && !window.confirm(action === 'request_human'
      ? 'Share this conversation with the support team?'
      : action === 'create_ticket' ? 'Create a support ticket with these details?' : 'Add these details to the selected ticket?')) return
    void run(async () => {
      await api.json(`${root}/conversation/messages`, { method: 'POST', token, body: { body: text, action, ticket_id } })
      setDraft('')
      await history.refetch()
    })
  }
  if (!business.data) return <main className="public-chat"><Load error={business.error}/></main>
  const company = business.data
  return (
    <main className={`public-chat ${params.get('embed') ? 'embedded' : ''}`} style={{ '--brand-accent': company.accent } as CSSProperties}>
      <section className="card chat-card">
        <header className="chat-head">
          {company.logo_url ? <img src={company.logo_url} alt="" referrerPolicy="no-referrer"/> : <Headset size={29}/>}
          <div style={{ flex: 1 }}>
            <h1>{company.name} support</h1>
            <p>{history.data?.mode === 'human' ? 'Human support' : company.assistant}</p>
          </div>
          {!params.get('embed') && <Link className="button secondary" to={`/businesses/${code}`}>Profile</Link>}
        </header>
        <div className="chat-body">
          <p className="welcome">{company.welcome}</p>
          {!token ? (
            <form className="stack" onSubmit={event => {
              event.preventDefault()
              const values = new FormData(event.currentTarget)
              void run(async () => {
                const result = await api.json<GuestSession>(`${root}/conversations`, {
                  method: 'POST', token: null,
                  body: { name: values.get('name') || 'Guest', email: values.get('email') || null },
                })
                stored(`relay.guest.${code}`, result.token); setToken(result.token)
              })
            }}>
              <label>Name <input name="name" maxLength={120} placeholder="Guest"/></label>
              <label>Email (optional) <input type="email" name="email"/></label>
              <button className="primary" disabled={busy}>Start chat</button>
            </form>
          ) : history.data ? (
            <>
              <Messages
                messages={history.data.messages}
                attachment={item => api.response(`${root}/conversation/attachments/${item.id}`, { token })}
                download={item => void run(async () => {
                  await downloadFile(await api.response(`${root}/conversation/attachments/${item.id}`, { token }), item.attachment_name!)
                })}
              />
              {!history.data.messages.length && company.suggestions.length > 0 && (
                <div className="row wrap">
                  {company.suggestions.map(text => (
                    <button className="secondary" key={text} onClick={() => send('message', undefined, text)} disabled={busy}>{text}</button>
                  ))}
                </div>
              )}
              {!!history.data.tickets.length && (
                <details>
                  <summary>Your tickets</summary>
                  {history.data.tickets.map(ticket => (
                    <div className="guest-ticket" key={ticket.id}>
                      <strong>{ticket.title}</strong>
                      <div className="row"><Badge value={ticket.status}/><code>{ticketRef(ticket)}</code></div>
                      <button className="text-button" disabled={!draft.trim() || busy} onClick={() => send('update_ticket', ticket.id)}>
                        Add drafted details
                      </button>
                    </div>
                  ))}
                </details>
              )}
            </>
          ) : (
            <>
              <Load error={history.error}/>
              {history.error && (
                <button className="secondary" onClick={() => { stored(`relay.guest.${code}`, null); setToken(null) }}>
                  Start a new conversation
                </button>
              )}
            </>
          )}
          {failure && <p role="alert" className="error">{failure}</p>}
          {message && <p role="status" className="notice">{message}</p>}
          {busy && <Spinner text="Working…"/>}
        </div>
        {history.data && (
          <div className="chat-compose">
            <form className="compose" onSubmit={event => { event.preventDefault(); send('message') }}>
              <label className="icon upload" aria-label="Attach a file">
                <Paperclip size={19}/>
                <input type="file" disabled={busy} accept=".pdf,.txt,.docx,.png,.jpg,.jpeg" onChange={event => {
                  const file = event.target.files?.[0]; event.target.value = ''
                  if (file) void run(async () => {
                    const form = new FormData(); form.append('file', file)
                    await api.json(`${root}/conversation/attachments`, { method: 'POST', token, body: form }); await history.refetch()
                  })
                }}/>
              </label>
              <input aria-label="Message" placeholder="Write a message…" value={draft} maxLength={4000} onChange={event => setDraft(event.target.value)}/>
              <button className="primary icon" aria-label="Send message" disabled={busy || !draft.trim()}><Send size={18}/></button>
            </form>
            <div className="row wrap">
              <button className="text-button" disabled={busy} onClick={() => send('create_ticket', undefined, draft.trim() || 'Open a ticket')}>
                {busy ? 'Please wait…' : 'Open ticket'}
              </button>
              {history.data.mode !== 'human' && (
                <button className="text-button" disabled={busy} onClick={() => send('request_human', undefined, draft || 'Please connect me with a support representative.')}>
                  Request human
                </button>
              )}
              {history.data.mode === 'ai' && history.data.messages.at(-1)?.sources.length ? (
                <button className="text-button" disabled={busy} onClick={() => void run(async () => {
                  await api.json(`${root}/conversation/outcome`, { token, method: 'POST' }); setMessage('Thanks for confirming.')
                })}>This solved my issue</button>
              ) : null}
            </div>
          </div>
        )}
      </section>
    </main>
  )
}
