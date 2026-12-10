import { useContext, useState, type FormEvent } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell, BookOpen, ChevronDown, ExternalLink, Flag, Inbox, LayoutDashboard,
  LifeBuoy, LogOut, Phone, Settings, Shield, Sparkles, Ticket as TicketIcon,
  UserCheck, Users, Zap,
} from 'lucide-react'
import { businessCategories, ticketRef, type Alert, type Overview as Metrics, type Workspace } from '@relaydesk/types'
import { errorText, stored, ToastContext, useActions, useScopeQuery, useSession, useWorkspace, useWorkspaceLive, WorkspaceContext } from './data'
import { AssistantScreen, AuditLogsScreen, Knowledge, SettingsScreen, Team } from './management'
import { CallsScreen, CustomerDetailScreen, CustomersScreen, Escalations, InboxScreen, Requests } from './queue'
import { Avatar, Brand, Empty, Load, PageTitle } from './ui'

const links = [
  ['dashboard', 'Overview', LayoutDashboard],
  ['customers', 'Customers', Users],
  ['tickets', 'Tickets', TicketIcon],
  ['inbox', 'Inbox', Inbox],
  ['calls', 'Support Calls', Phone],
  ['priority', 'Priority', Flag],
  ['escalations', 'Escalations', Zap],
  ['knowledge', 'Knowledge Base', BookOpen],
  ['assistant', 'AI Assistant', Sparkles],
  ['team', 'Team', Users],
  ['audit', 'Audit Logs', Shield],
  ['settings', 'Settings', Settings],
] as const

export function CreateBusinessScreen() {
  const { api, session, ready } = useSession()
  const query = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')

  if (!ready) return <main className="auth-layout"><Link to="/"><Brand/></Link><Load/></main>
  if (!session) return <Navigate to="/login?next=/business/create" replace/>

  const normalizedCode = code.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '')

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    body.code = String(body.code || '').trim().toLowerCase()
    setFailure(''); setBusy(true)
    try {
      const workspace = await api.json<Workspace>('/workspaces', { method: 'POST', body })
      stored('relay.workspace', workspace.id)
      await query.invalidateQueries({ queryKey: ['workspaces'] })
      navigate(`/business/${workspace.code}/dashboard`, { replace: true })
    } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }

  return (
    <main className="auth-layout" style={{ maxWidth: 560 }}>
      <Link to="/"><Brand/></Link>
      <section className="card auth-card">
        <h1>Create a business workspace</h1>
        <p>Set up your support portal, knowledge base, and public directory profile.</p>
        <form className="stack" onSubmit={create}>
          <label>Business name
            <input name="name" required maxLength={120} value={name} onChange={e => {
              setName(e.target.value)
              if (!code) setCode(e.target.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50))
            }}/>
          </label>
          <label>Unique business code / slug
            <input name="code" required value={code} onChange={e => setCode(e.target.value)} maxLength={50}
              placeholder="acme-support" aria-describedby="business-code-help"/>
          </label>
          <small id="business-code-help">
            Normalized slug: <code>{normalizedCode || 'acme-support'}</code> (3–50 lowercase letters, numbers, or hyphens).
          </small>
          <label>Category
            <select name="category" defaultValue="General">
              {businessCategories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
            </select>
          </label>
          <label>Description<textarea name="description" maxLength={900} rows={3} placeholder="Tell customers what your business offers and how you support them."/></label>
          <div className="row wrap">
            <label style={{ flex: 1 }}>Support email<input name="email" type="email" placeholder="support@company.com"/></label>
            <label style={{ flex: 1 }}>Phone (optional)<input name="phone" maxLength={40} placeholder="+1 555 0100"/></label>
          </div>
          <label>Website URL (optional)<input name="website_url" type="url" placeholder="https://company.com"/></label>
          <label>Directory visibility
            <select name="visibility" defaultValue="private">
              <option value="public">Public — listed in customer Business Directory</option>
              <option value="private">Private — direct link only</option>
              <option value="draft">Draft — hidden until ready</option>
            </select>
          </label>
          {failure && <p className="error" role="alert">{failure}</p>}
          <button className="primary" disabled={busy}>Create workspace</button>
        </form>
        <div className="auth-links">
          <Link to="/customer/dashboard">Switch to Customer Portal</Link>
          <Link to="/business/join">Join existing workspace</Link>
        </div>
      </section>
    </main>
  )
}

export function JoinBusinessScreen() {
  const { api, session, ready } = useSession()
  const query = useQueryClient()
  const navigate = useNavigate()
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')

  if (!ready) return <main className="auth-layout"><Link to="/"><Brand/></Link><Load/></main>
  if (!session) return <Navigate to="/login?intent=join_business" replace/>

  async function join(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setFailure('')
    try {
      await api.json('/workspaces/join', { method: 'POST', body: { token: token.trim() } })
      await query.invalidateQueries({ queryKey: ['workspaces'] })
      navigate('/app', { replace: true })
    } catch (err) { setFailure(errorText(err)) } finally { setBusy(false) }
  }

  return (
    <main className="auth-layout">
      <Link to="/"><Brand/></Link>
      <section className="card auth-card">
        <h1>Join an existing workspace</h1>
        <p>Paste the invitation token or workspace invite code provided by your administrator.</p>
        <form className="stack" onSubmit={join}>
          <label>Invitation token or code<input required value={token} onChange={e => setToken(e.target.value)}/></label>
          {failure && <p className="error" role="alert">{failure}</p>}
          <button className="primary" disabled={busy || !token.trim()}>Join workspace</button>
        </form>
        <div className="auth-links">
          <Link to="/customer/dashboard">Customer Portal</Link>
          <Link to="/business/create">Create new business</Link>
        </div>
      </section>
    </main>
  )
}

export function Staff() {
  const { api, session, ready } = useSession()
  const { slug } = useParams()
  const navigate = useNavigate()
  const [active, setActive] = useState(stored('relay.workspace') || '')
  const spaces = useQuery({
    queryKey: ['workspaces', session?.user.id],
    enabled: !!session,
    queryFn: () => api.json<Workspace[]>('/workspaces'),
  })

  if (!ready) return <main className="auth-layout"><Link to="/"><Brand/></Link><Load/></main>
  if (!session) return <Navigate to="/login" replace/>
  if (!spaces.data) return <main className="auth-layout"><Link to="/"><Brand/></Link><Load error={spaces.error}/></main>

  if (!spaces.data.length) {
    return <Navigate to="/business/create" replace/>
  }

  const current = slug
    ? spaces.data.find(s => s.code === slug.toLowerCase())
    : (spaces.data.find(s => s.id === active) || spaces.data[0])

  if (slug && !current) {
    return (
      <main className="auth-layout">
        <Link to="/"><Brand/></Link>
        <section className="card auth-card">
          <h1>Workspace access denied</h1>
          <p>You do not have membership in workspace <code>{slug}</code>, or it does not exist.</p>
          <div className="row wrap">
            <Link className="button primary" to={`/business/${spaces.data[0].code}/dashboard`}>Open {spaces.data[0].name}</Link>
            <Link className="button secondary" to="/customer/dashboard">Customer Portal</Link>
          </div>
        </section>
      </main>
    )
  }

  if (!current) return <Navigate to="/business/create" replace/>

  function change(id: string) {
    stored('relay.workspace', id)
    setActive(id)
    const target = spaces.data?.find(s => s.id === id)
    if (target) navigate(`/business/${target.code}/dashboard`)
  }

  const basePath = slug ? `/business/${current.code}` : '/app'

  return (
    <WorkspaceContext.Provider value={current}>
      <Shell key={current.id} spaces={spaces.data} basePath={basePath} change={change}/>
    </WorkspaceContext.Provider>
  )
}

function Shell({
  spaces, basePath, change,
}: {
  spaces: Workspace[]; basePath: string; change: (id: string) => void
}) {
  useWorkspaceLive()
  const space = useWorkspace()
  const { api, session } = useSession()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const alerts = useScopeQuery<Alert[]>('/notifications')
  const { go } = useActions()
  const show = useContext(ToastContext)
  const location = useLocation()
  const unread = alerts.data?.filter(alert => !alert.read).length ?? 0
  const display = links.find(([segment]) => location.pathname.startsWith(`${basePath}/${segment}`))?.[1] || 'Overview'

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link to={`${basePath}/dashboard`}><Brand/></Link>
        <label className="workspace-select">
          <Avatar name={space.name}/>
          <select value={space.id} aria-label="Workspace" onChange={event => {
            if (event.target.value === 'new') navigate('/business/create')
            else if (event.target.value === 'join') navigate('/business/join')
            else if (event.target.value === 'customer') navigate('/customer/dashboard')
            else change(event.target.value)
          }}>
            {spaces.map(item => <option key={item.id} value={item.id}>{item.name} ({item.role})</option>)}
            <option value="new">+ Create workspace</option>
            <option value="join">+ Join workspace</option>
            <option value="customer">Switch to Customer Portal</option>
          </select>
          <ChevronDown size={16}/>
        </label>
        <nav aria-label="Workspace modules">
          {links.map(([segment, title, Icon]) => (
            <NavLink key={segment} end to={`${basePath}/${segment}`}>
              <Icon size={18} aria-hidden/><span>{title}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot stack" style={{ gap: 4 }}>
          <Link className="nav-foot-link" to="/customer/dashboard"><UserCheck size={17}/> Customer Portal</Link>
          <button onClick={() => void api.logout().catch(error => show(errorText(error), 'error'))}><LogOut size={17}/> Sign out</button>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <span>{space.name} <span className="crumb">/</span> {display}</span>
          <div className="row">
            <Link to={`/businesses/${space.code}`} target="_blank" className="button secondary"><ExternalLink size={16}/> Public profile</Link>
            <div className="alerts-anchor">
              <button className="icon alerts-button" aria-label={`Notifications, ${unread} unread`} aria-expanded={open} onClick={() => setOpen(!open)}>
                <Bell size={19}/>{unread > 0 && <i/>}
              </button>
              {open && (
                <section className="alerts-pop card">
                  <h2>Notifications</h2>
                  {alerts.data ? alerts.data.length ? alerts.data.map(alert => (
                    <button key={alert.id} className={`alert-row ${alert.read ? '' : 'unread'}`} onClick={() => void go(`/notifications/${alert.id}/read`, 'POST')}>
                      {alert.title}{!alert.read && <span>Mark read</span>}
                    </button>
                  )) : <Empty>No notifications.</Empty> : <Load error={alerts.error}/>}
                </section>
              )}
            </div>
            <Avatar name={session!.user.name}/>
          </div>
        </header>
        <main className="workspace">
          <Routes>
            <Route index element={<Overview basePath={basePath}/>}/>
            <Route path="dashboard" element={<Overview basePath={basePath}/>}/>
            <Route path="customers" element={<CustomersScreen/>}/>
            <Route path="customers/:customerId" element={<CustomerDetailScreen/>}/>
            <Route path="tickets" element={<Requests key="all"/>}/>
            <Route path="requests" element={<Requests key="requests-alias"/>}/>
            <Route path="priority" element={<Requests key="priority" priorityOnly/>}/>
            <Route path="inbox" element={<InboxScreen/>}/>
            <Route path="calls" element={<CallsScreen/>}/>
            <Route path="knowledge" element={<Knowledge/>}/>
            <Route path="assistant" element={<AssistantScreen/>}/>
            <Route path="escalations" element={<Escalations/>}/>
            <Route path="team" element={<Team/>}/>
            <Route path="audit" element={<AuditLogsScreen/>}/>
            <Route path="settings" element={<SettingsScreen/>}/>
            <Route path="*" element={<Navigate to={`${basePath}/dashboard`} replace/>}/>
          </Routes>
        </main>
      </div>
    </div>
  )
}

function Overview({ basePath }: { basePath: string }) {
  const data = useScopeQuery<Metrics>('/overview')
  if (!data.data) return <Load error={data.error}/>
  const metrics = data.data
  const tiles = [
    ['Customers', metrics.customers ?? 0, Users],
    ['Conversations', metrics.conversations, Inbox],
    ['Open tickets', metrics.statuses.open || 0, LifeBuoy],
    ['Unassigned tickets', metrics.unassigned_tickets ?? 0, TicketIcon],
    ['Escalated', metrics.statuses.escalated || 0, Zap],
    ['Pending calls', metrics.pending_calls ?? 0, Phone],
  ] as const
  return (
    <>
      <PageTitle overview title="Overview" text="Monitor customer relationships and support activity across your workspace.">
        <Link className="button primary" to={`${basePath}/tickets`}>View support requests</Link>
      </PageTitle>
      <div className="metric-grid">
        {tiles.map(([title, count, Icon]) => (
          <article className="card metric" key={title}><span className="metric-icon"><Icon size={18} aria-hidden/></span><span>{title}</span><strong>{count}</strong></article>
        ))}
      </div>
      <div className="dashboard-grid">
        <section className="card section"><h2>Ticket categories</h2><Bars items={metrics.categories}/></section>
        <section className="card section"><h2>Ticket priorities</h2><Bars items={metrics.priorities}/></section>
        <section className="card section"><h2>Document processing</h2><Bars items={metrics.documents}/></section>
        <section className="card section">
          <h2>AI resolution &amp; satisfaction</h2>
          <div className="row spread">
            <div>
              <strong className="metric-number">{metrics.ai_resolution_rate === null ? '—' : `${Math.round(metrics.ai_resolution_rate * 100)}%`}</strong>
              <p>Customer-confirmed AI resolutions</p>
            </div>
            <div>
              <strong className="metric-number">{metrics.avg_satisfaction == null ? '—' : `${metrics.avg_satisfaction}/5`}</strong>
              <p>Average ticket rating</p>
            </div>
          </div>
        </section>
      </div>
      <section className="card section">
        <h2>Recent ticket activity</h2>
        {metrics.recent.length ? (
          <ul className="plain-list">
            {metrics.recent.map(item => (
              <li key={item.id}>
                <Link to={`${basePath}/tickets?ticket=${item.id}`}><code>{ticketRef(item)}</code> · {item.title}</Link>
              </li>
            ))}
          </ul>
        ) : <Empty>New customer tickets will appear here.</Empty>}
      </section>
    </>
  )
}

function Bars({ items }: { items: Record<string, number> }) {
  const values = Object.entries(items)
  const max = Math.max(1, ...values.map(([, count]) => count))
  return values.length ? (
    <div className="bars">
      {values.map(([name, count]) => (
        <div key={name}><span>{name}</span><progress max={max} value={count} aria-label={name}/><strong>{count}</strong></div>
      ))}
    </div>
  ) : <Empty>No records yet.</Empty>
}
