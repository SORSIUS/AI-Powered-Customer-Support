import { useContext, useEffect, useState, type FormEvent } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, Copy, Flag, Paperclip, Phone, Send, Users, X } from 'lucide-react'
import {
  callStatuses, categories, label, needsTicketConfirmation, priorities, statuses, ticketRef,
  type CallRequest, type Conversation, type ConversationDetail, type CustomerCRMDetail,
  type CustomerRecord, type Escalation, type Member, type Message, type Ticket, type TicketDetail,
} from '@relaydesk/types'
import { date, ToastContext, useActions, useScopeQuery, useSession, useWorkspace } from './data'
import { Avatar, Badge, downloadFile, Empty, Load, Messages, PageTitle, SearchBox } from './ui'

function TicketRow({ ticket, choose, selected }: { ticket: Ticket; choose: () => void; selected: boolean }) {
  return (
    <tr className={selected ? 'selected' : ''}>
      <td>
        <button className="ticket-link" onClick={choose}>
          {ticket.title}
          <small><code>{ticketRef(ticket)}</code> · {ticket.category}</small>
        </button>
      </td>
      <td><Badge value={ticket.priority}/></td>
      <td><Badge value={ticket.status}/></td>
      <td>{date(ticket.updated_at)}</td>
    </tr>
  )
}

export function Requests({ priorityOnly = false }: { priorityOnly?: boolean }) {
  const [params, setParams] = useSearchParams()
  const id = params.get('ticket') || ''
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [priority, setPriority] = useState(priorityOnly ? 'high' : '')
  const [assigned, setAssigned] = useState(false)
  const [page, setPage] = useState(0)
  useEffect(() => { setPage(0) }, [q, status, priority, assigned])
  const filters = new URLSearchParams({ q, ...(status ? { status } : {}), ...(priority ? { priority } : {}), assigned: String(assigned), offset: String(page * 60) })
  const rows = useScopeQuery<Ticket[]>(`/tickets?${filters}`)
  const urgent = useScopeQuery<Ticket[]>('/tickets?priority=urgent&active=true')
  const high = useScopeQuery<Ticket[]>('/tickets?priority=high&active=true')
  const choose = (value: string) => setParams(value ? { ticket: value } : {}, { replace: true })
  return (
    <>
      <PageTitle title={priorityOnly ? 'Priority requests' : 'Support requests'} text="Triage issues, assign owners and reply from the same workspace."/>
      <div className={`queue-grid ${id ? 'with-detail' : ''}`}>
        <div className="queue-list">
          <section className="priority-section">
            <div className="row"><Flag size={18}/><h2>Priority queue</h2></div>
            {urgent.data && high.data ? [...urgent.data, ...high.data].length ? (
              <div className="priority-grid">
                {[...urgent.data, ...high.data].slice(0, 3).map(ticket => (
                  <button className={`card priority-card ${ticket.priority}`} key={ticket.id} onClick={() => choose(ticket.id)}>
                    <span className="row spread"><Badge value={ticket.priority}/><ArrowUpRight size={17}/></span>
                    <strong>{ticket.title}</strong>
                    <small>{ticketRef(ticket)} · {label(ticket.status)}</small>
                  </button>
                ))}
              </div>
            ) : <div className="card quiet">No high-priority or urgent tickets in the queue.</div> : <Load error={urgent.error || high.error}/>}
          </section>
          <section className="card table-card">
            <header>
              <h2>Ticket queue</h2>
              <div className="filters">
                <SearchBox placeholder="Search tickets or TKT-XXXX" value={q} onChange={setQ}/>
                <select aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}>
                  <option value="">All statuses</option>
                  {statuses.map(item => <option key={item} value={item}>{label(item)}</option>)}
                </select>
                <select aria-label="Filter by priority" value={priority} onChange={e => setPriority(e.target.value)}>
                  <option value="">All priorities</option>
                  {priorities.map(item => <option key={item} value={item}>{label(item)}</option>)}
                </select>
                <label className="checkbox"><input type="checkbox" checked={assigned} onChange={e => setAssigned(e.target.checked)}/>Assigned to me</label>
              </div>
            </header>
            {rows.data ? rows.data.length ? (
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Request</th><th>Priority</th><th>Status</th><th>Updated</th></tr></thead>
                  <tbody>{rows.data.map(ticket => <TicketRow key={ticket.id} ticket={ticket} choose={() => choose(ticket.id)} selected={ticket.id === id}/>)}</tbody>
                </table>
              </div>
            ) : <Empty>No tickets match these filters.</Empty> : <Load error={rows.error}/>}
            {(page > 0 || rows.data?.length === 60) && (
              <div className="row pagination">
                <button className="secondary" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
                <button className="secondary" disabled={rows.data?.length !== 60} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            )}
          </section>
        </div>
        {id && <TicketPanel key={id} id={id} close={() => choose('')}/>}
      </div>
    </>
  )
}

function TicketPanel({ id, close }: { id: string; close: () => void }) {
  const space = useWorkspace()
  const detail = useScopeQuery<TicketDetail>(`/tickets/${id}`)
  const team = useScopeQuery<Member[]>('/team')
  const { go, busy } = useActions()
  const show = useContext(ToastContext)
  const [tab, setTab] = useState('Conversation')
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const ticket = detail.data
  const patch = (body: unknown) => void go(`/tickets/${id}`, 'PATCH', body, 'Ticket updated')
  const customerKey = ticket ? (ticket.customer_user_id ? `u:${ticket.customer_user_id}` : `c:${ticket.conversation_id}`) : ''

  return (
    <aside className="card detail-panel" aria-label="Ticket details">
      <header className="detail-head">
        <div>
          <small>
            <strong>{ticket ? ticketRef(ticket) : `TKT-${id.slice(-4).toUpperCase()}`}</strong>
            {' · '}
            <code title="Full internal ticket ID">{id}</code>
            {' '}
            <button type="button" className="text-button" aria-label="Copy full ticket ID" onClick={() => {
              void navigator.clipboard.writeText(id).then(() => show('Full ticket ID copied')).catch(() => {})
            }}><Copy size={13}/></button>
          </small>
          <h2>{ticket?.title || 'Ticket details'}</h2>
        </div>
        <button className="icon" aria-label="Close ticket" onClick={close}><X size={21}/></button>
      </header>
      {ticket ? (
        <>
          <div className="detail-customer row">
            <Avatar name={ticket.customer.customer_name}/>
            <div>
              <Link to={`/business/${space.code}/customers/${encodeURIComponent(customerKey)}`}>
                <strong>{ticket.customer.customer_name}</strong>
              </Link>
              <small>{ticket.customer.customer_email || 'Guest conversation'}</small>
            </div>
            <Badge value={ticket.priority}/>
          </div>
          <div className="tabs" aria-label="Ticket detail section">
            {['Conversation', 'Information', 'Activity'].map(name => (
              <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</button>
            ))}
          </div>
          {tab === 'Conversation' && <ConversationPanel id={ticket.conversation_id}/>}
          {tab === 'Information' && (
            <div className="section stack">
              <p>{ticket.description}</p>
              <p className="muted">{ticket.category}</p>
              <label>Status
                <select aria-label="Ticket status" value={ticket.status} disabled={busy} onChange={e => patch({ status: e.target.value })}>
                  {statuses.filter(item => ticket.status === item || (item !== 'escalated' && !needsTicketConfirmation(item))).map(item => (
                    <option key={item} value={item}>{ticket.customer_user_id && item !== ticket.status && (item === 'resolved' || item === 'closed')
                      ? (item === 'resolved' ? 'Request resolution confirmation' : 'Request closure confirmation') : label(item)}</option>
                  ))}
                </select>
              </label>
              <label>Priority
                <select value={ticket.priority} disabled={busy} onChange={e => patch({ priority: e.target.value })}>
                  {priorities.map(item => <option key={item} value={item}>{label(item)}</option>)}
                </select>
              </label>
              <label>Assignee
                <select value={ticket.assignee_id || ''} disabled={busy || !team.data} onChange={e => patch({ assignee_id: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {team.data?.map(member => <option key={member.id} value={member.user_id}>{member.name}</option>)}
                </select>
              </label>
              <form className="stack" onSubmit={async e => {
                e.preventDefault()
                if (await go(`/tickets/${id}/escalate`, 'POST', { body: reason }, 'Ticket escalated')) setReason('')
              }}>
                <label>Escalation reason<input required value={reason} onChange={e => setReason(e.target.value)}/></label>
                <button className="secondary" disabled={busy}>Escalate to human support</button>
              </form>
            </div>
          )}
          {tab === 'Activity' && (
            <div className="section stack">
              <form className="stack" onSubmit={async e => {
                e.preventDefault()
                if (await go(`/tickets/${id}/notes`, 'POST', { body: note }, 'Note added')) setNote('')
              }}>
                <label>Internal note (hidden from customer)<textarea required value={note} onChange={e => setNote(e.target.value)}/></label>
                <button className="primary" disabled={busy}>Add note</button>
              </form>
              {!ticket.activity.length ? <Empty>No ticket activity.</Empty> : (
                <ul className="activity">
                  {ticket.activity.map(item => (
                    <li key={item.id}><small>{label(item.kind)} · {date(item.created_at)}</small><p>{item.body}</p></li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      ) : <Load error={detail.error}/>}
    </aside>
  )
}

export function InboxScreen() {
  const [id, setId] = useState('')
  const [q, setQ] = useState('')
  const [mode, setMode] = useState('')
  const [unread, setUnread] = useState(false)
  const [page, setPage] = useState(0)
  const { go } = useActions()
  useEffect(() => { setPage(0) }, [mode, unread, q])
  const items = useScopeQuery<Conversation[]>(`/conversations?${new URLSearchParams({ q, mode, unread: String(unread), offset: String(page * 60) })}`)
  return (
    <>
      <PageTitle title="Inbox" text="Read customer messages and step in when your team is needed."/>
      <div className={`queue-grid ${id ? 'with-detail' : ''}`}>
        <section className="card section">
          <div className="filters">
            <SearchBox placeholder="Search conversations" value={q} onChange={setQ}/>
            <select aria-label="Conversation mode" value={mode} onChange={e => setMode(e.target.value)}>
              <option value="">All conversations</option>
              <option value="ai">AI handled</option>
              <option value="human">Human handled</option>
            </select>
            <label className="checkbox"><input type="checkbox" checked={unread} onChange={e => setUnread(e.target.checked)}/>Unread</label>
          </div>
          {items.data ? items.data.length ? items.data.map(item => (
            <button key={item.id} className={`inbox-row ${id === item.id ? 'selected' : ''}`} onClick={() => {
              setId(item.id); if (item.unread) void go(`/conversations/${item.id}/read`, 'POST')
            }}>
              <Avatar name={item.customer_name}/>
              <span><strong>{item.customer_name}{item.unread && ' •'}</strong><small>{item.customer_email || 'Guest'} · {date(item.updated_at)}</small></span>
              <Badge value={item.mode}/>
            </button>
          )) : <Empty>No conversations match these filters.</Empty> : <Load error={items.error}/>}
          {(page > 0 || items.data?.length === 60) && (
            <div className="row pagination">
              <button className="secondary" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="secondary" disabled={items.data?.length !== 60} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </section>
        {id && (
          <aside className="card detail-panel">
            <header className="detail-head">
              <h2>Conversation</h2>
              <button className="icon" aria-label="Close conversation" onClick={() => setId('')}><X size={21}/></button>
            </header>
            <ConversationPanel key={id} id={id} mayCreateTicket/>
          </aside>
        )}
      </div>
    </>
  )
}

function ConversationPanel({ id, mayCreateTicket = false }: { id: string; mayCreateTicket?: boolean }) {
  const path = `/conversations/${id}`
  const { api } = useSession()
  const space = useWorkspace()
  const conversation = useScopeQuery<ConversationDetail>(path)
  const { go, busy } = useActions()
  const [draft, setDraft] = useState('')
  const [older, setOlder] = useState<Message[]>([])
  const [exhausted, setExhausted] = useState(false)
  const [failure, setFailure] = useState('')
  const [created, setCreated] = useState<Ticket & { duplicate: boolean }>()
  if (!conversation.data) return <Load error={conversation.error}/>
  const current = conversation.data
  const seen = new Set(current.messages.map(message => message.id))
  return (
    <div className="section stack">
      <div className="row spread">
        <span><strong>{current.customer_name}</strong> <Badge value={current.mode}/></span>
        {current.mode === 'ai' && (
          <button className="secondary" disabled={busy} onClick={() => {
            if (window.confirm('Take over this conversation from the AI assistant?')) void go(`${path}/takeover`, 'POST', undefined, 'Conversation taken over')
          }}>Take over</button>
        )}
      </div>
      {!exhausted && current.messages.length === 100 && (
        <button className="secondary" onClick={async () => {
          try {
            const result = await api.json<ConversationDetail>(`/w/${space.id}${path}?offset=${100 + older.length}`)
            setOlder([...result.messages, ...older]); setExhausted(result.messages.length < 100)
          } catch { setFailure('Older messages could not be loaded.') }
        }}>Load prior messages</button>
      )}
      <Messages
        messages={[...older.filter(message => !seen.has(message.id)), ...current.messages]}
        attachment={message => api.response(`/w/${space.id}${path}/attachments/${message.id}`)}
        download={async message => {
          try { await downloadFile(await api.response(`/w/${space.id}${path}/attachments/${message.id}`), message.attachment_name!) }
          catch { setFailure('Attachment could not be downloaded.') }
        }}
      />
      {failure && <p className="error" role="alert">{failure}</p>}
      {mayCreateTicket && (
        <details>
          <summary>Create support ticket</summary>
          <form className="stack section" onSubmit={async e => {
            e.preventDefault()
            const form = e.currentTarget
            const result = await go<Ticket & { duplicate: boolean }>(`${path}/tickets`, 'POST', Object.fromEntries(new FormData(form)))
            if (result) { setCreated(result.result); form.reset() }
          }}>
            <label>Ticket title<input name="title" required minLength={3} maxLength={160}/></label>
            <label>Issue details<textarea name="description" required maxLength={4000}/></label>
            <label>Category<select name="category" aria-label="Ticket category">{categories.map(category => <option key={category}>{category}</option>)}</select></label>
            <label>Priority<select name="priority" aria-label="New ticket priority" defaultValue="medium">{priorities.map(priority => <option value={priority} key={priority}>{label(priority)}</option>)}</select></label>
            <button className="primary" disabled={busy}>Create ticket</button>
            {created && <Link to={`/business/${space.code}/tickets?ticket=${created.id}`}>{created.duplicate ? 'Open existing ticket' : 'View created ticket'}</Link>}
          </form>
        </details>
      )}
      {current.mode === 'human' && (
        <form className="compose" onSubmit={async e => {
          e.preventDefault(); if (await go(`${path}/messages`, 'POST', { body: draft })) setDraft('')
        }}>
          <label className="icon upload" aria-label="Attach file">
            <Paperclip size={19}/>
            <input type="file" disabled={busy} accept=".pdf,.txt,.docx,.png,.jpg,.jpeg" onChange={e => {
              const file = e.target.files?.[0]; e.target.value = ''
              if (file) { const form = new FormData(); form.append('file', file); void go(`${path}/attachments`, 'POST', form, 'Attachment sent') }
            }}/>
          </label>
          <input required value={draft} onChange={e => setDraft(e.target.value)} placeholder="Reply to customer…" aria-label="Reply"/>
          <button className="primary icon" aria-label="Send reply" disabled={busy || !draft.trim()}><Send size={17}/></button>
        </form>
      )}
    </div>
  )
}

export function Escalations() {
  const space = useWorkspace()
  const items = useScopeQuery<Escalation[]>('/escalations')
  const { go, busy } = useActions()
  return (
    <>
      <PageTitle title="Escalations" text="Review handoffs and resolve cases that needed a human."/>
      {items.data ? items.data.length ? (
        <div className="dashboard-grid">
          {items.data.map(item => (
            <article className="card section stack" key={item.id}>
              <div className="row spread">
                <Link to={`/business/${space.code}/tickets?ticket=${item.ticket.id}`}><strong>{ticketRef(item.ticket)} · {item.ticket.title}</strong></Link>
                <Badge value={item.resolved ? 'resolved' : 'escalated'}/>
              </div>
              <p>{item.reason}</p>
              <p className="muted">{item.summary}</p>
              <small>{item.ticket.assignee_id ? 'Assigned' : 'Unassigned'}</small>
              {!item.resolved && (
                <button className="secondary" disabled={busy} onClick={() => void go(`/tickets/${item.ticket.id}`, 'PATCH', { status: 'resolved' }, item.ticket.customer_user_id ? 'Confirmation requested' : 'Escalation resolved')}>
                  {item.ticket.customer_user_id ? 'Request resolution' : 'Resolve escalation'}
                </button>
              )}
            </article>
          ))}
        </div>
      ) : <section className="card"><Empty>No escalations yet.</Empty></section> : <Load error={items.error}/>}
    </>
  )
}

export function CustomersScreen() {
  const space = useWorkspace()
  const [q, setQ] = useState('')
  const customers = useScopeQuery<CustomerRecord[]>(`/customers?${new URLSearchParams(q ? { q } : {})}`)
  return (
    <>
      <PageTitle title="Customers" text="Every customer who has interacted with this business workspace."/>
      <section className="card table-card">
        <header>
          <div className="filters">
            <SearchBox placeholder="Search customers by name, email, or ID…" value={q} onChange={setQ}/>
          </div>
        </header>
        {customers.data ? customers.data.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr><th>Customer</th><th>Email</th><th>Tickets (Active)</th><th>Chats</th><th>Calls</th><th>Last seen</th></tr>
              </thead>
              <tbody>
                {customers.data.map(c => (
                  <tr key={c.customer_key}>
                    <td>
                      <Link to={`/business/${space.code}/customers/${encodeURIComponent(c.customer_key)}`} className="row">
                        <Avatar name={c.name}/>
                        <div><strong>{c.name}</strong><small className="muted">{c.user_id ? `Acct ${c.user_id.slice(-6)}` : 'Guest'}</small></div>
                      </Link>
                    </td>
                    <td>{c.email || '—'}</td>
                    <td>{c.ticket_count} ({c.active_ticket_count})</td>
                    <td>{c.conversation_count}</td>
                    <td>{c.call_count}</td>
                    <td>{date(c.last_interaction_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty><Users size={24}/>No customer interactions recorded for this business yet.</Empty> : <Load error={customers.error}/>}
      </section>
    </>
  )
}

export function CustomerDetailScreen() {
  const { customerId = '' } = useParams()
  const space = useWorkspace()
  const key = decodeURIComponent(customerId)
  const detail = useScopeQuery<CustomerCRMDetail>(`/customers/${encodeURIComponent(key)}`)
  const { go, busy } = useActions()
  const [note, setNote] = useState('')

  if (!detail.data) return <Load error={detail.error}/>
  const { customer, tickets, conversations, calls, notes } = detail.data

  async function saveNote(e: FormEvent) {
    e.preventDefault()
    if (await go(`/customers/${encodeURIComponent(key)}/notes`, 'POST', { body: note }, 'CRM note saved')) setNote('')
  }

  return (
    <div className="stack">
      <PageTitle title={customer.name} text={`${customer.email || 'Guest customer'}${customer.phone ? ` · ${customer.phone}` : ''}`}>
        <Link className="button secondary" to={`/business/${space.code}/customers`}>All customers</Link>
      </PageTitle>
      <div className="dashboard-grid align-top">
        <section className="card section stack">
          <h2>Tickets ({tickets.length})</h2>
          {tickets.length ? tickets.map(t => (
            <div key={t.id} className="row spread">
              <Link to={`/business/${space.code}/tickets?ticket=${t.id}`}><code>{ticketRef(t)}</code> · {t.title}</Link>
              <Badge value={t.status}/>
            </div>
          )) : <Empty>No tickets from this customer.</Empty>}
        </section>
        <section className="card section stack">
          <h2>Conversations ({conversations.length})</h2>
          {conversations.length ? conversations.map(c => (
            <div key={c.id} className="row spread">
              <span>{label(c.channel || 'chat')} · {date(c.updated_at)}</span>
              <Badge value={c.mode}/>
            </div>
          )) : <Empty>No conversations.</Empty>}
        </section>
        <section className="card section stack">
          <h2>Support Calls ({calls.length})</h2>
          {calls.length ? calls.map(c => (
            <div key={c.id} className="row spread">
              <span>{c.topic}</span>
              <Badge value={c.status}/>
            </div>
          )) : <Empty>No support call requests.</Empty>}
        </section>
        <section className="card section stack">
          <h2>Internal CRM Notes</h2>
          <form className="stack" onSubmit={saveNote}>
            <textarea required value={note} onChange={e => setNote(e.target.value)} placeholder="Internal team notes (never visible to the customer)…" maxLength={4000}/>
            <button className="primary" disabled={busy || !note.trim()}>Add CRM note</button>
          </form>
          {notes.length ? (
            <ul className="activity">
              {notes.map(n => <li key={n.id}><small>{date(n.created_at)}</small><p>{n.body}</p></li>)}
            </ul>
          ) : <Empty>No internal notes yet.</Empty>}
        </section>
      </div>
    </div>
  )
}

function localDateTime(value: string | null) {
  if (!value) return ''
  const timestamp = new Date(value)
  return new Date(timestamp.getTime() - timestamp.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function CallsScreen() {
  const [status, setStatus] = useState('')
  const calls = useScopeQuery<CallRequest[]>(`/calls${status ? `?status=${status}` : ''}`)
  const team = useScopeQuery<Member[]>('/team')
  const { go, busy } = useActions()

  return (
    <div className="stack">
      <PageTitle title="Support Calls" text="Accept, schedule, and track customer support call requests.">
        <select aria-label="Filter calls by status" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {callStatuses.map(s => <option key={s} value={s}>{label(s)}</option>)}
        </select>
      </PageTitle>
      {calls.data ? calls.data.length ? (
        <div className="dashboard-grid">
          {calls.data.map(call => (
            <article key={call.id} className="card section stack">
              <div className="row spread">
                <div className="row"><Phone size={18}/><strong>{call.topic}</strong></div>
                <Badge value={call.status}/>
              </div>
              <small className="muted">
                {call.customer_name} {call.customer_email ? `(${call.customer_email})` : ''} {call.customer_phone ? `· ${call.customer_phone}` : ''}
              </small>
              {call.preferred_time && <p>Preferred time: <strong>{call.preferred_time}</strong></p>}
              {call.notes && <p className="muted">{call.notes}</p>}
              <form className="stack" key={JSON.stringify([call.status, call.scheduled_at, call.assigned_agent_id, call.meeting_url, call.resolution_notes])}
                onSubmit={async e => {
                e.preventDefault()
                const fd = new FormData(e.currentTarget)
                const body: Record<string, unknown> = {
                  status: fd.get('status'),
                  assigned_agent_id: fd.get('assigned_agent_id') || null,
                  meeting_url: fd.get('meeting_url') || '',
                  scheduled_at: fd.get('scheduled_at') ? new Date(String(fd.get('scheduled_at'))).toISOString() : null,
                  resolution_notes: fd.get('resolution_notes') || '',
                }
                await go(`/calls/${call.id}`, 'PATCH', body, 'Call updated')
              }}>
                <div className="row wrap">
                  <label style={{ flex: 1 }}>Status
                    <select name="status" aria-label="Status" defaultValue={call.status}>
                      {callStatuses.map(s => <option key={s} value={s}>{label(s)}</option>)}
                    </select>
                  </label>
                  <label style={{ flex: 1 }}>Assignee
                    <select name="assigned_agent_id" defaultValue={call.assigned_agent_id || ''}>
                      <option value="">Unassigned</option>
                      {team.data?.map(m => <option key={m.id} value={m.user_id}>{m.name}</option>)}
                    </select>
                  </label>
                </div>
                <label>Scheduled time (local)
                  <input name="scheduled_at" type="datetime-local" defaultValue={localDateTime(call.scheduled_at)}/>
                </label>
                <label>Meeting URL (optional)<input name="meeting_url" type="url" defaultValue={call.meeting_url} placeholder="https://meet.example.com/room"/></label>
                <label>Agent notes<input name="resolution_notes" defaultValue={call.resolution_notes} maxLength={1500}/></label>
                <button className="primary" disabled={busy}>Save update</button>
              </form>
            </article>
          ))}
        </div>
      ) : <section className="card"><Empty>No call requests yet.</Empty></section> : <Load error={calls.error}/>}
    </div>
  )
}
