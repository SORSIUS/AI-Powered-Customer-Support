import { useEffect, useRef, useState } from 'react'
import { Alert, AppState, Text } from 'react-native'
import { DarkTheme, DefaultTheme, NavigationContainer, useNavigationContainerRef } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { focusManager, QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import * as SecureStore from 'expo-secure-store'
import * as SplashScreen from 'expo-splash-screen'
import * as Notifications from 'expo-notifications'
import { Api } from '@relaydesk/api'
import type { Session, Workspace } from '@relaydesk/types'
import { Authenticate, Workspaces } from './src/auth'
import { API_URL, AppContext, Button, err, useApp, usePalette, useWorkspaceLive } from './src/core'
import { Customer } from './src/customer'
import { Alerts, ArticleScreen, AssistantScreen, Knowledge, Profile } from './src/management'
import { ConversationScreen, EscalationScreen, Home, Inbox, Tickets, TicketScreen, type Detail } from './src/queue'

type Routes = {
  Welcome: undefined; Workspaces: undefined; Workspace: undefined; Customer: undefined;
  Ticket: { id: string }; Conversation: { id: string }; Article: { id: string };
  Escalations: undefined; Assistant: undefined; Alerts: undefined;
}
type Tabs = { Home: undefined; Inbox: undefined; Tickets: undefined; Knowledge: undefined; Profile: undefined }

const Stack = createNativeStackNavigator<Routes>()
const Tab = createBottomTabNavigator<Tabs>()
const client = new QueryClient({ defaultOptions: { queries: { staleTime: 1500, retry: false } } })
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const icons: Record<keyof Tabs, string> = { Home: '⌂', Inbox: '▤', Tickets: '▱', Knowledge: '▣', Profile: '○' }

void SplashScreen.preventAutoHideAsync().catch(() => {})
Notifications.setNotificationHandler({ handleNotification: async () => ({
  shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false,
}) })

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [space, setSpace] = useState<Workspace | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [theme, setTheme] = useState('system')
  const persistence = useRef(Promise.resolve())
  const identity = useRef<string | undefined>(undefined)
  const [api] = useState(() => new Api(API_URL, next => {
    if (identity.current !== next?.user.id) {
      identity.current = next?.user.id
      setSpace(null)
      client.clear()
    }
    setSession(next)
    persistence.current = persistence.current.then(() => next
      ? SecureStore.setItemAsync('relay.session', JSON.stringify(next), storageOptions)
      : SecureStore.deleteItemAsync('relay.session')).catch(() => {
        Alert.alert('Session storage unavailable', 'Relaydesk may ask you to sign in again after restarting.')
      })
  }))
  useEffect(() => {
    let active = true
    void Promise.all([SecureStore.getItemAsync('relay.session'), SecureStore.getItemAsync('relay.theme')]).then(([raw, mode]) => {
      if (!active) return
      if (raw) api.setSession(JSON.parse(raw))
      if (mode && ['system', 'dark', 'light'].includes(mode)) setTheme(mode)
    }).catch(() => {
      if (active) api.setSession(null)
    }).finally(() => { if (active) { setLoaded(true); void SplashScreen.hideAsync() } })
    const listener = AppState.addEventListener('change', state => focusManager.setFocused(state === 'active'))
    return () => { active = false; listener.remove() }
  }, [api])

  async function saveDevice(workspace: string, token: string) {
    const devices = JSON.parse(await SecureStore.getItemAsync('relay.devices') || '{}') as Record<string, string>
    await SecureStore.setItemAsync('relay.devices', JSON.stringify({ ...devices, [workspace]: token }), storageOptions)
  }
  async function logout() {
    try {
      const devices = JSON.parse(await SecureStore.getItemAsync('relay.devices') || '{}') as Record<string, string>
      const results = await Promise.allSettled(Object.entries(devices).map(([id, token]) =>
        api.json(`/w/${id}/devices`, { method: 'DELETE', body: { token } })))
      if (results.every(result => result.status === 'fulfilled')) await SecureStore.deleteItemAsync('relay.devices')
    } catch { /* The server-side session is revoked below even if device storage fails. */ }
    try { await api.logout() } catch (error) { Alert.alert('Signed out on this device', err(error)) }
  }
  if (!loaded) return null
  return <SafeAreaProvider><QueryClientProvider client={client}>
    <AppContext.Provider value={{ api, session, space, setSpace, logout, theme, setTheme: mode => {
      setTheme(mode); void SecureStore.setItemAsync('relay.theme', mode, storageOptions).catch(() => {})
    } }}><Navigator saveDevice={saveDevice}/></AppContext.Provider>
  </QueryClientProvider></SafeAreaProvider>
}

function Navigator({ saveDevice }: { saveDevice: (id: string, token: string) => Promise<void> }) {
  const { api, session, space } = useApp()
  const p = usePalette()
  const navigation = useNavigationContainerRef<Routes>()
  const query = useQueryClient()
  useWorkspaceLive()
  const initial = p.dark ? DarkTheme : DefaultTheme
  const theme = { ...initial, colors: { ...initial.colors, primary: p.accent, background: p.background, card: p.paper, text: p.ink, border: p.line } }
  const open = (detail: Detail) => {
    if (detail.name === 'Ticket' && 'id' in detail) navigation.navigate('Ticket', { id: detail.id })
    if (detail.name === 'Conversation' && 'id' in detail) navigation.navigate('Conversation', { id: detail.id })
    if (detail.name === 'Article' && 'id' in detail) navigation.navigate('Article', { id: detail.id })
    if (detail.name === 'Assistant') navigation.navigate('Assistant')
    if (detail.name === 'Escalations') navigation.navigate('Escalations')
    if (detail.name === 'Alerts') navigation.navigate('Alerts')
    if (detail.name === 'Customer') navigation.navigate('Customer')
  }
  useEffect(() => {
    const listener = Notifications.addNotificationResponseReceivedListener(response => {
      const data = response.notification.request.content.data
      if (!space || !navigation.isReady() || data.tenant_id !== space.id) return
      void query.invalidateQueries({ queryKey: ['staff', session?.user.id, space.id] })
      if (typeof data.id === 'string') {
        if (data.kind === 'new_message') navigation.navigate('Conversation', { id: data.id })
        else navigation.navigate('Ticket', { id: data.id })
      }
    })
    return () => listener.remove()
  }, [navigation, query, session?.user.id, space])
  return <NavigationContainer ref={navigation} theme={theme}><Stack.Navigator screenOptions={{ headerBackTitle: 'Back' }}>
    {!session ? <Stack.Screen name="Welcome" options={{ title: 'Relaydesk',
      headerRight: () => <Button title="Customer chat" secondary onPress={() => open({ name: 'Customer' })}/>
    }}>{() => <Authenticate setSession={next => api.setSession(next)}/>}</Stack.Screen> : !space ?
      <Stack.Screen name="Workspaces" component={Workspaces} options={{ title: 'Workspaces' }}/> :
      <Stack.Group navigationKey={space.id}>
        <Stack.Screen name="Workspace" options={{ title: space.name, headerRight: () => <Button title="Alerts" secondary onPress={() => open({ name: 'Alerts' })}/> }}>
          {() => <Tab.Navigator screenOptions={({ route }) => ({ headerShown: false, tabBarActiveTintColor: p.accent,
            tabBarIcon: ({ color }) => <Text accessibilityElementsHidden style={{ color, fontSize: 23 }}>{icons[route.name]}</Text> })}>
            <Tab.Screen name="Home">{() => <Home open={open}/>}</Tab.Screen>
            <Tab.Screen name="Inbox">{() => <Inbox open={open}/>}</Tab.Screen>
            <Tab.Screen name="Tickets">{() => <Tickets open={open}/>}</Tab.Screen>
            <Tab.Screen name="Knowledge">{() => <Knowledge open={open}/>}</Tab.Screen>
            <Tab.Screen name="Profile">{() => <Profile open={open} saveDevice={saveDevice}
              updateUser={user => api.updateUser(user)}/>}</Tab.Screen>
          </Tab.Navigator>}
        </Stack.Screen>
        <Stack.Screen name="Ticket">{({ route }) => <TicketScreen key={route.params.id} id={route.params.id} open={open}/>}</Stack.Screen>
        <Stack.Screen name="Conversation">{({ route }) => <ConversationScreen key={route.params.id} id={route.params.id} open={open}/>}</Stack.Screen>
        <Stack.Screen name="Article">{({ route }) => <ArticleScreen id={route.params.id} close={() => navigation.goBack()}/>}</Stack.Screen>
        <Stack.Screen name="Assistant" component={AssistantScreen}/>
        <Stack.Screen name="Escalations">{() => <EscalationScreen open={open}/>}</Stack.Screen>
        <Stack.Screen name="Alerts">{() => <Alerts open={open}/>}</Stack.Screen>
      </Stack.Group>}
    <Stack.Screen name="Customer" component={Customer} options={{ title: 'Customer support' }}/>
  </Stack.Navigator></NavigationContainer>
}
