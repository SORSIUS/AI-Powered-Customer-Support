import { useEffect, useState } from 'react'
import { Alert, View } from 'react-native'
import * as SecureStore from 'expo-secure-store'
import * as Linking from 'expo-linking'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { subscribe } from '@relaydesk/api'
import { label, type Action, type GuestHistory, type GuestSession, type PublicBusiness } from '@relaydesk/types'
import { API_URL, Button, Card, confirm, err, Field, Messages, openAttachment, Page, Paragraph, Pending, pickFile, styles, Title, useApp } from './core'

function extractCode(text: string) {
  const raw = text.trim()
  const value = raw.includes('/') ? raw.match(/\/chat\/([a-z0-9-]+)(?:[/?#]|$)/i)?.[1] : raw
  return (value || '').toLowerCase()
}

export function Customer() {
  const link = Linking.useURL()
  const [input, setInput] = useState('')
  const [code, setCode] = useState('')
  useEffect(() => {
    if (link) {
      const parsed = extractCode(link)
      if (parsed) setCode(parsed)
    }
  }, [link])
  if (code) return <Chat key={code} code={code} choose={() => setCode('')}/>
  const parsed = extractCode(input)
  return <Page><Title>Customer support</Title><Paragraph>Enter a business code or paste its public support link.</Paragraph>
    <Field label="Business code or support link" value={input} onChangeText={setInput} autoCapitalize="none" autoCorrect={false}/>
    <Button title="Find support" onPress={() => setCode(parsed)} disabled={!/^[a-z0-9][a-z0-9-]{2,49}$/.test(parsed)}/>
  </Page>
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
  const history = useQuery({ queryKey: ['guest', code, token], enabled: !!token, refetchInterval: 3500,
    queryFn: () => api.json<GuestHistory>(`${root}/conversation`, { token }) })
  const client = useQueryClient()
  useEffect(() => {
    if (token && API_URL) return subscribe(API_URL, `${root}/live`, token,
      () => { void client.invalidateQueries({ queryKey: ['guest', code, token] }) })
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
    else confirm('Confirm support request', action === 'request_human' ? 'Share this conversation with the support team?' :
      action === 'create_ticket' ? 'Open a ticket with these details?' : 'Add these details to the ticket?', work)
  }
  return <Page refresh={() => { if (token) void history.refetch(); else void company.refetch() }} refreshing={history.isRefetching}>
    <Button title="Change business" secondary onPress={choose}/>
    {company.data ? <><Title>{company.data.name} support</Title>
      <Paragraph>{company.data.welcome}</Paragraph>
      {token === undefined ? <Pending/> : token ? history.data ? <>
        <Paragraph type="small">{history.data.mode === 'human' ? 'Human support' : company.data.assistant}</Paragraph>
        {!history.data.messages.length && company.data.suggestions.map(text => <Button key={text} title={text} secondary disabled={busy} onPress={() => send('message', undefined, text)}/>)}
        <Messages items={history.data.messages} open={item => void openAttachment(api, `${root}/conversation/attachments/${item.id}`, item.attachment_name!, token)}/>
        <Field label="Message" value={draft} onChangeText={setDraft} multiline maxLength={4000}/>
        <View style={styles.row}><Button title="Send" disabled={busy || !draft.trim()} onPress={() => send('message')}/>
          <Button title="Open ticket" secondary disabled={busy || !draft.trim()} onPress={() => send('create_ticket')}/>
          {history.data.mode === 'ai' && <Button title="Request human" secondary disabled={busy} onPress={() =>
            send('request_human', undefined, draft || 'Please connect me with a support representative.')}/>}
          <Button title="Attach file" secondary disabled={busy} onPress={() => void act(async () => {
            const body = await pickFile(true)
            if (body) {
              await api.json(`${root}/conversation/attachments`, { method: 'POST', body, token })
              await history.refetch()
            }
          })}/></View>
        {history.data.mode === 'ai' && history.data.messages.at(-1)?.sources.length ? <Button title="This solved my issue" secondary disabled={busy} onPress={() => void act(async () => {
          await api.json(`${root}/conversation/outcome`, { method: 'POST', token }); Alert.alert('Thanks for confirming')
        })}/> : null}
        {!!history.data.tickets.length && <Paragraph type="heading">Your tickets</Paragraph>}
        {history.data.tickets.map(ticket => <Card key={ticket.id}><Paragraph>{ticket.title}</Paragraph>
          <Paragraph type="small">{label(ticket.status)} · {ticket.id}</Paragraph>
          <Button title="Add drafted details" secondary disabled={busy || !draft.trim()} onPress={() => send('update_ticket', ticket.id)}/></Card>)}
      </> : <><Pending error={history.error} retry={() => void history.refetch()}/>
        {history.error && <Button title="Start new conversation" secondary onPress={() => confirm('New conversation', 'Start a fresh customer conversation on this device?', () => void act(async () => {
          await SecureStore.deleteItemAsync(`guest.${code}`); setToken(null)
        }))}/>}</> : <Card>
        <Field label="Name (optional)" value={name} onChangeText={setName} maxLength={120}/>
        <Field label="Email (optional)" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address"/>
        <Button title="Start chat" disabled={busy} onPress={() => void act(async () => {
          const guest = await api.json<GuestSession>(`${root}/conversations`, { method: 'POST', token: null, body: { name: name.trim() || 'Guest', email: email.trim() || null } })
          await SecureStore.setItemAsync(`guest.${code}`, guest.token); setToken(guest.token)
        })}/></Card>}
    </> : <Pending error={company.error} retry={() => void company.refetch()}/>}
    {busy && <Paragraph type="small">Working…</Paragraph>}{failure && <Pending error={failure}/>}
  </Page>
}
