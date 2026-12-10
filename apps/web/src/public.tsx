import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, BookOpen, Headset, LifeBuoy, MessageCircle, Paperclip, Send, ShieldCheck } from 'lucide-react'
import type { Action, GuestHistory, GuestSession, PublicBusiness, Session } from '@relaydesk/types'
import { subscribe } from '@relaydesk/api'
import { base, errorText, stored, useSession } from './data'
import { GoogleSignIn } from './google'
import { Badge, Brand, Load, Messages, Spinner, downloadFile } from './ui'

export function Landing({ features = false }: { features?: boolean }) {
  return <div className="landing">
    <nav className="site-nav"><Link to="/" aria-label="Relaydesk home"><Brand/></Link><Link to="/features">Features</Link><Link to="/login">Sign in</Link><Link className="button primary" to="/register">Get started <ArrowRight size={16}/></Link></nav>
    <main>
      <section className="hero"><div>
        <div className="eyebrow"><span/> CUSTOMER SUPPORT WORKSPACE</div>
        <h1>{features ? 'Tools for every support handoff.' : 'Good support starts with the right answer.'}</h1>
        <p>Give customers answers from your own knowledge base. Bring your team into the conversation when they need a human.</p>
        <div className="hero-actions"><Link className="button primary" to="/register">Create a workspace <ArrowRight size={17}/></Link><Link className="button secondary" to={features ? '/login' : '/features'}>{features ? 'Sign in' : 'Explore features'}</Link></div>
      </div><div className="hero-illustration" aria-label="Relaydesk support workflow">
        <div className="hero-card"><BookOpen/><div><strong>Your knowledge base</strong><p>FAQs, manuals and policies</p></div></div>
        <div className="hero-card"><MessageCircle/><div><strong>Grounded customer answers</strong><p>Business-specific answers with sources</p></div></div>
        <div className="hero-card"><Headset/><div><strong>Human assistance</strong><p>Shared tickets and conversation history</p></div></div>
      </div></section>
      <section className="feature-grid" aria-label="Platform features">
        <article><BookOpen/><h2>Knowledge that stays yours</h2><p>Upload documents or write FAQs. Each workspace has its own searchable library.</p></article>
        <article><LifeBuoy/><h2>One queue for your team</h2><p>Assign tickets, track priorities and take over customer conversations from web or mobile.</p></article>
        <article><ShieldCheck/><h2>Guest support</h2><p>Share a support link or embed chat on your site. Guests can check tickets from their own conversation.</p></article>
      </section>
    </main>
  </div>
}

export function Auth({ mode }: { mode: 'login' | 'register' | 'recover' | 'reset' | 'join' }) {
  const { api, session, update } = useSession()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const [register, setRegister] = useState(mode === 'register')
  const [failure, setFailure] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const emailOnly = mode === 'recover'
  const passwordOnly = mode === 'reset'
  const joining = mode === 'join'
  if (session && ['login', 'register'].includes(mode)) return <Navigate to="/app" replace/>
  const title = joining ? 'Join a workspace' : emailOnly ? 'Recover your account' :
    passwordOnly ? 'Set a new password' : register ? 'Create your account' : 'Welcome back'
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true); setFailure('')
    try {
      if (emailOnly) {
        const result = await api.json<{ message: string }>('/auth/recover', { method: 'POST', body: values, token: null })
        setNotice(result.message)
      } else if (passwordOnly) {
        await api.json('/auth/reset', { method: 'POST', body: { ...values, token }, token: null })
        update(null)
        navigate('/login', { replace: true })
      } else {
        if (!session) {
          const next = await api.json<Session>(register ? '/auth/register' : '/auth/login', {
            method: 'POST', body: { ...values, ...(joining && register ? { invitation: token } : {}) }, token: null,
          })
          update(next)
        }
        if (joining && (!register || session)) await api.json('/workspaces/join', { method: 'POST', body: { token } })
        navigate('/app', { replace: true })
      }
    } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }
  return <main className="auth-layout"><Link to="/"><Brand/></Link><section className="card auth-card">
    <h1>{title}</h1>
    {(joining || passwordOnly) && !token && <div className="error">This link is missing its token.</div>}
    <form className="stack" onSubmit={submit}>
      {register && !session && <label>Name<input required name="name" autoComplete="name" maxLength={120}/></label>}
      {!passwordOnly && !(joining && session) && <label>Email<input required type="email" name="email" autoComplete="email"/></label>}
      {!emailOnly && !(joining && session) && <label>Password<input required type="password" name="password" autoComplete={register || passwordOnly ? 'new-password' : 'current-password'} minLength={register || passwordOnly ? 12 : 1} maxLength={128}/></label>}
      {failure && <div role="alert" className="error">{failure}</div>}
      {notice && <div role="status" className="notice">{notice}</div>}
      <button className="primary" disabled={busy || ((joining || passwordOnly) && !token)}>{busy ? 'Working…' : emailOnly ? 'Send reset link' : passwordOnly ? 'Save password' : joining ? 'Join workspace' : register ? 'Create account' : 'Sign in'}</button>
    </form>
    {(mode === 'login' || mode === 'register') && <GoogleSignIn disabled={busy}/>}
    {joining && !session ? <button className="text-button" onClick={() => setRegister(!register)}>{register ? 'I already have an account' : 'Create an account to join'}</button> :
      <div className="auth-links"><Link to={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create an account'}</Link>{mode === 'login' && <Link to="/recover">Forgot password?</Link>}</div>}
  </section></main>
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
  const history = useQuery({ queryKey: ['guest', code, token], enabled: !!token, refetchInterval: 3500,
    queryFn: () => api.json<GuestHistory>(`${root}/conversation`, { token }) })
  const client = useQueryClient()
  useEffect(() => {
    if (token) return subscribe(base || window.location.origin, `${root}/live`, token,
      () => { void client.invalidateQueries({ queryKey: ['guest', code, token] }) })
  }, [client, code, root, token])
  const run = async (work: () => Promise<void>) => {
    setBusy(true); setFailure(''); setMessage('')
    try { await work() } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }
  const send = (action: Action, ticket_id?: string, text = draft) => {
    if (!text.trim() || busy) return
    if (action !== 'message' && !window.confirm(action === 'request_human' ?
      'Share this conversation with the support team?' : action === 'create_ticket' ? 'Create a support ticket with these details?' : 'Add these details to the selected ticket?')) return
    void run(async () => {
      await api.json(`${root}/conversation/messages`, { method: 'POST', token, body: { body: text, action, ticket_id } })
      setDraft('')
      await history.refetch()
    })
  }
  if (!business.data) return <main className="public-chat"><Load error={business.error}/></main>
  const company = business.data
  return <main className={`public-chat ${params.get('embed') ? 'embedded' : ''}`} style={{ '--brand-accent': company.accent } as CSSProperties}>
    <section className="card chat-card">
      <header className="chat-head">{company.logo_url ? <img src={company.logo_url} alt="" referrerPolicy="no-referrer"/> : <Headset size={29}/>}<div><h1>{company.name} support</h1><p>{history.data?.mode === 'human' ? 'Human support' : company.assistant}</p></div></header>
      <div className="chat-body">
        <p className="welcome">{company.welcome}</p>
        {!token ? <form className="stack" onSubmit={event => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          void run(async () => {
            const result = await api.json<GuestSession>(`${root}/conversations`, { method: 'POST', token: null,
              body: { name: values.get('name') || 'Guest', email: values.get('email') || null } })
            stored(`relay.guest.${code}`, result.token); setToken(result.token)
          })
        }}>
          <label>Name <input name="name" maxLength={120} placeholder="Guest"/></label>
          <label>Email (optional) <input type="email" name="email"/></label>
          <button className="primary" disabled={busy}>Start chat</button>
        </form> : history.data ? <>
          <Messages messages={history.data.messages}
            attachment={item => api.response(`${root}/conversation/attachments/${item.id}`, { token })}
            download={item => void run(async () => {
            await downloadFile(await api.response(`${root}/conversation/attachments/${item.id}`, { token }), item.attachment_name!)
            })}/>
          {!history.data.messages.length && company.suggestions.length > 0 && <div className="row wrap">{company.suggestions.map(text =>
            <button className="secondary" key={text} onClick={() => send('message', undefined, text)} disabled={busy}>{text}</button>)}</div>}
          {!!history.data.tickets.length && <details><summary>Your tickets</summary>{history.data.tickets.map(ticket =>
            <div className="guest-ticket" key={ticket.id}><strong>{ticket.title}</strong><Badge value={ticket.status}/><code>{ticket.id}</code>
              <button className="text-button" disabled={!draft.trim() || busy} onClick={() => send('update_ticket', ticket.id)}>Add drafted details</button></div>)}</details>}
        </> : <><Load error={history.error}/>{history.error && <button className="secondary" onClick={() => {
          stored(`relay.guest.${code}`, null); setToken(null)
        }}>Start a new conversation</button>}</>}
        {failure && <p role="alert" className="error">{failure}</p>}
        {message && <p role="status" className="notice">{message}</p>}
        {busy && <Spinner text="Working…"/>}
      </div>
      {history.data && <div className="chat-compose"><form className="compose" onSubmit={event => { event.preventDefault(); send('message') }}>
        <label className="icon upload" aria-label="Attach a file"><Paperclip size={19}/><input type="file" disabled={busy} accept=".pdf,.txt,.docx,.png,.jpg,.jpeg" onChange={event => {
          const file = event.target.files?.[0]; event.target.value = ''
          if (file) void run(async () => {
            const form = new FormData(); form.append('file', file)
            await api.json(`${root}/conversation/attachments`, { method: 'POST', token, body: form }); await history.refetch()
          })
        }}/></label>
        <input aria-label="Message" placeholder="Write a message…" value={draft} maxLength={4000} onChange={event => setDraft(event.target.value)}/>
        <button className="primary icon" aria-label="Send message" disabled={busy || !draft.trim()}><Send size={18}/></button>
      </form><div className="row wrap"><button className="text-button" disabled={busy || !draft.trim()} onClick={() => send('create_ticket')}>Open ticket</button>
        {history.data.mode !== 'human' && <button className="text-button" disabled={busy} onClick={() => send('request_human', undefined, draft || 'Please connect me with a support representative.')}>Request human</button>}
        {history.data.mode === 'ai' && history.data.messages.at(-1)?.sources.length ? <button className="text-button" disabled={busy} onClick={() => void run(async () => {
          await api.json(`${root}/conversation/outcome`, { token, method: 'POST' }); setMessage('Thanks for confirming.')
        })}>This solved my issue</button> : null}
      </div></div>}
    </section>
  </main>
}
