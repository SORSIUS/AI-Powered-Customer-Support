import { useEffect, useState } from 'react'
import { Alert, View } from 'react-native'
import * as SecureStore from 'expo-secure-store'
import * as Linking from 'expo-linking'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { subscribe } from '@relaydesk/api'
import {
  categories, label, needsTicketConfirmation, priorities, ticketRef,
  type Action, type Alert as AlertRow, type CallRequest, type CustomerConversationDetail,
  type CustomerConversationSummary, type CustomerOverview, type CustomerPreferences, type CustomerTicketDetail,
  type GuestHistory, type GuestSession, type PublicBusiness, type PublicBusinessCard, type Ticket, type User,
} from '@relaydesk/types'
import {
  API_URL, Button, Card, Chips, confirm, DashboardHeader, DashboardMetrics, err, Field, Messages, openAttachment, Page, Paragraph,
  Pending, pickFile, styles, Title, useApp, useCustomerActions, useCustomerScoped,
} from './core'
import { getSupportPushToken } from './push'

export type CustomerDetail =
  | { name: 'CustomerBusiness'; code: string }
  | { name: 'CustomerTicket'; id: string }
  | { name: 'CustomerConversation'; id: string }
  | { name: 'CustomerAlerts' | 'CustomerCalls' | 'CustomerHistory' }

type OpenCustomer = (detail: CustomerDetail) => void

function extractCode(text: string) {
  const raw = text.trim()
  const value = raw.includes('/') ? raw.match(/\/(?:chat|businesses)\/([a-z0-9-]+)(?:[/?#]|$)/i)?.[1] : raw
  return (value || '').toLowerCase()
}

export function CustomerHome({ open }: { open: OpenCustomer }) {
  const overview = useCustomerScoped<CustomerOverview>('/overview')
  const data = overview.data
  return (
    <Page refresh={() => void overview.refetch()} refreshing={overview.isRefetching}>
      <DashboardHeader title="Customer overview" description="Follow your support tickets, conversations, and calls."/>
      <View style={styles.row}>
        <Button title="Support calls" secondary onPress={() => open({ name: 'CustomerCalls' })}/>
        <Button title="Support history" secondary onPress={() => open({ name: 'CustomerHistory' })}/>
      </View>
      {data ? (
        <>
          <DashboardMetrics items={[
            ['Open tickets', data.stats.open_tickets], ['Conversations', data.stats.conversations], ['Active calls', data.stats.active_calls],
          ]}/>
          <Paragraph type="heading">Recent tickets</Paragraph>
          {data.recent_tickets.length ? data.recent_tickets.map(t => (
            <Card key={t.id} onPress={() => open({ name: 'CustomerTicket', id: t.id })}>
              <Paragraph type="heading">{ticketRef(t)} · {t.title}</Paragraph>
              <Paragraph type="small">{t.business_name || 'Business'} · {label(t.status)}</Paragraph>
            </Card>
          )) : <Card><Paragraph>No tickets yet. Discover a business to get help.</Paragraph></Card>}
          <Paragraph type="heading">Recent conversations</Paragraph>
          {data.recent_conversations.length ? data.recent_conversations.map(c => (
            <Card key={c.id} onPress={() => open({ name: 'CustomerConversation', id: c.id })}>
              <Paragraph type="heading">{c.business_name || 'Support chat'}</Paragraph>
              <Paragraph type="small">{c.mode === 'ai' ? 'AI Assistant' : 'Human support'}</Paragraph>
            </Card>
          )) : <Card><Paragraph>No conversations yet.</Paragraph></Card>}
        </>
      ) : <Pending error={overview.error} retry={() => void overview.refetch()}/>}
    </Page>
  )
}

export function CustomerCallsScreen() {
  const calls = useCustomerScoped<CallRequest[]>('/calls')
  const { go, busy } = useCustomerActions()
  const refresh = () => void calls.refetch()

  return <Page refresh={refresh} refreshing={calls.isRefetching}>
    <Title>Your support calls</Title>
    {calls.data ? calls.data.length ? calls.data.map(call => (
      <Card key={call.id}>
        <Paragraph type="heading">{call.topic}</Paragraph>
        <Paragraph type="small">{call.business_name} · {label(call.status)}</Paragraph>
        {call.scheduled_at && <Paragraph>Scheduled {new Date(call.scheduled_at).toLocaleString()}</Paragraph>}
        {!!call.resolution_notes && <Paragraph>{call.resolution_notes}</Paragraph>}
        {call.meeting_url && /^https?:\/\//i.test(call.meeting_url) && ['accepted', 'scheduled', 'in_progress'].includes(call.status) &&
          <Button title="Join meeting" onPress={() => {
            void Linking.openURL(call.meeting_url).catch(error => Alert.alert('Could not open meeting', err(error)))
          }}/>}
        {['requested', 'accepted', 'scheduled'].includes(call.status) && <Button title="Cancel call request" secondary disabled={busy}
          onPress={() => confirm('Cancel call request?', call.topic, () => void go(`/calls/${call.id}/cancel`, 'POST'))}/>}
      </Card>
    )) : <Card><Paragraph>No call requests yet. Open a business profile to request a call.</Paragraph></Card> :
      <Pending error={calls.error} retry={refresh}/>}
  </Page>
}

export function DiscoverBusinesses({ open }: { open: OpenCustomer }) {
  const { api } = useApp()
  const [q, setQ] = useState('')
  const businesses = useQuery({
    queryKey: ['public-businesses', q],
    queryFn: () => api.json<PublicBusinessCard[]>(`/public/businesses?${new URLSearchParams(q ? { q } : {})}`, { token: null }),
  })
  return (
    <Page refresh={() => void businesses.refetch()} refreshing={businesses.isRefetching}>
      <Title>Discover businesses</Title>
      <Field label="Search businesses" value={q} onChangeText={setQ} maxLength={120}/>
      {businesses.data ? businesses.data.length ? businesses.data.map(b => (
        <Card key={b.id} onPress={() => open({ name: 'CustomerBusiness', code: b.code })}>
          <Paragraph type="heading">{b.name}</Paragraph>
          <Paragraph type="small">{b.category}</Paragraph>
          {!!b.description && <Paragraph>{b.description}</Paragraph>}
        </Card>
      )) : <Card><Paragraph>No public businesses match your search.</Paragraph></Card> : <Pending error={businesses.error}/>}
    </Page>
  )
}

export function CustomerBusinessScreen({ code, open }: { code: string; open: OpenCustomer }) {
  const { api } = useApp()
  const { go, busy } = useCustomerActions()
  const biz = useQuery({
    queryKey: ['public', code],
    queryFn: () => api.json<PublicBusiness>(`/public/${encodeURIComponent(code)}`, { token: null }),
  })
  const [mode, setMode] = useState<'none' | 'ticket' | 'call'>('none')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState<string>(categories[0])
  const [priority, setPriority] = useState<string>('medium')
  const [topic, setTopic] = useState('')
  const [preferredTime, setPreferredTime] = useState('')
  const [phone, setPhone] = useState('')

  if (!biz.data) return <Page><Pending error={biz.error} retry={() => void biz.refetch()}/></Page>
  const b = biz.data

  return (
    <Page>
      <Title>{b.name}</Title>
      <Paragraph type="small">{b.category}</Paragraph>
      {!!b.description && <Paragraph>{b.description}</Paragraph>}
      <View style={styles.row}>
        <Button title="Start chat" disabled={busy} onPress={async () => {
          const res = await go<{ id: string }>(`/businesses/${encodeURIComponent(code)}/conversations`, 'POST')
          if (res) open({ name: 'CustomerConversation', id: res.result.id })
        }}/>
        <Button title="Open ticket" secondary onPress={() => setMode(mode === 'ticket' ? 'none' : 'ticket')}/>
        <Button title="Request call" secondary onPress={() => setMode(mode === 'call' ? 'none' : 'call')}/>
      </View>
      {mode === 'ticket' && (
        <Card>
          <Paragraph type="heading">New support ticket</Paragraph>
          <Field label="Subject" value={title} onChangeText={setTitle} maxLength={160}/>
          <Field label="Description" value={description} onChangeText={setDescription} multiline maxLength={4000}/>
          <Paragraph type="small">Category</Paragraph>
          <Chips options={categories} value={category} onChange={setCategory}/>
          <Paragraph type="small">Priority</Paragraph>
          <Chips options={priorities} value={priority} onChange={setPriority}/>
          <Button title="Submit ticket" disabled={busy || title.trim().length < 3 || !description.trim()} onPress={async () => {
            const res = await go<Ticket>(`/businesses/${encodeURIComponent(code)}/tickets`, 'POST', { title, description, category, priority })
            if (res) { setMode('none'); setTitle(''); setDescription(''); open({ name: 'CustomerTicket', id: res.result.id }) }
          }}/>
        </Card>
      )}
      {mode === 'call' && (
        <Card>
          <Paragraph type="heading">Request a support call</Paragraph>
          <Field label="Topic" value={topic} onChangeText={setTopic} maxLength={160}/>
          <Field label="Preferred time" value={preferredTime} onChangeText={setPreferredTime} maxLength={120}/>
          <Field label="Phone" value={phone} onChangeText={setPhone} maxLength={40}/>
          <Button title="Request call" disabled={busy || topic.trim().length < 3} onPress={async () => {
            const res = await go(`/businesses/${encodeURIComponent(code)}/calls`, 'POST', {
              topic, preferred_time: preferredTime, customer_phone: phone,
            })
            if (res) { setMode('none'); setTopic(''); Alert.alert('Call requested') }
          }}/>
        </Card>
      )}
    </Page>
  )
}

export function CustomerTicketsTab({ open }: { open: OpenCustomer }) {
  const [q, setQ] = useState('')
  const tickets = useCustomerScoped<Ticket[]>(`/tickets?${new URLSearchParams(q ? { q } : {})}`)
  return (
    <Page refresh={() => void tickets.refetch()} refreshing={tickets.isRefetching}>
      <Title>My tickets</Title>
      <Field label="Search tickets" value={q} onChangeText={setQ} maxLength={120}/>
      {tickets.data ? tickets.data.length ? tickets.data.map(t => (
        <Card key={t.id} onPress={() => open({ name: 'CustomerTicket', id: t.id })}>
          <Paragraph type="heading">{ticketRef(t)} · {t.title}</Paragraph>
          <Paragraph type="small">{t.business_name} · {label(t.priority)} · {label(t.status)}</Paragraph>
        </Card>
      )) : <Card><Paragraph>No tickets yet.</Paragraph></Card> : <Pending error={tickets.error}/>}
    </Page>
  )
}

export function CustomerTicketDetailScreen({ id }: { id: string }) {
  const { api } = useApp()
  const { go, busy } = useCustomerActions()
  const detail = useCustomerScoped<CustomerTicketDetail>(`/tickets/${id}`)
  const [reply, setReply] = useState('')
  const t = detail.data
  return (
    <Page refresh={() => void detail.refetch()} refreshing={detail.isRefetching}>
      {t ? (
        <>
          <Title>{ticketRef(t)} · {t.title}</Title>
          <Paragraph type="small">{t.business?.name} · {label(t.status)} · {label(t.priority)}</Paragraph>
          <Paragraph>{t.description}</Paragraph>
          {needsTicketConfirmation(t.status) && (
            <Card accent>
              <Paragraph type="heading">{t.status === 'confirm_closure' ? 'Can we close this ticket?' : 'Is your issue resolved?'}</Paragraph>
              <Paragraph>The support team is waiting for your confirmation.</Paragraph>
              <Button title={t.status === 'confirm_closure' ? 'Yes, close ticket' : 'Yes, issue resolved'} disabled={busy}
                onPress={() => void go(`/tickets/${t.id}/confirmation`, 'POST', { status: t.status, accepted: true })}/>
              <Button title="I still need help" secondary disabled={busy}
                onPress={() => void go(`/tickets/${t.id}/confirmation`, 'POST', { status: t.status, accepted: false })}/>
            </Card>
          )}
          {(t.status === 'resolved' || t.status === 'closed') && (
            <Button title="Reopen ticket" secondary disabled={busy} onPress={() => void go(`/tickets/${t.id}/reopen`, 'POST')}/>
          )}
          <Messages items={t.messages} open={msg => void openAttachment(api, `/customer/conversations/${t.conversation_id}/attachments/${msg.id}`, msg.attachment_name!)}/>
          <Field label="Reply" value={reply} onChangeText={setReply} multiline maxLength={4000}/>
          <Button title="Send reply" disabled={busy || !reply.trim()} onPress={async () => {
            if (await go(`/tickets/${t.id}/messages`, 'POST', { body: reply })) setReply('')
          }}/>
        </>
      ) : <Pending error={detail.error} retry={() => void detail.refetch()}/>}
    </Page>
  )
}

export function CustomerMessagesTab({ open }: { open: OpenCustomer }) {
  const convs = useCustomerScoped<CustomerConversationSummary[]>('/conversations')
  return (
    <Page refresh={() => void convs.refetch()} refreshing={convs.isRefetching}>
      <Title>Messages</Title>
      <Button title="Support calls" secondary onPress={() => open({ name: 'CustomerCalls' })}/>
      {convs.data ? convs.data.length ? convs.data.map(c => (
        <Card key={c.id} onPress={() => open({ name: 'CustomerConversation', id: c.id })}>
          <Paragraph type="heading">{c.business_name}</Paragraph>
          <Paragraph type="small">{c.mode === 'ai' ? 'AI Assistant' : 'Human support'}</Paragraph>
        </Card>
      )) : <Card><Paragraph>No conversations yet.</Paragraph></Card> : <Pending error={convs.error} retry={() => void convs.refetch()}/>}
    </Page>
  )
}

export function CustomerConversationDetailScreen({ id, open }: { id: string; open: OpenCustomer }) {
  const { api } = useApp()
  const { go, busy } = useCustomerActions()
  const detail = useCustomerScoped<CustomerConversationDetail>(`/conversations/${id}`)
  const [draft, setDraft] = useState('')
  const d = detail.data
  return (
    <Page refresh={() => void detail.refetch()} refreshing={detail.isRefetching}>
      {d ? (
        <>
          <Title>{d.business?.name || 'Support Chat'}</Title>
          <Paragraph type="small">{d.mode === 'human' ? 'Human support' : 'AI Support Assistant'}</Paragraph>
          <Messages items={d.messages} open={msg => void openAttachment(api, `/customer/conversations/${d.id}/attachments/${msg.id}`, msg.attachment_name!)}/>
          <Field label="Message" value={draft} onChangeText={setDraft} multiline maxLength={4000}/>
          <View style={styles.row}>
            <Button title="Send" disabled={busy || !draft.trim()} onPress={async () => {
              if (await go(`/conversations/${d.id}/messages`, 'POST', { body: draft, action: 'message' })) setDraft('')
            }}/>
            <Button title="Open ticket" secondary disabled={busy || !draft.trim()} onPress={() => confirm('Open ticket', 'Create a ticket from this message?', async () => {
              if (await go(`/conversations/${d.id}/messages`, 'POST', { body: draft, action: 'create_ticket' })) setDraft('')
            })}/>
            {d.mode === 'ai' && (
              <Button title="Request human" secondary disabled={busy} onPress={() => confirm('Request human', 'Transfer this chat to a human agent?', async () => {
                if (await go(`/conversations/${d.id}/messages`, 'POST', { body: draft || 'Please connect me with a human.', action: 'request_human' })) setDraft('')
              })}/>
            )}
          </View>
          {d.tickets.map(t => (
            <Card key={t.id} onPress={() => open({ name: 'CustomerTicket', id: t.id })}>
              <Paragraph>{ticketRef(t)} · {t.title}</Paragraph>
              <Paragraph type="small">{label(t.status)}</Paragraph>
            </Card>
          ))}
        </>
      ) : <Pending error={detail.error} retry={() => void detail.refetch()}/>}
    </Page>
  )
}

export function CustomerAlertsScreen({ open }: { open: OpenCustomer }) {
  const alerts = useCustomerScoped<AlertRow[]>('/notifications')
  const { go, busy } = useCustomerActions()
  return (
    <Page refresh={() => void alerts.refetch()} refreshing={alerts.isRefetching}>
      <Title>Notifications</Title>
      {alerts.data ? alerts.data.length ? alerts.data.map(a => (
        <Card key={a.id} accent={!a.read}>
          <Paragraph type="heading">{a.title}</Paragraph>
          <Paragraph type="small">{a.business_name ? `${a.business_name} · ` : ''}{new Date(a.created_at).toLocaleString()}</Paragraph>
          <View style={styles.row}>
            <Button title="Open" secondary onPress={() => {
              if (a.kind.startsWith('ticket') || a.kind === 'escalation') open({ name: 'CustomerTicket', id: a.resource_id })
              else if (a.kind === 'business_reply' || a.kind === 'agent_joined') open({ name: 'CustomerConversation', id: a.resource_id })
              else if (a.kind === 'call_update') open({ name: 'CustomerCalls' })
              if (!a.read) void go(`/notifications/${a.id}/read`, 'POST')
            }}/>
            {!a.read && <Button title="Mark read" secondary disabled={busy} onPress={() => void go(`/notifications/${a.id}/read`, 'POST')}/>}
          </View>
        </Card>
      )) : <Card><Paragraph>No notifications yet.</Paragraph></Card> : <Pending error={alerts.error} retry={() => void alerts.refetch()}/>}
    </Page>
  )
}

export function CustomerHistoryScreen({ open }: { open: OpenCustomer }) {
  const tickets = useCustomerScoped<Ticket[]>('/tickets')
  const conversations = useCustomerScoped<CustomerConversationSummary[]>('/conversations')
  const calls = useCustomerScoped<CallRequest[]>('/calls')
  const error = tickets.error || conversations.error || calls.error
  const refresh = () => { void tickets.refetch(); void conversations.refetch(); void calls.refetch() }
  return <Page refresh={refresh} refreshing={tickets.isRefetching || conversations.isRefetching || calls.isRefetching}>
    <Title>Support history</Title>
    {tickets.data && conversations.data && calls.data ? <>
      <Paragraph type="heading">Tickets</Paragraph>
      {tickets.data.length ? tickets.data.map(ticket => <Card key={ticket.id}
        onPress={() => open({ name: 'CustomerTicket', id: ticket.id })}>
        <Paragraph type="heading">{ticketRef(ticket)} · {ticket.title}</Paragraph>
        <Paragraph type="small">{label(ticket.status)}</Paragraph>
      </Card>) : <Card><Paragraph>No tickets yet.</Paragraph></Card>}
      <Paragraph type="heading">Conversations and calls</Paragraph>
      {conversations.data.map(conversation => <Card key={conversation.id}
        onPress={() => open({ name: 'CustomerConversation', id: conversation.id })}>
        <Paragraph type="heading">{conversation.business_name}</Paragraph>
        <Paragraph type="small">{label(conversation.outcome)}</Paragraph>
      </Card>)}
      {calls.data.map(call => <Card key={call.id} onPress={() => open({ name: 'CustomerCalls' })}>
        <Paragraph type="heading">{call.topic}</Paragraph>
        <Paragraph type="small">{call.business_name} · {label(call.status)}</Paragraph>
      </Card>)}
      {!conversations.data.length && !calls.data.length && <Card><Paragraph>No conversations or calls yet.</Paragraph></Card>}
    </> : <Pending error={error} retry={refresh}/>}
  </Page>
}

const contactMethods = ['chat', 'ticket', 'call', 'email'] as const

export function CustomerProfileTab({ saveDevice }: { saveDevice: (token: string) => Promise<void> }) {
  const { api, session, logout, setMode, theme, setTheme } = useApp()
  const prefs = useCustomerScoped<CustomerPreferences>('/preferences', { live: false })
  const { go, busy } = useCustomerActions()
  const [name, setName] = useState(session!.user.name)
  const [phone, setPhone] = useState(session!.user.phone || '')
  const [avatar, setAvatar] = useState(session!.user.avatar_url || '')
  const [bio, setBio] = useState(session!.user.bio || '')
  const [savingProfile, setSavingProfile] = useState(false)
  const [enablingPush, setEnablingPush] = useState(false)

  async function enablePush(preferences: CustomerPreferences) {
    setEnablingPush(true)
    try {
      const token = await getSupportPushToken()
      await saveDevice(token)
      await api.json('/customer/devices', { method: 'POST', body: { token } })
      if (!preferences.push_notifications && !await go('/preferences', 'PUT', { ...preferences, push_notifications: true })) return
      Alert.alert('Push notifications enabled on this device')
    } catch (error) { Alert.alert('Push is unavailable', err(error)) }
    finally { setEnablingPush(false) }
  }

  return (
    <Page>
      <Title>My profile</Title>
      <Card>
        <Field label="Name" value={name} onChangeText={setName} maxLength={120}/>
        <Field label="Phone" value={phone} onChangeText={setPhone} maxLength={40}/>
        <Field label="Avatar URL" value={avatar} onChangeText={setAvatar} autoCapitalize="none" keyboardType="url"/>
        <Field label="Bio / Support context" value={bio} onChangeText={setBio} maxLength={500} multiline/>
        <Paragraph type="small">{session!.user.email}</Paragraph>
        <Button title="Save profile" secondary disabled={savingProfile || !name.trim()} onPress={async () => {
          setSavingProfile(true)
          try {
            const updated = await api.json<User>('/customer/profile', { method: 'PATCH', body: { name, phone, avatar_url: avatar.trim(), bio } })
            api.updateUser(updated); Alert.alert('Profile updated')
          } catch (e) { Alert.alert('Failed', err(e)) }
          finally { setSavingProfile(false) }
        }}/>
      </Card>
      <Card>
        <Paragraph type="heading">Account settings</Paragraph>
        {prefs.data ? <>
          <Paragraph type="small">{prefs.data.push_notifications ? 'Account push allowed' : 'Account push paused'}</Paragraph>
          <Button title="Enable push on this device" secondary disabled={busy || enablingPush} onPress={() => void enablePush(prefs.data!)}/>
          <Button title={prefs.data.push_notifications ? 'Pause account push' : 'Resume account push'} secondary
            disabled={busy || enablingPush} onPress={() => void go('/preferences', 'PUT', { ...prefs.data, push_notifications: !prefs.data!.push_notifications })}/>
          <Button title={prefs.data.email_notifications ? 'Turn off email preference' : 'Turn on email preference'} secondary
            disabled={busy || enablingPush} onPress={() => void go('/preferences', 'PUT', { ...prefs.data, email_notifications: !prefs.data!.email_notifications })}/>
          <Paragraph type="small">Preferred contact channel</Paragraph>
          <View style={styles.row}>{contactMethods.map(method => <Button key={method} title={label(method)} secondary
            selected={prefs.data!.preferred_contact_method === method} disabled={busy || enablingPush}
            onPress={() => void go('/preferences', 'PUT', { ...prefs.data, preferred_contact_method: method })}/>)}</View>
        </> : <Pending error={prefs.error} retry={() => void prefs.refetch()}/>}
      </Card>
      <Card><Paragraph type="heading">Theme</Paragraph><Chips options={['system', 'light', 'dark']} value={theme} onChange={setTheme}/></Card>
      <Button title="Switch to Business Workspaces" secondary onPress={() => setMode('business')}/>
      <Button title="Sign out" secondary disabled={enablingPush || savingProfile || busy} onPress={() => void logout()}/>
    </Page>
  )
}

export function Customer() {
  const { space } = useApp()
  const link = Linking.useURL()
  const [input, setInput] = useState('')
  const [code, setCode] = useState(space?.code ?? '')
  useEffect(() => {
    if (link) {
      const parsed = extractCode(link)
      if (parsed) setCode(parsed)
    }
  }, [link])
  if (code) return <Chat key={code} code={code} choose={() => setCode('')}/>
  const parsed = extractCode(input)
  return (
    <Page>
      <Title>Guest support chat</Title>
      <Paragraph>Enter a business code or paste its public support link.</Paragraph>
      <Field label="Business code or support link" value={input} onChangeText={setInput} autoCapitalize="none" autoCorrect={false}/>
      <Button title="Find support" onPress={() => setCode(parsed)} disabled={!/^[a-z0-9][a-z0-9-]{2,49}$/.test(parsed)}/>
    </Page>
  )
}

function Chat({ code, choose }: { code: string; choose: () => void }) {
  const { api } = useApp()
  const root = `/public/${code}`
  const [token, setToken] = useState<string | null>()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const company = useQuery({ queryKey: ['public', code], queryFn: () => api.json<PublicBusiness>(root, { token: null }) })
  const history = useQuery({
    queryKey: ['guest', code, token],
    enabled: !!token,
    refetchInterval: 3500,
    queryFn: () => api.json<GuestHistory>(`${root}/conversation`, { token }),
  })
  const client = useQueryClient()
  useEffect(() => {
    if (token && API_URL) {
      return subscribe(API_URL, `${root}/live`, token, () => {
        void client.invalidateQueries({ queryKey: ['guest', code, token] })
      })
    }
  }, [client, code, root, token])
  useEffect(() => {
    let active = true
    void SecureStore.getItemAsync(`guest.${code}`).then(value => { if (active) setToken(value) })
      .catch(() => { if (active) setToken(null) })
    return () => { active = false }
  }, [code])
  async function act(work: () => Promise<unknown>) {
    setFailure(''); setBusy(true)
    try { await work() } catch (error) { setFailure(err(error)) } finally { setBusy(false) }
  }
  const send = (action: Action, ticket_id?: string, body = draft) => {
    if (!body.trim() || busy) return
    const work = () => void act(async () => {
      await api.json(`${root}/conversation/messages`, { method: 'POST', token, body: { body, action, ticket_id } })
      setDraft(''); await history.refetch()
    })
    if (action === 'message') work()
    else confirm('Confirm support request', action === 'request_human' ? 'Share this conversation with the support team?'
      : action === 'create_ticket' ? 'Open a ticket with these details?' : 'Add these details to the ticket?', work)
  }
  return (
    <Page refresh={() => { if (token) void history.refetch(); else void company.refetch() }} refreshing={history.isRefetching}>
      <Button title="Change business" secondary onPress={choose}/>
      {company.data ? (
        <>
          <Title>{company.data.name} support</Title>
          <Paragraph>{company.data.welcome}</Paragraph>
          {token === undefined ? <Pending/> : token ? history.data ? (
            <>
              <Paragraph type="small">{history.data.mode === 'human' ? 'Human support' : company.data.assistant}</Paragraph>
              {!history.data.messages.length && company.data.suggestions.map(text => (
                <Button key={text} title={text} secondary disabled={busy} onPress={() => send('message', undefined, text)}/>
              ))}
              <Messages items={history.data.messages} open={item => void openAttachment(api, `${root}/conversation/attachments/${item.id}`, item.attachment_name!, token)}/>
              <Field label="Message" value={draft} onChangeText={setDraft} multiline maxLength={4000}/>
              <View style={styles.row}>
                <Button title="Send" disabled={busy || !draft.trim()} onPress={() => send('message')}/>
                <Button title="Open ticket" secondary disabled={busy || !draft.trim()} onPress={() => send('create_ticket')}/>
                {history.data.mode === 'ai' && (
                  <Button title="Request human" secondary disabled={busy} onPress={() =>
                    send('request_human', undefined, draft || 'Please connect me with a support representative.')}/>
                )}
                <Button title="Attach file" secondary disabled={busy} onPress={() => void act(async () => {
                  const body = await pickFile(true)
                  if (body) { await api.json(`${root}/conversation/attachments`, { method: 'POST', body, token }); await history.refetch() }
                })}/>
              </View>
              {history.data.mode === 'ai' && history.data.messages.at(-1)?.sources.length ? (
                <Button title="This solved my issue" secondary disabled={busy} onPress={() => void act(async () => {
                  await api.json(`${root}/conversation/outcome`, { method: 'POST', token }); Alert.alert('Thanks for confirming')
                })}/>
              ) : null}
              {!!history.data.tickets.length && <Paragraph type="heading">Your tickets</Paragraph>}
              {history.data.tickets.map(ticket => (
                <Card key={ticket.id}>
                  <Paragraph>{ticket.title}</Paragraph>
                  <Paragraph type="small">{label(ticket.status)} · {ticketRef(ticket)}</Paragraph>
                  <Button title="Add drafted details" secondary disabled={busy || !draft.trim()} onPress={() => send('update_ticket', ticket.id)}/>
                </Card>
              ))}
            </>
          ) : (
            <>
              <Pending error={history.error} retry={() => void history.refetch()}/>
              {history.error && (
                <Button title="Start new conversation" secondary onPress={() => confirm('New conversation', 'Start a fresh customer conversation on this device?', () => void act(async () => {
                  await SecureStore.deleteItemAsync(`guest.${code}`); setToken(null)
                }))}/>
              )}
            </>
          ) : (
            <Card>
              <Field label="Name (optional)" value={name} onChangeText={setName} maxLength={120}/>
              <Field label="Email (optional)" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address"/>
              <Button title="Start chat" disabled={busy} onPress={() => void act(async () => {
                const guest = await api.json<GuestSession>(`${root}/conversations`, { method: 'POST', token: null, body: { name: name.trim() || 'Guest', email: email.trim() || null } })
                await SecureStore.setItemAsync(`guest.${code}`, guest.token); setToken(guest.token)
              })}/>
            </Card>
          )}
        </>
      ) : <Pending error={company.error} retry={() => void company.refetch()}/>}
      {busy && <Paragraph type="small">Working…</Paragraph>}
      {failure && <Pending error={failure}/>}
    </Page>
  )
}
