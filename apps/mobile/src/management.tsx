import { useState } from 'react'
import { Alert, Share, View } from 'react-native'
import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'
import { label, type Alert as AlertRow, type Answer, type Article, type Assistant, type Execution, type KnowledgeDocument, type User, type Workspace } from '@relaydesk/types'
import { Button, Card, Chips, confirm, err, Field, Page, Paragraph, Pending, pickFile, Sources, styles, Title, useActions, useApp, useScoped } from './core'
import { notificationDestination, type Detail } from './queue'

type Open = (detail: Detail) => void
const canEdit = (space: Workspace) => space.role === 'owner' || space.role === 'admin'

export function Knowledge({ open }: { open: Open }) {
  const { space } = useApp()
  const rows = useScoped<KnowledgeDocument[]>('/documents')
  const { go, busy } = useActions()
  async function upload(id?: string) {
    try {
      const form = await pickFile()
      if (form) await go(id ? `/documents/${id}` : '/documents', id ? 'PUT' : 'POST', form)
    } catch (error) { Alert.alert('Upload failed', err(error)) }
  }
  return <Page refresh={() => void rows.refetch()} refreshing={rows.isRefetching}><Title>Knowledge base</Title>
    {canEdit(space!) && <View style={styles.row}><Button title="Upload document" disabled={busy} onPress={() => void upload()}/>
      <Button title="Add FAQ or article" secondary onPress={() => open({ name: 'Article', id: 'new' })}/></View>}
    {rows.data ? rows.data.length ? rows.data.map(item => <Card key={item.id}>
      <Paragraph type="heading">{item.name}</Paragraph><Paragraph type="small">{label(item.kind)} · {label(item.status)}</Paragraph>
      {!!item.error && <Paragraph type="small">{item.error}</Paragraph>}
      {canEdit(space!) && <View style={styles.row}>
        {item.kind === 'faq' || item.kind === 'article' ?
          <Button title="Edit" secondary onPress={() => open({ name: 'Article', id: item.id })}/> :
          <Button title="Replace" secondary disabled={busy} onPress={() => void upload(item.id)}/>}
        {['completed', 'failed'].includes(item.status) && <Button title={item.status === 'failed' ? 'Retry' : 'Reprocess'} secondary disabled={busy}
          onPress={() => void go(`/documents/${item.id}/retry`, 'POST')}/>}
        <Button title="Delete" secondary disabled={busy} onPress={() => confirm('Delete document', `Delete ${item.name}?`, () => {
          void go(`/documents/${item.id}`, 'DELETE')
        })}/></View>}
    </Card>) : <Card><Paragraph>No documents or FAQs yet.</Paragraph></Card> : <Pending error={rows.error} retry={() => void rows.refetch()}/>}
  </Page>
}

export function ArticleScreen({ id, close }: { id: string; close: () => void }) {
  const isNew = id === 'new'
  const current = useScoped<Article>(`/articles/${id}`, { enabled: !isNew, live: false })
  const { go, busy } = useActions()
  return <Page><Title>{isNew ? 'Add knowledge' : 'Edit knowledge'}</Title>
    {isNew || current.data ? <ArticleForm initial={current.data || { title: '', content: '', kind: 'faq' }} save={async body => {
      if (await go(isNew ? '/articles' : `/articles/${id}`, isNew ? 'POST' : 'PUT', body)) close()
    }} busy={busy}/> : <Pending error={current.error} retry={() => void current.refetch()}/>}</Page>
}

function ArticleForm({ initial, save, busy }: { initial: Article; save: (data: Article) => void; busy: boolean }) {
  const [data, setData] = useState(initial)
  return <Card><Chips options={['faq', 'article']} value={data.kind} onChange={kind => setData({ ...data, kind: kind as Article['kind'] })}/>
    <Field label="Title" value={data.title} onChangeText={title => setData({ ...data, title })} maxLength={120}/>
    <Field label="Content" value={data.content} onChangeText={content => setData({ ...data, content })} multiline maxLength={80000}/>
    <Button title="Save" disabled={busy || !data.title.trim() || !data.content.trim()} onPress={() => save(data)}/></Card>
}

export function AssistantScreen() {
  const { space } = useApp()
  const settings = useScoped<Assistant>('/assistant', { live: false })
  const executions = useScoped<Execution[]>('/executions')
  const { go, busy } = useActions()
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<Answer>()
  return <Page refresh={() => { void settings.refetch(); void executions.refetch() }} refreshing={settings.isRefetching}><Title>AI assistant</Title>
    <Card><Paragraph type="heading">Test a question</Paragraph><Field label="Question" value={question} onChangeText={setQuestion} multiline maxLength={4000}/>
      <Button title="Run test" disabled={busy || !question.trim()} onPress={async () => {
        const result = await go<Answer>('/assistant/test', 'POST', { body: question })
        if (result) setAnswer(result.result)
      }}/>{answer && <><Paragraph>{answer.body}</Paragraph><Sources sources={answer.sources || []}/></>}
    </Card>
    {settings.data ? <AssistantForm initial={settings.data} locked={!canEdit(space!)} busy={busy} save={async data => {
      if (await go('/assistant', 'PUT', data)) Alert.alert('Assistant settings saved')
    }}/> : <Pending error={settings.error}/>}
    <Paragraph type="heading">Recent execution history</Paragraph>
    {executions.data ? executions.data.length ? executions.data.slice(0, 15).map(run => <Card key={run.id}>
      <Paragraph type="heading">{label(run.route)} · {label(run.status)}</Paragraph>
      {run.tools.map(tool => <Paragraph type="small" key={tool.id}>{tool.name} · {tool.outcome}</Paragraph>)}
    </Card>) : <Paragraph>No tool activity yet.</Paragraph> : <Pending error={executions.error}/>}
  </Page>
}

function AssistantForm({ initial, locked, busy, save }: { initial: Assistant; locked: boolean; busy: boolean; save: (data: Assistant) => void }) {
  const [data, setData] = useState(initial)
  const [suggestions, setSuggestions] = useState(initial.suggestions.join('\n'))
  return <Card><Paragraph type="heading">Configuration</Paragraph>
    <Field label="Assistant name" editable={!locked} value={data.name} onChangeText={name => setData({ ...data, name })} maxLength={120}/>
    <Field label="Welcome message" editable={!locked} value={data.welcome} onChangeText={welcome => setData({ ...data, welcome })} multiline maxLength={4000}/>
    <Field label="Behavior preferences" editable={!locked} value={data.behavior} onChangeText={behavior => setData({ ...data, behavior })} multiline maxLength={1400}/>
    <Field label="Fallback response" editable={!locked} value={data.fallback} onChangeText={fallback => setData({ ...data, fallback })} multiline maxLength={4000}/>
    <Field label="Suggested questions, one per line (up to four)" editable={!locked} value={suggestions} onChangeText={setSuggestions} multiline/>
    {!locked && <Button title="Save assistant" disabled={busy} onPress={() => save({ ...data, suggestions: suggestions.split('\n').map(item => item.trim()).filter(Boolean) })}/>}
  </Card>
}

export function Alerts({ open }: { open: Open }) {
  const state = useScoped<AlertRow[]>('/notifications')
  const { go, busy } = useActions()
  return <Page refresh={() => void state.refetch()} refreshing={state.isRefetching}><Title>Notifications</Title>
    {state.data ? state.data.length ? state.data.map(item => <Card key={item.id} accent={!item.read}>
      <Paragraph type="heading">{item.title}</Paragraph><Paragraph type="small">{new Date(item.created_at).toLocaleString()}</Paragraph>
      <View style={styles.row}><Button title="Open" secondary onPress={() => {
        const destination = notificationDestination(item.kind, item.resource_id)
        if (destination) open(destination)
        if (!item.read) void go(`/notifications/${item.id}/read`, 'POST')
      }}/>{!item.read && <Button title="Mark read" secondary disabled={busy} onPress={() => void go(`/notifications/${item.id}/read`, 'POST')}/>}</View>
    </Card>) : <Card><Paragraph>No notifications yet.</Paragraph></Card> : <Pending error={state.error}/>}
  </Page>
}

export function Profile({ open, updateUser, saveDevice }: { open: Open; updateUser: (user: User) => void; saveDevice: (workspace: string, token: string) => Promise<void> }) {
  const { api, session, logout, space, setSpace, setMode, theme, setTheme } = useApp()
  const prefs = useScoped<{ push: boolean }>('/preferences')
  const business = useScoped<Workspace>('/business')
  const { go, busy } = useActions()
  const [name, setName] = useState(session!.user.name)
  async function enablePush() {
    try {
      await Notifications.setNotificationChannelAsync('default', { name: 'Support alerts', importance: Notifications.AndroidImportance.DEFAULT })
      const permission = await Notifications.requestPermissionsAsync()
      const projectId = Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId
      if (permission.status !== 'granted' || !projectId) {
        Alert.alert('Push setup required', 'Allow notifications on the device and use an EAS build with an Expo project ID.')
        return
      }
      const result = await Notifications.getExpoPushTokenAsync({ projectId })
      await api.json(`/w/${space!.id}/devices`, { method: 'POST', body: { token: result.data } })
      await saveDevice(space!.id, result.data)
      await go('/preferences', 'PUT', { push: true })
      Alert.alert('Push notifications enabled')
    } catch (error) { Alert.alert('Push is unavailable', err(error)) }
  }
  return <Page refresh={() => { void business.refetch(); void prefs.refetch() }} refreshing={business.isRefetching}><Title>Profile</Title>
    <Card><Paragraph type="heading">Account</Paragraph><Field label="Name" value={name} onChangeText={setName} maxLength={120}/>
      <Paragraph type="small">{session!.user.email}</Paragraph><Button title="Save name" secondary disabled={!name.trim()} onPress={async () => {
        try { updateUser(await api.json<User>('/auth/me', { method: 'PATCH', body: { name } })); Alert.alert('Account updated') }
        catch (error) { Alert.alert('Could not save account', err(error)) }
      }}/></Card>
    <Card><Paragraph type="heading">{business.data?.name ?? space!.name}</Paragraph>
      {!!business.data?.description && <Paragraph>{business.data.description}</Paragraph>}
      <Paragraph type="small">Support code: {space!.code}</Paragraph>
      <View style={styles.row}><Button title="Share code" secondary onPress={() => void Share.share({ message: `Relaydesk support code: ${space!.code}` })}/>
        <Button title="Switch workspace" secondary onPress={() => setSpace(null)}/></View></Card>
    <Card><Paragraph type="heading">Theme</Paragraph><Chips options={['system', 'light', 'dark']} value={theme} onChange={setTheme}/></Card>
    <Card><Paragraph type="heading">Notifications</Paragraph>
      {prefs.data && <Paragraph type="small">{prefs.data.push ? 'Push allowed in workspace' : 'Push paused in workspace'}</Paragraph>}
      <View style={styles.row}><Button title="Register device for push" secondary onPress={() => void enablePush()}/>
        {prefs.data?.push && <Button title="Pause push" secondary disabled={busy} onPress={() => void go('/preferences', 'PUT', { push: false })}/>}</View></Card>
    <Button title="AI assistant" secondary onPress={() => open({ name: 'Assistant' })}/>
    <Button title="Switch to Customer Portal" secondary onPress={() => setMode('customer')}/>
    <Button title="Guest support chat" secondary onPress={() => open({ name: 'Customer' })}/>
    <Button title="Sign out" secondary onPress={() => void logout()}/>
  </Page>
}
