import { useContext, useState, type FormEvent } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell, Building2, Compass, History, LayoutDashboard, LogOut, MessageSquare,
  Paperclip, Phone, Send, Settings, Star, Ticket as TicketIcon, User as UserIcon,
} from 'lucide-react'
import {
  label, needsTicketConfirmation, statuses, ticketRef,
  type Action, type Alert, type CallRequest, type CustomerConversationDetail,
  type CustomerConversationSummary, type CustomerOverview, type CustomerPreferences,
  type CustomerTicketDetail, type PublicBusinessCard, type Ticket, type User, type Workspace,
} from '@relaydesk/types'
import {
  date, errorText, ToastContext, useCustomerActions, useCustomerLive,
  useCustomerQuery, useSession,
} from './data'
import { BusinessDirectory } from './public'
import { Avatar, Badge, Brand, Empty, Load, Messages, PageTitle, SearchBox, Spinner, WorkspaceSwitcher, downloadFile } from './ui'

const customerLinks = [
  ['dashboard', 'Overview', LayoutDashboard],
  ['businesses', 'Discover Businesses', Compass],
  ['tickets', 'My Tickets', TicketIcon],
  ['messages', 'Messages', MessageSquare],
  ['calls', 'Support Calls', Phone],
  ['notifications', 'Notifications', Bell],
  ['history', 'Support History', History],
  ['profile', 'My Profile', UserIcon],
  ['settings', 'Account Settings', Settings],
] as const

export function CustomerPortal() {
  const { api, session, ready } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const show = useContext(ToastContext)
  useCustomerLive()

  const spaces = useQuery({
    queryKey: ['workspaces', session?.user.id],
    enabled: !!session,
    queryFn: () => api.json<Workspace[]>('/workspaces'),
  })
  const alerts = useCustomerQuery<Alert[]>('/notifications')

  if (!ready) return <main className="auth-layout"><Link to="/"><Brand/></Link><Load/></main>
  if (!session) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace/>

  const unread = alerts.data?.filter(a => !a.read).length ?? 0
  const currentTab = customerLinks.find(([seg]) => location.pathname.startsWith(`/customer/${seg}`))?.[1] || 'Customer Portal'

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link to="/customer/dashboard"><Brand/></Link>
        <div className="stack" style={{ gap: 6 }}>
          <small style={{ color: 'var(--overviewMuted)', paddingLeft: 6 }}>CUSTOMER PORTAL</small>
          {spaces.data && spaces.data.length > 0 ? (
            <WorkspaceSwitcher label="Switch mode" title="Switch to Business" icon={<Building2 size={16} aria-hidden/>}
              options={[
                ...spaces.data.map(space => ({ value: `/business/${space.code}/dashboard`, label: `${space.name} (${space.role})` })),
                { value: '/business/create', label: 'Create workspace', action: 'create' },
                { value: '/business/join', label: 'Join workspace', action: 'join' },
              ]} onSelect={navigate}/>
          ) : (
            <div className="row wrap" style={{ paddingInline: 4 }}>
              <Link className="button sidebar-action" to="/business/create">
                <Building2 size={14}/> Create a business
              </Link>
            </div>
          )}
        </div>
        <nav aria-label="Customer navigation">
          {customerLinks.map(([segment, title, Icon]) => (
            <NavLink key={segment} to={`/customer/${segment}`}>
              <Icon size={18} aria-hidden/><span>{title}</span>
              {segment === 'notifications' && unread > 0 && <span className="pill-count">{unread}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button onClick={() => void api.logout().catch(err => show(errorText(err), 'error'))}>
            <LogOut size={17}/> Sign out
          </button>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <span>Customer Portal <span className="crumb">/</span> {currentTab}</span>
          <div className="row">
            <Link className="button secondary" to="/customer/businesses"><Compass size={16}/> Find a business</Link>
            <Link className="icon alerts-button" aria-label={`Notifications, ${unread} unread`} to="/customer/notifications">
              <Bell size={19}/>{unread > 0 && <i/>}
            </Link>
            <Avatar name={session.user.name}/>
          </div>
        </header>
        <main className="workspace">
          <Routes>
            <Route index element={<Navigate to="dashboard" replace/>}/>
            <Route path="dashboard" element={<CustomerDashboard/>}/>
            <Route path="businesses" element={<CustomerBusinesses/>}/>
            <Route path="tickets" element={<CustomerTickets/>}/>
            <Route path="tickets/:ticketId" element={<CustomerTicketView/>}/>
            <Route path="messages" element={<CustomerMessages/>}/>
            <Route path="conversations/:conversationId" element={<CustomerConversationView/>}/>
            <Route path="calls" element={<CustomerCalls/>}/>
            <Route path="notifications" element={<CustomerNotifications/>}/>
            <Route path="history" element={<CustomerHistory/>}/>
            <Route path="profile" element={<CustomerProfile/>}/>
            <Route path="settings" element={<CustomerSettings/>}/>
            <Route path="*" element={<Navigate to="dashboard" replace/>}/>
          </Routes>
        </main>
      </div>
    </div>
  )
}

function CustomerDashboard() {
  const data = useCustomerQuery<CustomerOverview>('/overview')
  if (!data.data) return <Load error={data.error}/>
  const ov = data.data
  const tiles = [
    ['Open tickets', ov.stats.open_tickets, TicketIcon],
    ['Awaiting your reply', ov.stats.awaiting_response, MessageSquare],
    ['Resolved tickets', ov.stats.resolved_tickets, Star],
    ['Conversations', ov.stats.conversations, MessageSquare],
    ['Active call requests', ov.stats.active_calls, Phone],
    ['Unread notifications', ov.stats.unread_notifications, Bell],
  ] as const

  return (
    <div className="stack">
      <PageTitle overview title="Customer overview" text="Track your tickets, conversations, support calls, and contacted businesses.">
        <Link className="button primary" to="/customer/businesses">Discover businesses</Link>
      </PageTitle>
      <div className="metric-grid">
        {tiles.map(([title, count, Icon]) => (
          <article className="card metric" key={title}><span className="metric-icon"><Icon size={18} aria-hidden/></span><span>{title}</span><strong>{count}</strong></article>
        ))}
      </div>
      <div className="dashboard-grid">
        <section className="card section stack">
          <div className="row spread"><h2>Recent tickets</h2><Link to="/customer/tickets">View all</Link></div>
          {ov.recent_tickets.length ? (
            <ul className="plain-list stack">
              {ov.recent_tickets.map(t => (
                <li key={t.id} className="row spread">
                  <Link to={`/customer/tickets/${t.id}`}><strong>{ticketRef(t)}</strong> · {t.title}</Link>
                  <Badge value={t.status}/>
                </li>
              ))}
            </ul>
          ) : <Empty>No support tickets yet. Discover a business to get help.</Empty>}
        </section>
        <section className="card section stack">
          <div className="row spread"><h2>Recent conversations</h2><Link to="/customer/messages">View all</Link></div>
          {ov.recent_conversations.length ? (
            <ul className="plain-list stack">
              {ov.recent_conversations.map(c => (
                <li key={c.id} className="row spread">
                  <Link to={`/customer/conversations/${c.id}`}>{c.business_name || 'Business'}</Link>
                  <Badge value={c.mode}/>
                </li>
              ))}
            </ul>
          ) : <Empty>No support conversations yet.</Empty>}
        </section>
        <section className="card section stack">
          <div className="row spread"><h2>Upcoming &amp; active calls</h2><Link to="/customer/calls">Manage calls</Link></div>
          {ov.upcoming_calls.length ? (
            <ul className="plain-list stack">
              {ov.upcoming_calls.map(c => (
                <li key={c.id} className="row spread">
                  <span><strong>{c.topic}</strong> <small className="muted">({c.business_name})</small></span>
                  <Badge value={c.status}/>
                </li>
              ))}
            </ul>
          ) : <Empty>No active call requests.</Empty>}
        </section>
        <section className="card section stack">
          <h2>Recently contacted businesses</h2>
          {ov.contacted_businesses.length ? (
            <ul className="plain-list stack">
              {ov.contacted_businesses.map(b => (
                <li key={b.id} className="row spread">
                  <Link to={`/businesses/${b.code}`}><strong>{b.name}</strong></Link>
                  <small className="muted">{b.category}</small>
                </li>
              ))}
            </ul>
          ) : <Empty>Contact a registered business to see it here.</Empty>}
        </section>
      </div>
    </div>
  )
}

function CustomerBusinesses() {
  return (
    <div className="stack">
      <PageTitle title="Discover Businesses" text="Browse registered businesses and start a chat, submit a ticket, or request a call."/>
      <BusinessDirectory embedded/>
    </div>
  )
}

function CustomerTickets() {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const params = new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}) })
  const list = useCustomerQuery<Ticket[]>(`/tickets?${params}`)
  return (
    <div className="stack">
      <PageTitle title="My Tickets" text="Track every support request you have opened across businesses.">
        <Link className="button primary" to="/customer/businesses">Open new ticket</Link>
      </PageTitle>
      <section className="card table-card">
        <header>
          <div className="filters">
            <SearchBox placeholder="Search by reference (e.g. TKT-A1B2) or subject…" value={q} onChange={setQ}/>
            <select aria-label="Filter status" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {statuses.map(s => <option key={s} value={s}>{label(s)}</option>)}
            </select>
          </div>
        </header>
        {list.data ? list.data.length ? (
          <div className="table-scroll">
            <table>
              <thead><tr><th>Reference</th><th>Subject</th><th>Business</th><th>Priority</th><th>Status</th><th>Updated</th></tr></thead>
              <tbody>
                {list.data.map(t => (
                  <tr key={t.id}>
                    <td><code>{ticketRef(t)}</code></td>
                    <td><Link to={`/customer/tickets/${t.id}`}><strong>{t.title}</strong></Link></td>
                    <td>{t.business_name || t.business_code}</td>
                    <td><Badge value={t.priority}/></td>
                    <td><Badge value={t.status}/></td>
                    <td>{date(t.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No tickets found.</Empty> : <Load error={list.error}/>}
      </section>
    </div>
  )
}

function CustomerTicketView() {
  const { ticketId = '' } = useParams()
  const { api } = useSession()
  const { go, busy } = useCustomerActions()
  const detail = useCustomerQuery<CustomerTicketDetail>(`/tickets/${ticketId}`)
  const [reply, setReply] = useState('')
  const [rating, setRating] = useState(5)
  const [comment, setComment] = useState('')
  const show = useContext(ToastContext)

  if (!detail.data) return <Load error={detail.error}/>
  const ticket = detail.data

  return (
    <div className="stack">
      <PageTitle title={`${ticketRef(ticket)} · ${ticket.title}`} text={`${ticket.business?.name || 'Business'} · ${ticket.category}`}>
        <div className="row">
          <Badge value={ticket.priority}/>
          <Badge value={ticket.status}/>
          {(ticket.status === 'resolved' || ticket.status === 'closed') && (
            <button className="secondary" disabled={busy} onClick={() => void go(`/tickets/${ticket.id}/reopen`, 'POST', undefined, 'Ticket reopened')}>
              Reopen ticket
            </button>
          )}
        </div>
      </PageTitle>

      {needsTicketConfirmation(ticket.status) && (
        <section className="card section stack">
          <h2>{ticket.status === 'confirm_closure' ? 'Can we close this ticket?' : 'Is your issue resolved?'}</h2>
          <p>The support team is waiting for your confirmation.</p>
          <div className="row wrap">
            <button className="primary" disabled={busy} onClick={() => void go(
              `/tickets/${ticket.id}/confirmation`, 'POST', { status: ticket.status, accepted: true }, 'Confirmation sent',
            )}>{ticket.status === 'confirm_closure' ? 'Yes, close ticket' : 'Yes, issue resolved'}</button>
            <button className="secondary" disabled={busy} onClick={() => void go(
              `/tickets/${ticket.id}/confirmation`, 'POST', { status: ticket.status, accepted: false }, 'Ticket returned to support',
            )}>I still need help</button>
          </div>
        </section>
      )}

      <div className="dashboard-grid align-top">
        <section className="card section stack">
          <h2>Conversation</h2>
          <p className="muted">{ticket.description}</p>
          <Messages
            messages={ticket.messages}
            attachment={msg => api.response(`/customer/conversations/${ticket.conversation_id}/attachments/${msg.id}`)}
            download={async msg => {
              try { await downloadFile(await api.response(`/customer/conversations/${ticket.conversation_id}/attachments/${msg.id}`), msg.attachment_name!) }
              catch (e) { show(errorText(e), 'error') }
            }}
          />
          <form className="compose" onSubmit={async e => {
            e.preventDefault()
            if (await go(`/tickets/${ticket.id}/messages`, 'POST', { body: reply }, 'Reply sent')) setReply('')
          }}>
            <label className="icon upload" aria-label="Attach file">
              <Paperclip size={19}/>
              <input type="file" disabled={busy} accept=".pdf,.txt,.docx,.png,.jpg,.jpeg" onChange={e => {
                const file = e.target.files?.[0]; e.target.value = ''
                if (file) {
                  const form = new FormData(); form.append('file', file)
                  void go(`/tickets/${ticket.id}/attachments`, 'POST', form, 'Attachment uploaded')
                }
              }}/>
            </label>
            <input required value={reply} onChange={e => setReply(e.target.value)} placeholder="Add a reply to this ticket…" maxLength={4000}/>
            <button className="primary icon" disabled={busy || !reply.trim()} aria-label="Send reply"><Send size={17}/></button>
          </form>
        </section>

        <div className="stack">
          <section className="card section stack">
            <h2>Ticket updates</h2>
            {ticket.activity.length ? (
              <ul className="activity">
                {ticket.activity.map(item => (
                  <li key={item.id}><small>{label(item.kind)} · {date(item.created_at)}</small><p>{item.body}</p></li>
                ))}
              </ul>
            ) : <Empty>No activity recorded yet.</Empty>}
          </section>

          {(ticket.status === 'resolved' || ticket.status === 'closed') && (
            <section className="card section stack">
              <h2>Rate this resolution</h2>
              {ticket.satisfaction_rating ? (
                <p>You rated this <strong>{ticket.satisfaction_rating}/5</strong>{ticket.satisfaction_comment ? `: “${ticket.satisfaction_comment}”` : '.'}</p>
              ) : (
                <form className="stack" onSubmit={async e => {
                  e.preventDefault()
                  await go(`/tickets/${ticket.id}/feedback`, 'POST', { rating, comment }, 'Thanks for your feedback!')
                }}>
                  <label>Rating (1–5)
                    <select value={rating} onChange={e => setRating(Number(e.target.value))}>
                      {[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} / 5</option>)}
                    </select>
                  </label>
                  <label>Feedback<textarea value={comment} onChange={e => setComment(e.target.value)} maxLength={1000}/></label>
                  <button className="primary" disabled={busy}>Submit feedback</button>
                </form>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

function CustomerMessages() {
  const list = useCustomerQuery<CustomerConversationSummary[]>('/conversations')
  return (
    <div className="stack">
      <PageTitle title="Messages" text="Continue your AI or human support conversations with businesses.">
        <Link className="button primary" to="/customer/businesses">Start new chat</Link>
      </PageTitle>
      <section className="card section stack">
        {list.data ? list.data.length ? list.data.map(conv => (
          <Link key={conv.id} to={`/customer/conversations/${conv.id}`} className="inbox-row">
            <Avatar name={conv.business_name}/>
            <span style={{ flex: 1 }}>
              <strong>{conv.business_name}</strong>
              <small>@{conv.business_code} · {date(conv.updated_at)}</small>
            </span>
            <Badge value={conv.mode}/>
          </Link>
        )) : <Empty>No conversations yet. Visit Discover Businesses to start chatting.</Empty> : <Load error={list.error}/>}
      </section>
    </div>
  )
}

function CustomerConversationView() {
  const { conversationId = '' } = useParams()
  const { api, session } = useSession()
  const client = useQueryClient()
  const detail = useCustomerQuery<CustomerConversationDetail>(`/conversations/${conversationId}`)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const show = useContext(ToastContext)

  async function send(action: Action, ticket_id?: string, text = draft) {
    if (!text.trim() || busy) return
    if (action !== 'message' && (action !== 'create_ticket' || draft.trim()) && !window.confirm(
      action === 'request_human' ? 'Request a human support agent for this chat?' : 'Open a support ticket with these details?',
    )) return
    setBusy(true); setFailure('')
    try {
      await api.json(`/customer/conversations/${conversationId}/messages`, {
        method: 'POST', body: { body: text, action, ticket_id },
      })
      setDraft('')
      await client.invalidateQueries({ queryKey: ['customer', session?.user.id] })
    } catch (e) { setFailure(errorText(e)) } finally { setBusy(false) }
  }

  if (!detail.data) return <Load error={detail.error}/>
  const conv = detail.data

  return (
    <div className="stack">
      <PageTitle title={conv.business?.name || 'Support Chat'} text={conv.mode === 'human' ? 'Connected with human support' : 'AI Support Assistant'}>
        {conv.business && <Link className="button secondary" to={`/businesses/${conv.business.code}`}>Business profile</Link>}
      </PageTitle>
      <section className="card section stack">
        <Messages
          messages={conv.messages}
          attachment={msg => api.response(`/customer/conversations/${conv.id}/attachments/${msg.id}`)}
          download={async msg => {
            try { await downloadFile(await api.response(`/customer/conversations/${conv.id}/attachments/${msg.id}`), msg.attachment_name!) }
            catch (e) { show(errorText(e), 'error') }
          }}
        />
        {failure && <p className="error" role="alert">{failure}</p>}
        {busy && <Spinner text="Working…"/>}
        <form className="compose" onSubmit={e => { e.preventDefault(); void send('message') }}>
          <label className="icon upload" aria-label="Attach file">
            <Paperclip size={19}/>
            <input type="file" disabled={busy} accept=".pdf,.txt,.docx,.png,.jpg,.jpeg" onChange={e => {
              const file = e.target.files?.[0]; e.target.value = ''
              if (file) {
                setBusy(true)
                const form = new FormData(); form.append('file', file)
                void api.json(`/customer/conversations/${conv.id}/attachments`, { method: 'POST', body: form })
                  .then(() => client.invalidateQueries({ queryKey: ['customer', session?.user.id] }))
                  .catch(err => setFailure(errorText(err)))
                  .finally(() => setBusy(false))
              }
            }}/>
          </label>
          <input value={draft} onChange={e => setDraft(e.target.value)} placeholder="Write a message…" maxLength={4000}/>
          <button className="primary icon" disabled={busy || !draft.trim()} aria-label="Send message"><Send size={18}/></button>
        </form>
        <div className="row wrap">
          <button className="text-button" disabled={busy} onClick={() => void send('create_ticket', undefined, draft.trim() || 'Open a ticket')}>
            {busy ? 'Please wait…' : 'Open ticket'}
          </button>
          {conv.mode !== 'human' && (
            <button className="text-button" disabled={busy} onClick={() => void send('request_human', undefined, draft || 'Please connect me with a human support agent.')}>
              Request human agent
            </button>
          )}
          {conv.mode === 'ai' && conv.messages.at(-1)?.sources.length ? (
            <button className="text-button" disabled={busy} onClick={() => {
              setBusy(true)
              void api.json(`/customer/conversations/${conv.id}/outcome`, { method: 'POST' })
                .then(() => show('Thanks for confirming!'))
                .catch(err => setFailure(errorText(err)))
                .finally(() => setBusy(false))
            }}>This solved my issue</button>
          ) : null}
        </div>
        {conv.tickets.length > 0 && (
          <div className="stack">
            <h3>Linked tickets</h3>
            {conv.tickets.map(t => (
              <div key={t.id} className="row spread">
                <Link to={`/customer/tickets/${t.id}`}><code>{ticketRef(t)}</code> · {t.title}</Link>
                <Badge value={t.status}/>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function CustomerCalls() {
  const { api } = useSession()
  const { go, busy } = useCustomerActions()
  const calls = useCustomerQuery<CallRequest[]>('/calls')
  const businesses = useQuery({
    queryKey: ['public-businesses-for-call'],
    queryFn: () => api.json<PublicBusinessCard[]>('/public/businesses', { token: null }),
    select: businesses => businesses.filter(business => business.channels.calls),
  })
  const [slug, setSlug] = useState('')
  const target = businesses.data?.find(business => business.code === slug)?.code || businesses.data?.[0]?.code || ''

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!target) return
    const form = e.currentTarget
    const body = Object.fromEntries(new FormData(form))
    if (await go(`/businesses/${encodeURIComponent(target)}/calls`, 'POST', body, 'Support call requested')) form.reset()
  }

  return (
    <div className="stack">
      <PageTitle title="Support Calls" text="Request a callback or scheduled support call with a registered business."/>
      <div className="dashboard-grid align-top">
        <section className="card section stack">
          <h2>Request a support call</h2>
          {businesses.data?.length ? (
            <form className="stack" onSubmit={submit}>
              <label>Business
                <select aria-label="Business" value={target} onChange={e => setSlug(e.target.value)}>
                  {businesses.data.map(b => <option key={b.id} value={b.code}>{b.name}</option>)}
                </select>
              </label>
              <label>Topic<input name="topic" required minLength={3} maxLength={160} placeholder="What do you need help with?"/></label>
              <label>Preferred time<input name="preferred_time" maxLength={120} placeholder="e.g. Weekdays 10am–1pm"/></label>
              <label>Phone number<input name="customer_phone" maxLength={40} placeholder="+1 555 0100"/></label>
              <label>Notes<textarea name="notes" maxLength={1500} rows={3}/></label>
              <button className="primary" disabled={busy}>Request call</button>
            </form>
          ) : businesses.data ? <Empty>No businesses in the directory currently offer support calls.</Empty> : <Load error={businesses.error}/>}
        </section>

        <section className="card section stack">
          <h2>Your call requests</h2>
          {calls.data ? calls.data.length ? calls.data.map(call => (
            <article key={call.id} className="document-row">
              <div>
                <strong>{call.topic}</strong>
                <small>{call.business_name} · {date(call.created_at)}</small>
                {call.scheduled_at && <small>Scheduled: {date(call.scheduled_at)}</small>}
                {call.meeting_url && ['accepted', 'scheduled', 'in_progress'].includes(call.status) && <small><a href={call.meeting_url} target="_blank" rel="noreferrer">Join meeting link</a></small>}
                {call.resolution_notes && <small>{call.resolution_notes}</small>}
              </div>
              <Badge value={call.status}/>
              {['requested', 'accepted', 'scheduled'].includes(call.status) && (
                <button className="text-button danger" disabled={busy} onClick={() => {
                  if (window.confirm(`Cancel the support call for “${call.topic}”?`)) {
                    void go(`/calls/${call.id}/cancel`, 'POST', undefined, 'Call request cancelled')
                  }
                }}>
                  Cancel
                </button>
              )}
            </article>
          )) : <Empty>No call requests yet.</Empty> : <Load error={calls.error}/>}
        </section>
      </div>
    </div>
  )
}

function CustomerNotifications() {
  const alerts = useCustomerQuery<Alert[]>('/notifications')
  const { go } = useCustomerActions()
  return (
    <div className="stack">
      <PageTitle title="Notifications" text="Real-time updates on your tickets, messages, and support calls."/>
      <section className="card section stack">
        {alerts.data ? alerts.data.length ? alerts.data.map(alert => (
          <div key={alert.id} className={`alert-row ${alert.read ? '' : 'unread'}`}>
            <div>
              <strong>{alert.title}</strong>
              <small>{alert.business_name ? `${alert.business_name} · ` : ''}{date(alert.created_at)}</small>
            </div>
            <div className="row">
              {alert.link && <Link className="text-button" to={alert.link}>Open</Link>}
              {!alert.read && <button className="text-button" onClick={() => void go(`/notifications/${alert.id}/read`, 'POST')}>Mark read</button>}
            </div>
          </div>
        )) : <Empty>No notifications yet.</Empty> : <Load error={alerts.error}/>}
      </section>
    </div>
  )
}

function CustomerHistory() {
  const tickets = useCustomerQuery<Ticket[]>('/tickets')
  const conversations = useCustomerQuery<CustomerConversationSummary[]>('/conversations')
  const calls = useCustomerQuery<CallRequest[]>('/calls')
  return (
    <div className="stack">
      <PageTitle title="Support History" text="A unified timeline of your resolved tickets, past chats, and completed calls."/>
      <div className="dashboard-grid">
        <section className="card section stack">
          <h2>Tickets ({tickets.data?.length ?? 0})</h2>
          {tickets.data?.length ? tickets.data.map(t => (
            <div key={t.id} className="row spread">
              <Link to={`/customer/tickets/${t.id}`}><code>{ticketRef(t)}</code> · {t.title}</Link>
              <Badge value={t.status}/>
            </div>
          )) : <Empty>No ticket history yet.</Empty>}
        </section>
        <section className="card section stack">
          <h2>Conversations &amp; Calls</h2>
          {conversations.data?.map(c => (
            <div key={c.id} className="row spread">
              <Link to={`/customer/conversations/${c.id}`}>{c.business_name} ({label(c.outcome)})</Link>
              <small className="muted">{date(c.updated_at)}</small>
            </div>
          ))}
          {calls.data?.map(call => (
            <div key={call.id} className="row spread">
              <span>{call.topic} ({call.business_name})</span>
              <Badge value={call.status}/>
            </div>
          ))}
          {!conversations.data?.length && !calls.data?.length && <Empty>No history yet.</Empty>}
        </section>
      </div>
    </div>
  )
}

function CustomerProfile() {
  const { api, session } = useSession()
  const profile = useCustomerQuery<User>('/profile', true, false)
  const show = useContext(ToastContext)
  const [busy, setBusy] = useState(false)
  if (!profile.data) return <Load error={profile.error}/>
  const user = profile.data

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    try {
      const updated = await api.json<User>('/customer/profile', { method: 'PATCH', body: Object.fromEntries(new FormData(e.currentTarget)) })
      api.updateUser(updated)
      show('Profile updated')
    } catch (err) { show(errorText(err), 'error') } finally { setBusy(false) }
  }

  return (
    <div className="stack">
      <PageTitle title="My Profile" text="Manage your personal identity used across all business support interactions."/>
      <section className="card section" style={{ maxWidth: 620 }}>
        <form className="stack" onSubmit={save}>
          <label>Full name<input name="name" required maxLength={120} defaultValue={user.name}/></label>
          <label>Email<input value={session?.user.email || ''} readOnly/></label>
          <label>Phone number<input name="phone" maxLength={40} defaultValue={user.phone || ''}/></label>
          <label>Avatar URL<input name="avatar_url" type="url" defaultValue={user.avatar_url || ''}/></label>
          <label>Bio / Support context<textarea name="bio" maxLength={500} defaultValue={user.bio || ''}/></label>
          <button className="primary" disabled={busy}>Save profile</button>
        </form>
      </section>
    </div>
  )
}

function CustomerSettings() {
  const { api, session } = useSession()
  const prefs = useCustomerQuery<CustomerPreferences>('/preferences', true, false)
  const { go, busy } = useCustomerActions()
  const show = useContext(ToastContext)
  if (!prefs.data) return <Load error={prefs.error}/>

  return (
    <div className="stack">
      <PageTitle title="Account Settings" text="Configure notification preferences and default workspace experience."/>
      <div className="dashboard-grid">
        <section className="card section stack">
          <h2>Notification preferences</h2>
          <label className="checkbox">
            <input type="checkbox" disabled={busy} checked={prefs.data.email_notifications}
              onChange={e => void go('/preferences', 'PUT', { ...prefs.data, email_notifications: e.target.checked }, 'Preferences saved')}/>
            Email updates on ticket replies and calls
          </label>
          <label className="checkbox">
            <input type="checkbox" disabled={busy} checked={prefs.data.push_notifications}
              onChange={e => void go('/preferences', 'PUT', { ...prefs.data, push_notifications: e.target.checked }, 'Preferences saved')}/>
            Mobile push notifications
          </label>
          <label>Preferred contact channel
            <select value={prefs.data.preferred_contact_method} disabled={busy}
              onChange={e => void go('/preferences', 'PUT', { ...prefs.data, preferred_contact_method: e.target.value }, 'Preferences saved')}>
              <option value="chat">AI &amp; Live Chat</option>
              <option value="ticket">Support Tickets</option>
              <option value="call">Support Calls</option>
              <option value="email">Email</option>
            </select>
          </label>
        </section>

        <section className="card section stack">
          <h2>Security &amp; account</h2>
          <p className="muted">Signed in as <strong>{session?.user.email}</strong></p>
          <div className="row wrap">
            <Link className="button secondary" to="/recover">Reset password</Link>
            <Link className="button secondary" to="/business/create">Create a business workspace</Link>
            <button className="button secondary" onClick={() => void api.logout().catch(e => show(errorText(e), 'error'))}>Sign out</button>
          </div>
        </section>
      </div>
    </div>
  )
}
