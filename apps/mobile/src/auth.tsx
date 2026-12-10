import { useState } from 'react'
import * as Linking from 'expo-linking'
import * as Crypto from 'expo-crypto'
import * as WebBrowser from 'expo-web-browser'
import { useQuery } from '@tanstack/react-query'
import type { Session, Workspace } from '@relaydesk/types'
import { API_URL, Button, Card, err, Field, Page, Paragraph, Pending, Title, useApp } from './core'

const googleRedirect = 'relaydesk://oauth/google'

export function Authenticate({ setSession }: { setSession: (session: Session) => void }) {
  const { api } = useApp()
  const link = Linking.useURL()
  const [screen, setScreen] = useState('welcome')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const google = useQuery({ queryKey: ['google-enabled'], enabled: !!API_URL,
    queryFn: () => api.json<{ enabled: boolean }>('/auth/google', { token: null }) })
  const linkToken = link ? Linking.parse(link).queryParams?.token : undefined
  const form = screen !== 'welcome'
  const recovery = screen === 'recover'
  const reset = screen === 'reset'
  const registration = screen === 'register'
  const switchTo = (next: string) => { setScreen(next); setNotice(''); setFailure('') }
  const signInWithGoogle = async () => {
    setBusy(true); setFailure('')
    try {
      const verifier = Array.from(await Crypto.getRandomBytesAsync(32),
        value => value.toString(16).padStart(2, '0')).join('')
      const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier,
        { encoding: Crypto.CryptoEncoding.BASE64 })
      const challenge = digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      const flow = await api.json<{ url: string }>('/auth/google/start',
        { method: 'POST', token: null, body: { platform: 'mobile', challenge } })
      const result = await WebBrowser.openAuthSessionAsync(flow.url, googleRedirect)
      if (result.type !== 'success') return
      if (!result.url.startsWith(googleRedirect + '?')) throw new Error('Invalid Google sign-in return URL.')
      const reply = Linking.parse(result.url).queryParams
      if (reply?.error === 'cancelled') return
      if (typeof reply?.code !== 'string') throw new Error('Google sign-in could not be verified. Start again.')
      const session = await api.json<Session>('/auth/google/exchange',
        { method: 'POST', token: null, body: { code: reply.code, verifier } })
      setSession(session)
    } catch (error) { setFailure(err(error)) } finally { setBusy(false) }
  }
  const submit = async () => {
    setBusy(true); setNotice(''); setFailure('')
    try {
      if (recovery) {
        const result = await api.json<{ message: string }>('/auth/recover', { body: { email }, method: 'POST', token: null })
        setNotice(result.message)
      } else if (reset) {
        await api.json('/auth/reset', { method: 'POST', token: null, body: { token: token || linkToken, password } })
        switchTo('login'); setNotice('Your password was updated.')
      } else {
        const invitation = token.trim() || (typeof linkToken === 'string' ? linkToken : '')
        const body = { email, password, ...(registration ? { name, ...(invitation ? { invitation } : {}) } : {}) }
        const next = await api.json<Session>(registration ? '/auth/register' : '/auth/login', { method: 'POST', body, token: null })
        setSession(next)
      }
    } catch (error) { setFailure(err(error)) } finally { setBusy(false) }
  }
  return <Page><Title>{form ? (registration ? 'Create an account' : recovery ? 'Recover your account' : reset ? 'Reset password' : 'Sign in') : 'Relaydesk'}</Title>
    {!API_URL && <Pending error="EXPO_PUBLIC_API_URL is missing from this build."/>}
    {form ? <Card>
      {registration && <Field label="Name" value={name} onChangeText={setName} autoComplete="name"/>}
      {!reset && <Field label="Email" value={email} onChangeText={setEmail} autoComplete="email" keyboardType="email-address" autoCapitalize="none"/>}
      {!recovery && <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete={registration || reset ? 'new-password' : 'current-password'}/>}
      {(reset || registration) && <Field label={registration ? 'Invite token (optional)' : 'Reset token'} value={token} onChangeText={setToken} autoCapitalize="none"/>}
      {failure && <Pending error={failure}/>}
      {!!notice && <Paragraph>{notice}</Paragraph>}
      <Button title={busy ? 'Working…' : recovery ? 'Send reset link' : reset ? 'Save password' : registration ? 'Register' : 'Sign in'}
        onPress={() => void submit()} disabled={busy || !API_URL || (!reset && !email.trim()) || (!recovery && !password)}/>
      {google.data?.enabled && (screen === 'login' || registration) &&
        <Button title="Continue with Google" secondary onPress={() => void signInWithGoogle()} disabled={busy}/>}
      {screen === 'login' && <Button title="Forgot password?" secondary onPress={() => switchTo('recover')}/>}
      {recovery && <Button title="Enter reset token" secondary onPress={() => switchTo('reset')}/>}
      <Button title="Back" secondary onPress={() => switchTo('welcome')}/>
    </Card> : <><Paragraph>Manage customer conversations, tickets and knowledge from your phone.</Paragraph>
      <Button title="Sign in" onPress={() => switchTo('login')}/><Button title="Create account" secondary onPress={() => switchTo('register')}/></>}
  </Page>
}

export function Workspaces() {
  const { api, session, setSpace, logout } = useApp()
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [adding, setAdding] = useState(false)
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const spaces = useQuery({ queryKey: ['workspaces', session?.user.id], queryFn: () => api.json<Workspace[]>('/workspaces') })
  async function run(mode: 'create' | 'join') {
    setBusy(true); setFailure('')
    try {
      if (mode === 'create') setSpace(await api.json<Workspace>('/workspaces', { method: 'POST', body: { name, code } }))
      else { await api.json('/workspaces/join', { method: 'POST', body: { token: invite } }); setInvite(''); await spaces.refetch() }
    } catch (error) { setFailure(err(error)) } finally { setBusy(false) }
  }
  return <Page refresh={() => void spaces.refetch()} refreshing={spaces.isRefetching}><Title>Choose a workspace</Title>
    {!spaces.data ? <Pending error={spaces.error} retry={() => void spaces.refetch()}/> : spaces.data.map(space =>
      <Card key={space.id} onPress={() => setSpace(space)}><Paragraph type="heading">{space.name}</Paragraph><Paragraph type="small">{space.role}</Paragraph></Card>)}
    {(adding || spaces.data?.length === 0) ? <Card><Paragraph type="heading">Create a workspace</Paragraph>
      <Field label="Business name" value={name} onChangeText={setName} maxLength={120}/>
      <Field label="Public business code" value={code} onChangeText={setCode} maxLength={50} autoCapitalize="none"/>
      <Button title="Create" onPress={() => void run('create')} disabled={busy || !name.trim() || !/^[a-z0-9][a-z0-9-]{2,49}$/.test(code)}/>
    </Card> : <Button title="Create a workspace" secondary onPress={() => setAdding(true)}/>}
    <Card><Field label="Invitation token" value={invite} onChangeText={setInvite} autoCapitalize="none"/>
      <Button title="Accept invitation" secondary onPress={() => void run('join')} disabled={busy || !invite.trim()}/></Card>
    {failure && <Pending error={failure}/>}
    <Button title="Sign out" secondary onPress={() => void logout()}/>
  </Page>
}
