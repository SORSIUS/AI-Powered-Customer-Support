import { useContext, useState, type FormEvent } from 'react'
import { Copy, FileText, Upload } from 'lucide-react'
import { label, type Answer, type Article, type Assistant, type Execution, type Hit, type KnowledgeDocument, type Member, type Session, type Workspace } from '@relaydesk/types'
import { useQueryClient } from '@tanstack/react-query'
import { date, errorText, ToastContext, useActions, useScopeQuery, useSession, useWorkspace } from './data'
import { Badge, Empty, Load, PageTitle, Sources } from './ui'

const dataOf = (event: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(event.currentTarget))
const manage = (space: Workspace) => space.role === 'owner' || space.role === 'admin'

export function Knowledge() {
  const space = useWorkspace()
  const { api } = useSession()
  const { go, busy } = useActions()
  const [editing, setEditing] = useState<{ id?: string; article?: Article }>()
  const [hits, setHits] = useState<Hit[]>()
  const [failure, setFailure] = useState('')
  const [searching, setSearching] = useState(false)
  const rows = useScopeQuery<KnowledgeDocument[]>('/documents')
  const upload = (file: File, id?: string) => {
    const form = new FormData(); form.append('file', file)
    void go(id ? `/documents/${id}` : '/documents', id ? 'PUT' : 'POST', form, 'Document queued')
  }
  return <><PageTitle title="Knowledge base" text="Manage the sources your assistant can use.">{manage(space) && <div className="row wrap">
    <button className="secondary" onClick={() => setEditing({})}>Add FAQ or article</button>
    <label className="button primary upload"><Upload size={17}/> Upload document<input type="file" accept=".pdf,.docx,.txt" disabled={busy} onChange={e => {
      const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file)
    }}/></label></div>}</PageTitle>
    <section className="card section"><h2>Semantic search</h2><form className="compose" onSubmit={async e => {
      e.preventDefault(); const { q } = dataOf(e); setSearching(true); setFailure('')
      try { setHits(await api.json<Hit[]>(`/w/${space.id}/knowledge/search?q=${encodeURIComponent(String(q))}`)) }
      catch (error) { setFailure(errorText(error)) } finally { setSearching(false) }
    }}><input name="q" aria-label="Search knowledge" placeholder="Search indexed content…" minLength={2} required/><button className="secondary" disabled={searching}>Search</button></form>
      {failure && <p role="alert" className="error">{failure}</p>}{hits && (hits.length ? hits.map(hit =>
        <article className="knowledge-hit" key={hit.id}><Sources sources={[hit]}/><p>{hit.text}</p></article>) : <Empty>No matching evidence.</Empty>)}
    </section>
    {editing && <section className="card section"><h2>{editing.id ? 'Edit article' : 'New knowledge article'}</h2>
      <form key={editing.id || 'new'} className="stack" onSubmit={async e => {
        e.preventDefault()
        if (await go(editing.id ? `/articles/${editing.id}` : '/articles', editing.id ? 'PUT' : 'POST', dataOf(e), 'Article queued')) setEditing(undefined)
      }}><label>Title<input name="title" required maxLength={120} defaultValue={editing.article?.title}/></label>
        <label>Type<select name="kind" defaultValue={editing.article?.kind || 'faq'}><option value="faq">FAQ</option><option value="article">Article</option></select></label>
        <label>Content<textarea name="content" required maxLength={80000} rows={7} defaultValue={editing.article?.content}/></label>
        <div className="row"><button className="primary" disabled={busy}>Save</button><button className="secondary" type="button" onClick={() => setEditing(undefined)}>Cancel</button></div></form>
    </section>}
    <section className="card section"><h2>Documents</h2>{rows.data ? rows.data.length ? rows.data.map(item =>
      <article className="document-row" key={item.id}><FileText size={21}/><div><strong>{item.name}</strong><small>{label(item.kind)} · {date(item.updated_at)}</small>{item.error && <small className="error">{item.error}</small>}</div><Badge value={item.status}/>
        {manage(space) && <div className="row wrap">
          {['faq', 'article'].includes(item.kind) ? <button className="text-button" onClick={async () => {
            try { setEditing({ id: item.id, article: await api.json(`/w/${space.id}/articles/${item.id}`) }) }
            catch (error) { setFailure(errorText(error)) }
          }}>Edit</button> : <label className="text-button upload">Replace<input type="file" accept=".pdf,.docx,.txt" disabled={busy} onChange={e => {
            const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file, item.id)
          }}/></label>}
          {['completed', 'failed'].includes(item.status) && <button className="text-button" disabled={busy} onClick={() => void go(`/documents/${item.id}/retry`, 'POST', undefined, 'Document queued')}>{item.status === 'failed' ? 'Retry' : 'Reprocess'}</button>}
          <button className="text-button danger" disabled={busy} onClick={() => {
            if (window.confirm(`Delete "${item.name}" from your knowledge base?`)) void go(`/documents/${item.id}`, 'DELETE', undefined, 'Document deleted')
          }}>Delete</button>
        </div>}</article>) : <Empty>Upload a PDF, DOCX or TXT file, or add an FAQ.</Empty> : <Load error={rows.error}/>}</section>
  </>
}

export function AssistantScreen() {
  const space = useWorkspace()
  const config = useScopeQuery<Assistant>('/assistant', true, false)
  const executions = useScopeQuery<Execution[]>('/executions')
  const { go, busy } = useActions()
  const [answer, setAnswer] = useState<Answer>()
  return <><PageTitle title="AI assistant" text="Configure your assistant, test answers and review tool activity."/>
    <div className="dashboard-grid align-top"><section className="card section"><h2>Configuration</h2>{config.data ?
      <form className="stack" onSubmit={async e => {
        e.preventDefault()
        const { suggestions, ...body } = dataOf(e)
        await go('/assistant', 'PUT', { ...body, suggestions: String(suggestions).split('\n').map(text => text.trim()).filter(Boolean) }, 'Assistant settings saved')
      }}><fieldset className="stack" disabled={!manage(space) || busy}>
        <label>Assistant name<input name="name" required maxLength={120} defaultValue={config.data.name}/></label>
        <label>Welcome message<textarea name="welcome" required maxLength={4000} defaultValue={config.data.welcome}/></label>
        <label>Behavior preferences<textarea name="behavior" maxLength={1400} defaultValue={config.data.behavior}/></label>
        <label>Fallback message<textarea name="fallback" required maxLength={4000} defaultValue={config.data.fallback}/></label>
        <label>Suggested questions (up to four, one per line)<textarea name="suggestions" defaultValue={config.data.suggestions.join('\n')}/></label>
        {manage(space) && <button className="primary">Save settings</button>}
      </fieldset></form> : <Load error={config.error}/>}</section>
      <section className="card section stack"><h2>Test the assistant</h2><form className="stack" onSubmit={async e => {
        e.preventDefault()
        const response = await go<Answer>('/assistant/test', 'POST', dataOf(e))
        if (response) setAnswer(response.result)
      }}><label>Question<textarea name="body" required maxLength={4000} placeholder="Ask a question your knowledge base can answer"/></label>
        <button className="primary" disabled={busy}>Run test</button></form>
        {answer && <div className="bubble assistant"><Badge value={answer.status}/><p>{answer.body}</p><Sources sources={answer.sources || []}/></div>}
      </section></div>
    <section className="card section"><h2>Agent execution history</h2>{executions.data ? executions.data.length ? executions.data.map(run =>
      <details className="run" key={run.id}><summary>{label(run.route)} · {label(run.status)} · {date(run.created_at)}</summary>
        {run.tools.length ? <ul>{run.tools.map(tool => <li key={tool.id}><code>{tool.name}</code> · {label(tool.outcome)}</li>)}</ul> : <p>No tools recorded.</p>}</details>) :
      <Empty>No agent activity yet.</Empty> : <Load error={executions.error}/>}</section></>
}

export function Team() {
  const space = useWorkspace()
  const members = useScopeQuery<Member[]>('/team')
  const { go, busy } = useActions()
  const [link, setLink] = useState('')
  return <><PageTitle title="Team" text="Invite support agents and manage workspace access."/>
    {manage(space) && <section className="card section"><h2>Invite a member</h2><form className="filters" onSubmit={async e => {
      e.preventDefault()
      const result = await go<{ link: string }>('/team/invite', 'POST', dataOf(e), 'Invitation created')
      if (result) setLink(result.result.link)
    }}><input name="email" type="email" aria-label="Email address" placeholder="name@company.com" required/><select name="role" aria-label="Role">
      <option value="agent">Support agent</option>{space.role === 'owner' && <option value="admin">Administrator</option>}</select><button disabled={busy} className="primary">Create invitation</button></form>
      {link && <CopyField label="Invitation link" value={link}/>}</section>}
    <section className="card section"><h2>Members</h2>{members.data ? members.data.map(member => <article className="document-row" key={member.id}>
      <div><strong>{member.name}</strong><small>{member.email}</small></div>
      {space.role === 'owner' && member.role !== 'owner' ? <><select aria-label={`Role for ${member.name}`} value={member.role} disabled={busy}
        onChange={e => void go(`/team/${member.id}`, 'PATCH', { role: e.target.value }, 'Role updated')}><option value="agent">Support agent</option><option value="admin">Administrator</option></select>
        <button className="text-button danger" disabled={busy} onClick={() => {
          if (window.confirm(`Remove ${member.name} from this workspace?`)) void go(`/team/${member.id}`, 'DELETE', undefined, 'Member removed')
        }}>Remove</button></> : <Badge value={member.role}/>}</article>) : <Load error={members.error}/>}</section>
  </>
}

function CopyField({ label: title, value }: { label: string; value: string }) {
  const toast = useContext(ToastContext)
  return <label>{title}<span className="compose"><input value={value} readOnly onFocus={e => e.currentTarget.select()}/><button type="button" className="secondary icon" aria-label={`Copy ${title}`} onClick={() => {
    void navigator.clipboard.writeText(value).then(() => toast('Copied to clipboard')).catch(() => toast('Select and copy the field manually.', 'error'))
  }}><Copy size={17}/></button></span></label>
}

export function SettingsScreen() {
  const space = useWorkspace()
  const business = useScopeQuery<Workspace>('/business', true, false)
  const preferences = useScopeQuery<{ push: boolean }>('/preferences')
  const { api, session } = useSession()
  const client = useQueryClient()
  const show = useContext(ToastContext)
  const { go, busy } = useActions()
  const url = `${window.location.origin}/chat/${space.code}`
  return <><PageTitle title="Settings" text="Manage branding, account information and customer access."/>
    <div className="dashboard-grid align-top">
      <section className="card section"><h2>Business profile and branding</h2>{business.data ?
        <form className="stack" onSubmit={async e => {
          e.preventDefault()
          if (await go('/business', 'PATCH', dataOf(e), 'Business profile saved')) await client.invalidateQueries({ queryKey: ['workspaces'] })
        }}><fieldset className="stack" disabled={!manage(space) || busy}>
          <label>Name<input name="name" defaultValue={business.data.name} required maxLength={120}/></label>
          <label>Description<textarea name="description" defaultValue={business.data.description} maxLength={900}/></label>
          <label>Logo URL<input name="logo_url" type="url" defaultValue={business.data.logo_url}/></label>
          <label>Brand accent<input name="accent" type="color" defaultValue={business.data.accent}/></label>
          {manage(space) && <button className="primary">Save profile</button>}
        </fieldset></form> : <Load error={business.error}/>}</section>
      <section className="card section stack"><h2>Public chat</h2><CopyField label="Support link" value={url}/>
        <CopyField label="Website embed" value={`<iframe title="Customer support" src="${url}?embed=1" width="400" height="650" loading="lazy"></iframe>`}/>
        <a href={url} target="_blank" rel="noreferrer" className="button secondary">Open public chat</a>
      </section>
      <section className="card section"><h2>Account &amp; security</h2><form className="stack" onSubmit={async e => {
        e.preventDefault()
        try {
          const user = await api.json<Session['user']>('/auth/me', { method: 'PATCH', body: dataOf(e) })
          api.updateUser(user); show('Account updated')
        } catch (error) { show(errorText(error), 'error') }
      }}><label>Name<input name="name" defaultValue={session?.user.name} required maxLength={120}/></label>
        <label>Email<input value={session?.user.email || ''} readOnly/></label><button className="primary">Save account</button></form>
        <div className="row wrap"><a href="/recover">Reset password</a>
          <button className="text-button" onClick={() => void api.logout().catch(error => show(errorText(error), 'error'))}>Sign out</button></div>
      </section>
      <section className="card section"><h2>Notifications</h2>{preferences.data ?
        <label className="checkbox"><input type="checkbox" disabled={busy} checked={preferences.data.push} onChange={e => void go('/preferences', 'PUT', { push: e.target.checked }, 'Notification preference saved')}/>Mobile push notifications</label> :
        <Load error={preferences.error}/>}</section>
    </div></>
}
