import { useState } from 'react'
import { Image, View } from 'react-native'
import * as Linking from 'expo-linking'
import * as Crypto from 'expo-crypto'
import * as WebBrowser from 'expo-web-browser'
import { useQuery } from '@tanstack/react-query'
import { businessCategories, type Session, type Workspace } from '@relaydesk/types'
import { API_URL, Button, Card, Chips, err, Field, Page, Paragraph, Pending, styles, Title, useApp } from './core'

const googleRedirect = 'relaydesk://oauth/google'
type Intent = 'customer' | 'create_business' | 'join_business'

export function Authenticate({ setSession }: { setSession: (session: Session, intent?: Intent) => void }) {
  const { api } = useApp()
  const link = Linking.useURL()
  const [screen, setScreen] = useState('welcome')
  const [intent, setIntent] = useState<Intent>('customer')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const google = useQuery({
    queryKey: ['google-enabled'],
    enabled: !!API_URL,
    queryFn: () => api.json<{ enabled: boolean }>('/auth/google', { token: null }),
  })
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
      const flow = await api.json<{ url: string }>('/auth/google/start', {
        method: 'POST', token: null, body: { platform: 'mobile', challenge, intent },
      })
      const result = await WebBrowser.openAuthSessionAsync(flow.url, googleRedirect)
      if (result.type !== 'success') return
      if (!result.url.startsWith(googleRedirect + '?')) throw new Error('Invalid Google sign-in return URL.')
      const reply = Linking.parse(result.url).queryParams
      if (reply?.error === 'cancelled') return
      if (typeof reply?.code !== 'string') throw new Error('Google sign-in could not be verified. Start again.')
      const session = await api.json<Session & { intent?: Intent }>('/auth/google/exchange', {
        method: 'POST', token: null, body: { code: reply.code, verifier },
      })
      setSession(session, session.intent || intent)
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
        const default_mode = intent === 'customer' ? 'customer' : 'business'
        const body = {
          email,
          password,
          ...(registration ? { name, default_mode, ...(invitation ? { invitation } : {}) } : {}),
        }
        const next = await api.json<Session>(registration ? '/auth/register' : '/auth/login', { method: 'POST', body, token: null })
        if (!registration && intent === 'join_business' && invitation) {
          await api.json('/workspaces/join', { method: 'POST', body: { token: invitation }, token: next.access_token })
        }
        setSession(next, intent)
      }
    } catch (error) { setFailure(err(error)) } finally { setBusy(false) }
  }

  return (
    <Page>
      <View style={styles.row}>
        <Image source={require('../assets/icon.png')} accessible={false} style={{ width: 38, height: 38, borderRadius: 11 }}/>
        <Title>{form ? (registration ? 'Create an account' : recovery ? 'Recover your account' : reset ? 'Reset password' : 'Sign in') : 'Relaydesk'}</Title>
      </View>
      {!API_URL && <Pending error="EXPO_PUBLIC_API_URL is missing from this build."/>}
      {form ? (
        <Card>
          {(screen === 'login' || registration) && (
            <>
              <Paragraph type="small">Continue as:</Paragraph>
              <Chips options={['customer', 'create_business', 'join_business']} value={intent} onChange={v => setIntent(v as Intent)}/>
            </>
          )}
          {registration && <Field label="Name" value={name} onChangeText={setName} autoComplete="name"/>}
          {!reset && <Field label="Email" value={email} onChangeText={setEmail} autoComplete="email" keyboardType="email-address" autoCapitalize="none"/>}
          {!recovery && <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete={registration || reset ? 'new-password' : 'current-password'}/>}
          {(reset || (intent === 'join_business' && (registration || screen === 'login'))) && (
            <Field label={reset ? 'Reset token' : 'Invitation token or code'} value={token} onChangeText={setToken} autoCapitalize="none"/>
          )}
          {failure && <Pending error={failure}/>}
          {!!notice && <Paragraph>{notice}</Paragraph>}
          <Button
            title={busy ? 'Working…' : recovery ? 'Send reset link' : reset ? 'Save password' : registration ? 'Create account' : 'Sign in'}
            onPress={() => void submit()}
            disabled={busy || !API_URL || (!reset && !email.trim()) || (!recovery && !password)}
          />
          {google.data?.enabled && (screen === 'login' || registration) && (
            <Button title="Continue with Google" secondary onPress={() => void signInWithGoogle()} disabled={busy}/>
          )}
          {screen === 'login' && <Button title="Forgot password?" secondary onPress={() => switchTo('recover')}/>}
          {recovery && <Button title="Enter reset token" secondary onPress={() => switchTo('reset')}/>}
          <Button title="Back" secondary onPress={() => switchTo('welcome')}/>
        </Card>
      ) : (
        <>
          <Paragraph>Get customer support from businesses, or manage your team workspace.</Paragraph>
          <Button title="Sign in" onPress={() => switchTo('login')}/>
          <Button title="Continue as Customer (Sign up)" secondary onPress={() => { setIntent('customer'); switchTo('register') }}/>
          <Button title="Create a Business Workspace" secondary onPress={() => { setIntent('create_business'); switchTo('register') }}/>
          <Button title="Join Existing Business" secondary onPress={() => { setIntent('join_business'); switchTo('register') }}/>
        </>
      )}
    </Page>
  )
}

export function Workspaces() {
  const { api, session, setSpace, setMode, logout } = useApp()
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [category, setCategory] = useState<string>(businessCategories[0])
  const [description, setDescription] = useState('')
  const [visibility, setVisibility] = useState('private')
  const businessCode = code.trim().toLowerCase()
  const [adding, setAdding] = useState(false)
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const spaces = useQuery({ queryKey: ['workspaces', session?.user.id], queryFn: () => api.json<Workspace[]>('/workspaces') })

  async function run(mode: 'create' | 'join') {
    setBusy(true); setFailure('')
    try {
      if (mode === 'create') {
        const created = await api.json<Workspace>('/workspaces', {
          method: 'POST',
          body: { name, code: businessCode, category, description, visibility },
        })
        setMode('business')
        setSpace(created)
      } else {
        await api.json('/workspaces/join', { method: 'POST', body: { token: invite.trim() } })
        setInvite('')
        await spaces.refetch()
      }
    } catch (error) { setFailure(err(error)) } finally { setBusy(false) }
  }

  return (
    <Page refresh={() => void spaces.refetch()} refreshing={spaces.isRefetching}>
      <Title>Business workspaces</Title>
      <Button title="Switch to Customer Portal" secondary onPress={() => setMode('customer')}/>
      {!spaces.data ? <Pending error={spaces.error} retry={() => void spaces.refetch()}/> : spaces.data.map(space => (
        <Card key={space.id} onPress={() => { setMode('business'); setSpace(space) }}>
          <Paragraph type="heading">{space.name}</Paragraph>
          <Paragraph type="small">@{space.code} · {space.role}</Paragraph>
        </Card>
      ))}
      {(adding || spaces.data?.length === 0) ? (
        <Card>
          <Paragraph type="heading">Create a workspace</Paragraph>
          <Field label="Business name" value={name} onChangeText={setName} maxLength={120}/>
          <Field label="Public business code" value={code} onChangeText={setCode} maxLength={50}
            placeholder="acme-support" autoCapitalize="none" autoCorrect={false}/>
          <Paragraph type="small">Choose a unique slug (3–50 lowercase letters, numbers, or hyphens).</Paragraph>
          <Paragraph type="small">Category</Paragraph>
          <Chips options={businessCategories} value={category} onChange={setCategory}/>
          <Paragraph type="small">Directory visibility</Paragraph>
          <Chips options={['public', 'private', 'draft']} value={visibility} onChange={setVisibility}/>
          <Field label="Description" value={description} onChangeText={setDescription} multiline maxLength={900}/>
          <Button
            title="Create workspace"
            onPress={() => void run('create')}
            disabled={busy || !name.trim() || !/^[a-z0-9][a-z0-9-]{2,49}$/.test(businessCode)}
          />
        </Card>
      ) : <Button title="Create a workspace" secondary onPress={() => setAdding(true)}/>}
      <Card>
        <Field label="Invitation token or code" value={invite} onChangeText={setInvite} autoCapitalize="none"/>
        <Button title="Accept invitation" secondary onPress={() => void run('join')} disabled={busy || !invite.trim()}/>
      </Card>
      {failure && <Pending error={failure}/>}
      <Button title="Sign out" secondary onPress={() => void logout()}/>
    </Page>
  )
}
