import { useEffect, useState } from 'react'
import { Alert, ScrollView, View } from 'react-native'
import { callStatuses, categories, label, needsTicketConfirmation, priorities, statuses, ticketRef, type CallRequest, type Conversation, type ConversationDetail, type CustomerCRMDetail, type CustomerRecord, type Escalation, type Member,
  type Message, type Overview, type Ticket, type TicketDetail } from '@relaydesk/types'
import { Button, Card, Chips, confirm, DashboardHeader, DashboardMetrics, err, Field, Messages, openAttachment, Page, Paragraph, Pending, pickFile, styles, Title, useActions, useApp, useScoped } from './core'

export type Detail =
  | { name: 'Ticket' | 'Conversation' | 'Article' | 'CustomerCRM'; id: string }
  | { name: 'Assistant' | 'Alerts' | 'Escalations' | 'Customer' | 'Customers' | 'Calls' }
type Open = (detail: Detail) => void

export function notificationDestination(kind: string, id: string): Detail | undefined {
  switch (kind) {
    case 'new_message':
      return { name: 'Conversation', id }
    case 'call_request':
    case 'call_cancelled':
      return { name: 'Calls' }
    case 'new_ticket':
    case 'urgent_ticket':
    case 'ticket_update':
    case 'assignment':
    case 'escalation':
      return { name: 'Ticket', id }
  }
}

export function Home({ open }: { open: Open }) {
  const overview = useScoped<Overview>('/overview')
  const urgent = useScoped<Ticket[]>('/tickets?priority=urgent&active=true')
  const conversations = useScoped<Conversation[]>('/conversations')
  const refresh = () => { void overview.refetch(); void urgent.refetch(); void conversations.refetch() }
  const data = overview.data
  return <Page refresh={refresh} refreshing={overview.isRefetching || urgent.isRefetching || conversations.isRefetching}>
    <DashboardHeader title="Support overview" description="See what needs attention across your workspace."/>
    {data ? <><DashboardMetrics items={[
      ['Open tickets', data.statuses.open || 0], ['Conversations', data.conversations], ['Escalations', data.statuses.escalated || 0],
    ]}/>
    <View style={styles.row}><Button title="Escalations" secondary onPress={() => open({ name: 'Escalations' })}/>
      <Button title="Customers" secondary onPress={() => open({ name: 'Customers' })}/>
      <Button title="Calls" secondary onPress={() => open({ name: 'Calls' })}/>
      <Button title="Test assistant" secondary onPress={() => open({ name: 'Assistant' })}/>
      <Button title="Notifications" secondary onPress={() => open({ name: 'Alerts' })}/></View>
    <Paragraph type="heading">Urgent tickets</Paragraph>
    {urgent.data ? urgent.data.length ? <ScrollView horizontal contentContainerStyle={styles.row}>{urgent.data.slice(0, 8).map(ticket =>
      <TicketCard key={ticket.id} ticket={ticket} open={open}/>)}</ScrollView> : <Card><Paragraph>No urgent tickets.</Paragraph></Card> : <Pending error={urgent.error}/>}
    <Paragraph type="heading">Recent conversations</Paragraph>
    {conversations.data ? conversations.data.length ? conversations.data.slice(0, 6).map(item =>
      <ConversationCard item={item} key={item.id} open={open}/>) : <Card><Paragraph>No customer conversations yet.</Paragraph></Card> :
      <Pending error={conversations.error}/>}
    <Card><Paragraph type="heading">AI support activity</Paragraph><Paragraph>Customer-confirmed AI resolutions: {data.outcomes.grounded ?? 0}</Paragraph>
      <Paragraph type="small">AI resolution rate: {data.ai_resolution_rate === null ? 'Awaiting customer feedback' : `${Math.round(data.ai_resolution_rate * 100)}%`}</Paragraph></Card>
    </> : <Pending error={overview.error} retry={refresh}/>}
  </Page>
}

function TicketCard({ ticket, open }: { ticket: Ticket; open: Open }) {
  return <Card accent={ticket.priority === 'urgent'} onPress={() => open({ name: 'Ticket', id: ticket.id })}>
    <Paragraph type="heading">{ticketRef(ticket)} · {ticket.title}</Paragraph><Paragraph type="small">{label(ticket.priority)} · {label(ticket.status)} · {ticket.category}</Paragraph>
  </Card>
}

export function Tickets({ open }: { open: Open }) {
  const [q, setQ] = useState('')
  const [priority, setPriority] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  useEffect(() => { setPage(0) }, [q, priority, status])
  const params = new URLSearchParams({ q, ...(priority ? { priority } : {}), ...(status ? { status } : {}), offset: String(page * 60) })
  const data = useScoped<Ticket[]>(`/tickets?${params}`)
  return <Page refresh={() => void data.refetch()} refreshing={data.isRefetching}><Title>Tickets</Title>
    <Field label="Search tickets" value={q} onChangeText={setQ} maxLength={150}/>
    <Paragraph type="small">Priority</Paragraph><Chips options={['', ...priorities]} value={priority} onChange={setPriority}/>
    <Paragraph type="small">Status</Paragraph><Chips options={['', ...statuses]} value={status} onChange={setStatus}/>
    {data.data ? data.data.length ? data.data.map(ticket => <TicketCard ticket={ticket} key={ticket.id} open={open}/>) :
      <Card><Paragraph>No tickets match these filters.</Paragraph></Card> : <Pending error={data.error} retry={() => void data.refetch()}/>}
    {(page > 0 || data.data?.length === 60) && <View style={styles.row}>
      <Button title="Previous" secondary onPress={() => setPage(page - 1)} disabled={!page}/>
      <Button title="Next" secondary onPress={() => setPage(page + 1)} disabled={data.data?.length !== 60}/></View>}
  </Page>
}

export function TicketScreen({ id, open }: { id: string; open: Open }) {
  const path = `/tickets/${id}`
  const data = useScoped<TicketDetail>(path)
  const team = useScoped<Member[]>('/team')
  const { go, busy } = useActions()
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [section, setSection] = useState('details')
  const ticket = data.data
  const patch = (body: unknown) => { if (!busy) void go(path, 'PATCH', body) }
  return <Page refresh={() => void data.refetch()} refreshing={data.isRefetching}>
    {ticket ? <><Title>{ticket.title}</Title><Paragraph>{ticket.description}</Paragraph>
      <Paragraph type="small">{ticketRef(ticket)} · {ticket.category} · ID {ticket.id}</Paragraph>
      <Button title={`Open conversation with ${ticket.customer.customer_name}`} secondary onPress={() => open({ name: 'Conversation', id: ticket.conversation_id })}/>
      <Chips options={['details', 'activity', 'escalation']} value={section} onChange={setSection}/>
      {section === 'details' && <>
        <Card><Paragraph type="heading">Status</Paragraph>
          {ticket.customer_user_id && <Paragraph type="small">The customer must confirm resolution or closure.</Paragraph>}
          <Chips options={statuses.filter(item => ticket.status === item || (item !== 'escalated' && !needsTicketConfirmation(item)))}
          value={ticket.status} onChange={status => patch({ status })}/></Card>
        <Card><Paragraph type="heading">Priority</Paragraph><Chips options={priorities} value={ticket.priority} onChange={priority => patch({ priority })}/></Card>
        <Card><Paragraph type="heading">Assignee</Paragraph>
          <Button title={ticket.assignee_id ? 'Unassign ticket' : 'Unassigned'} secondary disabled={busy || !ticket.assignee_id} onPress={() => patch({ assignee_id: null })}/>
          {team.data ? team.data.map(member =>
            <Button key={member.id} title={member.name} secondary={ticket.assignee_id !== member.user_id} disabled={busy} onPress={() => patch({ assignee_id: member.user_id })}/>) :
            <Pending error={team.error}/>}</Card>
      </>}
      {section === 'activity' && <><Card><Field label="Internal note" value={note} onChangeText={setNote} multiline maxLength={4000}/>
        <Button title="Add note" disabled={busy || !note.trim()} onPress={async () => {
          if (await go(`${path}/notes`, 'POST', { body: note })) setNote('')
        }}/></Card>
        {ticket.activity.length ? ticket.activity.map(item => <Card key={item.id}><Paragraph type="small">{label(item.kind)} · {new Date(item.created_at).toLocaleDateString()}</Paragraph>
          <Paragraph>{item.body}</Paragraph></Card>) : <Paragraph>No activity yet.</Paragraph>}</>}
      {section === 'escalation' && <Card><Field label="Reason for escalation" value={reason} onChangeText={setReason} multiline/>
        <Button title="Escalate ticket" disabled={busy || !reason.trim()} onPress={() => confirm('Escalate ticket', 'Notify human support about this ticket?', async () => {
          if (await go(`${path}/escalate`, 'POST', { body: reason })) setReason('')
        })}/></Card>}
    </> : <Pending error={data.error} retry={() => void data.refetch()}/>}
  </Page>
}

function ConversationCard({ item, open }: { item: Conversation; open: Open }) {
  return <Card accent={item.unread} onPress={() => open({ name: 'Conversation', id: item.id })}>
    <Paragraph type="heading">{item.customer_name}{item.unread ? ' · Unread' : ''}</Paragraph>
    <Paragraph type="small">{item.customer_email || 'Guest'} · {item.mode === 'ai' ? 'AI' : 'Human support'}</Paragraph>
  </Card>
}

export function Inbox({ open }: { open: Open }) {
  const [q, setQ] = useState('')
  const [mode, setMode] = useState('')
  const [unread, setUnread] = useState(false)
  const [page, setPage] = useState(0)
  useEffect(() => { setPage(0) }, [q, mode, unread])
  const params = new URLSearchParams({ q, mode, unread: String(unread), offset: String(page * 60) })
  const items = useScoped<Conversation[]>(`/conversations?${params}`)
  return <Page refresh={() => void items.refetch()} refreshing={items.isRefetching}><Title>Inbox</Title>
    <Field label="Search conversations" value={q} onChangeText={setQ} maxLength={120}/>
    <View style={styles.row}><Chips options={['', 'ai', 'human']} value={mode} onChange={setMode}/>
      <Button title="Unread" secondary={!unread} onPress={() => setUnread(!unread)}/></View>
    {items.data ? items.data.length ? items.data.map(item => <ConversationCard key={item.id} item={item} open={open}/>) :
      <Card><Paragraph>No conversations match these filters.</Paragraph></Card> : <Pending error={items.error} retry={() => void items.refetch()}/>}
    {(page > 0 || items.data?.length === 60) && <View style={styles.row}>
      <Button title="Previous" secondary onPress={() => setPage(page - 1)} disabled={!page}/>
      <Button title="Next" secondary onPress={() => setPage(page + 1)} disabled={items.data?.length !== 60}/></View>}
  </Page>
}

export function ConversationScreen({ id, open }: { id: string; open: Open }) {
  const path = `/conversations/${id}`
  const { api, space } = useApp()
  const state = useScoped<ConversationDetail>(path)
  const { go, busy } = useActions()
  const [draft, setDraft] = useState('')
  const [older, setOlder] = useState<Message[]>([])
  const [last, setLast] = useState(false)
  const [ticketForm, setTicketForm] = useState(false)
  const [ticketTitle, setTicketTitle] = useState('')
  const [ticketDetails, setTicketDetails] = useState('')
  const [category, setCategory] = useState<string>(categories[0])
  const [priority, setPriority] = useState<string>('medium')
  const root = `/w/${space!.id}${path}`
  const data = state.data
  useEffect(() => {
    void api.json(`${root}/read`, { method: 'POST' }).catch(() => {})
  }, [api, root])
  const seen = new Set(data?.messages.map(message => message.id))
  return <Page refresh={() => void state.refetch()} refreshing={state.isRefetching}>
    {data ? <><Title>{data.customer_name}</Title><Paragraph type="small">{data.customer_email || 'Guest'} · {data.mode === 'ai' ? 'AI handled' : 'Human handled'}</Paragraph>
      {data.mode === 'ai' && <Button title="Take over conversation" secondary disabled={busy} onPress={() => confirm('Take over', 'Switch this conversation to human support?', () => {
        void go(`${path}/takeover`, 'POST')
      })}/>}
      {!last && data.messages.length === 100 && <Button title="Load earlier messages" secondary onPress={async () => {
        try {
          const result = await api.json<ConversationDetail>(`${root}?offset=${100 + older.length}`)
          setOlder([...result.messages, ...older]); setLast(result.messages.length < 100)
        } catch (error) { Alert.alert('Could not load messages', err(error)) }
      }}/>}
      <Messages items={[...older.filter(message => !seen.has(message.id)), ...data.messages]}
        open={item => void openAttachment(api, `${root}/attachments/${item.id}`, item.attachment_name!)}/>
      <Button title={ticketForm ? 'Hide ticket form' : 'Create support ticket'} secondary onPress={() => setTicketForm(!ticketForm)}/>
      {ticketForm && <Card>
        <Field label="Ticket title" value={ticketTitle} onChangeText={setTicketTitle} maxLength={160}/>
        <Field label="Issue details" value={ticketDetails} onChangeText={setTicketDetails} multiline maxLength={4000}/>
        <Paragraph type="small">Category</Paragraph><Chips options={categories} value={category} onChange={setCategory}/>
        <Paragraph type="small">Priority</Paragraph><Chips options={priorities} value={priority} onChange={setPriority}/>
        <Button title="Create ticket" disabled={busy || ticketTitle.trim().length < 3 || !ticketDetails.trim()} onPress={async () => {
          const result = await go<Ticket>(`${path}/tickets`, 'POST', { title: ticketTitle, description: ticketDetails, category, priority })
          if (result) { setTicketForm(false); setTicketTitle(''); setTicketDetails(''); open({ name: 'Ticket', id: result.result.id }) }
        }}/></Card>}
      {data.mode === 'human' && <><Field label="Reply" value={draft} onChangeText={setDraft} multiline maxLength={4000}/>
        <View style={styles.row}><Button title="Send reply" disabled={busy || !draft.trim()} onPress={async () => {
          if (await go(`${path}/messages`, 'POST', { body: draft })) setDraft('')
        }}/><Button title="Attach file" secondary disabled={busy} onPress={async () => {
          try { const form = await pickFile(true); if (form) await go(`${path}/attachments`, 'POST', form) }
          catch (error) { Alert.alert('Could not attach file', err(error)) }
        }}/></View></>}
    </> : <Pending error={state.error} retry={() => void state.refetch()}/>}
  </Page>
}

export function EscalationScreen({ open }: { open: Open }) {
  const data = useScoped<Escalation[]>('/escalations')
  const { go, busy } = useActions()
  return <Page refresh={() => void data.refetch()} refreshing={data.isRefetching}><Title>Escalations</Title>
    {data.data ? data.data.length ? data.data.map(item => <Card key={item.id}>
      <Paragraph type="heading">{item.ticket.title}</Paragraph><Paragraph>{item.reason}</Paragraph>
      <Paragraph type="small">{item.summary}</Paragraph><Paragraph type="small">{item.resolved ? 'Resolved' : 'Needs support'}</Paragraph>
      <View style={styles.row}><Button title="View ticket" secondary onPress={() => open({ name: 'Ticket', id: item.ticket.id })}/>
        {!item.resolved && <Button title={item.ticket.customer_user_id ? "Request resolution" : "Resolve"} disabled={busy} onPress={() => void go(`/tickets/${item.ticket.id}`, 'PATCH', { status: 'resolved' })}/>}</View>
    </Card>) : <Card><Paragraph>No escalations yet.</Paragraph></Card> : <Pending error={data.error}/>}
  </Page>
}

export function CustomersScreen({ open }: { open: Open }) {
  const [q, setQ] = useState('')
  const data = useScoped<CustomerRecord[]>(`/customers?${new URLSearchParams(q ? { q } : {})}`)
  return (
    <Page refresh={() => void data.refetch()} refreshing={data.isRefetching}>
      <Title>Customers</Title>
      <Field label="Search customers" value={q} onChangeText={setQ} maxLength={120}/>
      {data.data ? data.data.length ? data.data.map(c => (
        <Card key={c.customer_key} onPress={() => open({ name: 'CustomerCRM', id: c.customer_key })}>
          <Paragraph type="heading">{c.name}</Paragraph>
          <Paragraph type="small">{c.email || 'Guest'} · {c.ticket_count} tickets · {c.conversation_count} chats</Paragraph>
        </Card>
      )) : <Card><Paragraph>No customer interactions yet.</Paragraph></Card> : <Pending error={data.error}/>}
    </Page>
  )
}

export function CustomerDetailScreen({ id, open }: { id: string; open: Open }) {
  const detail = useScoped<CustomerCRMDetail>(`/customers/${encodeURIComponent(id)}`)
  const { go, busy } = useActions()
  const [note, setNote] = useState('')
  const d = detail.data
  return (
    <Page refresh={() => void detail.refetch()} refreshing={detail.isRefetching}>
      {d ? (
        <>
          <Title>{d.customer.name}</Title>
          <Paragraph type="small">{d.customer.email || 'Guest customer'}</Paragraph>
          <Paragraph type="heading">Tickets ({d.tickets.length})</Paragraph>
          {d.tickets.map(t => (
            <Card key={t.id} onPress={() => open({ name: 'Ticket', id: t.id })}>
              <Paragraph>{ticketRef(t)} · {t.title}</Paragraph>
              <Paragraph type="small">{label(t.status)}</Paragraph>
            </Card>
          ))}
          <Paragraph type="heading">Internal CRM Notes</Paragraph>
          <Card>
            <Field label="Add internal note" value={note} onChangeText={setNote} multiline maxLength={4000}/>
            <Button title="Save note" disabled={busy || !note.trim()} onPress={async () => {
              if (await go(`/customers/${encodeURIComponent(id)}/notes`, 'POST', { body: note })) setNote('')
            }}/>
          </Card>
          {d.notes.map(n => (
            <Card key={n.id}>
              <Paragraph type="small">{new Date(n.created_at).toLocaleString()}</Paragraph>
              <Paragraph>{n.body}</Paragraph>
            </Card>
          ))}
        </>
      ) : <Pending error={detail.error} retry={() => void detail.refetch()}/>}
    </Page>
  )
}

export function CallsScreen() {
  const data = useScoped<CallRequest[]>('/calls')
  const refresh = () => void data.refetch()
  return (
    <Page refresh={refresh} refreshing={data.isRefetching}>
      <Title>Support calls</Title>
      {data.data ? data.data.length ? data.data.map(call => (
        <StaffCallCard key={JSON.stringify([call.id, call.status, call.scheduled_at, call.meeting_url])} call={call}/>
      )) : <Card><Paragraph>No call requests yet.</Paragraph></Card> : <Pending error={data.error} retry={refresh}/>}
    </Page>
  )
}

function StaffCallCard({ call }: { call: CallRequest }) {
  const { go, busy } = useActions()
  const [editing, setEditing] = useState(false)
  const [status, setStatus] = useState(call.status)
  const [meetingUrl, setMeetingUrl] = useState(call.meeting_url)
  const [scheduledAt, setScheduledAt] = useState(() => {
    if (!call.scheduled_at) return ''
    const date = new Date(call.scheduled_at)
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', ' ')
  })

  async function save() {
    const input = scheduledAt.trim()
    const date = input ? new Date(input.replace(' ', 'T')) : null
    if (date && (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(input) || !Number.isFinite(date.getTime()))) {
      Alert.alert('Check the scheduled time', 'Enter the local date and time as YYYY-MM-DD HH:mm.')
      return
    }
    const result = await go(`/calls/${call.id}`, 'PATCH', {
      status, scheduled_at: date?.toISOString() ?? null, meeting_url: meetingUrl.trim(),
    })
    if (result) setEditing(false)
  }

  return <Card>
    <Paragraph type="heading">{call.topic}</Paragraph>
    <Paragraph type="small">{call.customer_name} · {label(call.status)}</Paragraph>
    {!!call.preferred_time && <Paragraph type="small">Preferred: {call.preferred_time}</Paragraph>}
    {call.scheduled_at && <Paragraph>Scheduled {new Date(call.scheduled_at).toLocaleString()}</Paragraph>}
    {editing ? <>
      <Chips options={callStatuses} value={status} onChange={next => setStatus(next as CallRequest['status'])}/>
      <Field label="Scheduled time (local)" placeholder="YYYY-MM-DD HH:mm" value={scheduledAt} onChangeText={setScheduledAt} maxLength={16}/>
      <Field label="Meeting URL (optional)" value={meetingUrl} onChangeText={setMeetingUrl} autoCapitalize="none" keyboardType="url"/>
      <View style={styles.row}>
        <Button title="Save update" disabled={busy} onPress={() => void save()}/>
        <Button title="Close editor" secondary disabled={busy} onPress={() => setEditing(false)}/>
      </View>
    </> : <Button title="Edit call" secondary onPress={() => setEditing(true)}/>}
  </Card>
}
