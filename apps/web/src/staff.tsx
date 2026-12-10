import { useContext, useState, type FormEvent } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, BookOpen, ChevronDown, ExternalLink, Flag, Inbox, LayoutDashboard, LifeBuoy, LogOut, Settings, Sparkles, Ticket as TicketIcon, Users, Zap } from 'lucide-react'
import type { Alert, Overview as Metrics, Workspace } from '@relaydesk/types'
import { errorText, stored, ToastContext, useActions, useScopeQuery, useSession, useWorkspace, useWorkspaceLive, WorkspaceContext } from './data'
import { AssistantScreen, Knowledge, SettingsScreen, Team } from './management'
import { Escalations, InboxScreen, Requests } from './queue'
import { Avatar, Brand, Empty, Load, PageTitle } from './ui'

const links = [
  ['', 'Overview', LayoutDashboard], ['requests', 'Support requests', TicketIcon],
  ['inbox', 'Inbox', Inbox], ['priority', 'Priority', Flag], ['escalations', 'Escalations', Zap],
  ['knowledge', 'Knowledge base', BookOpen], ['assistant', 'AI assistant', Sparkles],
  ['team', 'Team', Users], ['settings', 'Settings', Settings],
] as const

export function Staff() {
  const { api, session } = useSession()
  const query = useQueryClient()
  const [active, setActive] = useState(stored('relay.workspace') || '')
  const [add, setAdd] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const spaces = useQuery({ queryKey: ['workspaces', session?.user.id], enabled: !!session,
    queryFn: () => api.json<Workspace[]>('/workspaces') })
  if (!session) return <Navigate to="/login" replace/>
  if (!spaces.data) return <main className="auth-layout"><Link to="/"><Brand/></Link><Load error={spaces.error}/></main>
  const current = spaces.data.find(space => space.id === active) || spaces.data[0]
  function change(id: string) { stored('relay.workspace', id); setActive(id) }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setFailure(''); setBusy(true)
    try {
      const workspace = await api.json<Workspace>('/workspaces', { method: 'POST', body })
      await query.invalidateQueries({ queryKey: ['workspaces'] }); change(workspace.id); setAdd(false)
    } catch (error) { setFailure(errorText(error)) } finally { setBusy(false) }
  }
  if (add || !current) return <main className="auth-layout"><Link to="/"><Brand/></Link><section className="card auth-card">
    <h1>Create a workspace</h1><p>Choose a public code customers can use to find your support chat.</p>
    <form className="stack" onSubmit={create}><label>Business name<input name="name" required maxLength={120}/></label>
      <label>Business code<input name="code" required pattern="[a-z0-9][a-z0-9\-]{2,49}" placeholder="your-business"/></label>
      {failure && <p className="error" role="alert">{failure}</p>}<button className="primary" disabled={busy}>Create workspace</button>
    </form>
    {current ? <button className="text-button" onClick={() => setAdd(false)}>Back to workspace</button> :
      <button className="text-button" onClick={() => void api.logout().catch(() => {})}>Sign out</button>}
  </section></main>
  return <WorkspaceContext.Provider value={current}><Shell key={current.id} spaces={spaces.data} change={change} add={() => setAdd(true)}/></WorkspaceContext.Provider>
}

function Shell({ spaces, change, add }: { spaces: Workspace[]; change: (id: string) => void; add: () => void }) {
  useWorkspaceLive()
  const space = useWorkspace()
  const { api, session } = useSession()
  const [open, setOpen] = useState(false)
  const alerts = useScopeQuery<Alert[]>('/notifications')
  const { go } = useActions()
  const show = useContext(ToastContext)
  const location = useLocation()
  const unread = alerts.data?.filter(alert => !alert.read).length ?? 0
  const display = links.find(([segment]) => location.pathname === `/app${segment ? '/' + segment : ''}`)?.[1] || 'Workspace'
  return <div className="shell">
    <aside className="sidebar">
      <Link to="/app"><Brand/></Link>
      <label className="workspace-select"><Avatar name={space.name}/><select value={space.id} aria-label="Workspace" onChange={event => {
        if (event.target.value === 'new') add(); else change(event.target.value)
      }}>{spaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}<option value="new">+ Create workspace</option></select><ChevronDown size={16}/></label>
      <nav aria-label="Workspace modules">{links.map(([segment, title, Icon]) =>
        <NavLink key={title} end to={segment ? `/app/${segment}` : '/app'}><Icon size={19} aria-hidden/><span>{title}</span></NavLink>)}</nav>
      <div className="sidebar-foot"><Link to={`/chat/${space.code}`} target="_blank"><ExternalLink size={17}/> Public support chat</Link>
        <button onClick={() => void api.logout().catch(error => show(errorText(error), 'error'))}><LogOut size={17}/> Sign out</button></div>
    </aside>
    <div className="main-shell"><header className="topbar"><span>{space.name} <span className="crumb">/</span> {display}</span>
      <div className="row"><div className="alerts-anchor"><button className="icon alerts-button" aria-label={`Notifications, ${unread} unread`} aria-expanded={open} onClick={() => setOpen(!open)}><Bell size={19}/>{unread > 0 && <i/>}</button>
        {open && <section className="alerts-pop card"><h2>Notifications</h2>{alerts.data ? alerts.data.length ? alerts.data.map(alert =>
          <button key={alert.id} className={`alert-row ${alert.read ? '' : 'unread'}`} onClick={() => void go(`/notifications/${alert.id}/read`, 'POST')}>{alert.title}{!alert.read && <span>Mark read</span>}</button>
        ) : <Empty>No notifications.</Empty> : <Load error={alerts.error}/>}</section>}</div>
      <Avatar name={session!.user.name}/></div>
    </header>
    <main className="workspace"><Routes>
      <Route index element={<Overview/>}/><Route path="requests" element={<Requests key="all"/>}/>
      <Route path="priority" element={<Requests key="priority" priorityOnly/>}/><Route path="inbox" element={<InboxScreen/>}/>
      <Route path="knowledge" element={<Knowledge/>}/><Route path="assistant" element={<AssistantScreen/>}/>
      <Route path="escalations" element={<Escalations/>}/><Route path="team" element={<Team/>}/>
      <Route path="settings" element={<SettingsScreen/>}/><Route path="*" element={<Navigate to="/app" replace/>}/>
    </Routes></main></div>
  </div>
}

function Overview() {
  const data = useScopeQuery<Metrics>('/overview')
  if (!data.data) return <Load error={data.error}/>
  const metrics = data.data
  const tiles = [
    ['Conversations', metrics.conversations, Inbox], ['Total tickets', metrics.tickets, TicketIcon],
    ['Open tickets', metrics.statuses.open || 0, LifeBuoy], ['Escalated', metrics.statuses.escalated || 0, Zap],
    ['Resolved or closed', (metrics.statuses.resolved || 0) + (metrics.statuses.closed || 0), Flag],
    ['Knowledge documents', Object.values(metrics.documents).reduce((a, b) => a + b, 0), BookOpen],
  ] as const
  return <>
    <PageTitle title="Overview" text="Monitor support activity across your workspace."><Link className="button primary" to="/app/requests">View support requests</Link></PageTitle>
    <div className="metric-grid">{tiles.map(([title, count, Icon]) => <article className="card metric" key={title}><Icon size={19}/><span>{title}</span><strong>{count}</strong></article>)}</div>
    <div className="dashboard-grid">
      <section className="card section"><h2>Ticket categories</h2><Bars items={metrics.categories}/></section>
      <section className="card section"><h2>Ticket priorities</h2><Bars items={metrics.priorities}/></section>
      <section className="card section"><h2>Document processing</h2><Bars items={metrics.documents}/></section>
      <section className="card section"><h2>AI resolution rate</h2><strong className="metric-number">{metrics.ai_resolution_rate === null ? '—' : `${Math.round(metrics.ai_resolution_rate * 100)}%`}</strong><p>Customer-confirmed resolutions among confirmed resolutions, tickets and escalations.</p></section>
    </div>
    <section className="card section"><h2>Recent ticket activity</h2>{metrics.recent.length ? <ul className="plain-list">{metrics.recent.map(item =>
      <li key={item.id}><Link to={`/app/requests?ticket=${item.id}`}>{item.title}</Link></li>)}</ul> : <Empty>New customer tickets will appear here.</Empty>}</section>
  </>
}

function Bars({ items }: { items: Record<string, number> }) {
  const values = Object.entries(items)
  const max = Math.max(1, ...values.map(([, count]) => count))
  return values.length ? <div className="bars">{values.map(([name, count]) => <div key={name}><span>{name}</span><progress max={max} value={count} aria-label={name}/><strong>{count}</strong></div>)}</div> : <Empty>No records yet.</Empty>
}
