import { useEffect, useRef, useState } from 'react'
import { Alert, AppState, Pressable, Text, View } from 'react-native'
import { DarkTheme, DefaultTheme, NavigationContainer, useNavigationContainerRef } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { focusManager, QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import Ionicons from '@expo/vector-icons/Ionicons'
import * as SecureStore from 'expo-secure-store'
import * as SplashScreen from 'expo-splash-screen'
import * as Notifications from 'expo-notifications'
import { Api } from '@relaydesk/api'
import type { CustomerOverview, Session, Workspace } from '@relaydesk/types'
import { Authenticate, Workspaces } from './src/auth'
import { API_URL, AppContext, type AppMode, Button, err, useApp, useCustomerLive, useCustomerScoped, usePalette, useWorkspaceLive } from './src/core'
import {
  Customer, CustomerAlertsScreen, CustomerCallsScreen, CustomerBusinessScreen, CustomerConversationDetailScreen,
  type CustomerDetail, CustomerHistoryScreen, CustomerHome, CustomerMessagesTab, CustomerProfileTab,
  CustomerTicketDetailScreen, CustomerTicketsTab, DiscoverBusinesses,
} from './src/customer'
import { Alerts, ArticleScreen, AssistantScreen, Knowledge, Profile } from './src/management'
import {
  CallsScreen, ConversationScreen, CustomerDetailScreen, CustomersScreen,
  type Detail, EscalationScreen, Home, Inbox, notificationDestination, Tickets, TicketScreen,
} from './src/queue'

type Routes = {
  Welcome: undefined; Workspaces: undefined; Workspace: undefined; Customer: undefined
  Ticket: { id: string }; Conversation: { id: string }; Article: { id: string }
  CustomerCRM: { id: string }; Customers: undefined; Calls: undefined
  Escalations: undefined; Assistant: undefined; Alerts: undefined
  CustomerPortal: undefined; CustomerBusiness: { code: string }
  CustomerTicket: { id: string }; CustomerConversation: { id: string }; CustomerAlerts: undefined; CustomerCalls: undefined
  CustomerHistory: undefined
}
type Tabs = { Home: undefined; Inbox: undefined; Tickets: undefined; Knowledge: undefined; Profile: undefined }
type CustomerTabs = { Overview: undefined; Discover: undefined; Tickets: undefined; Messages: undefined; Profile: undefined }
const customerDevice = 'customer'

const Stack = createNativeStackNavigator<Routes>()
const Tab = createBottomTabNavigator<Tabs>()
const CTab = createBottomTabNavigator<CustomerTabs>()
const client = new QueryClient({ defaultOptions: { queries: { staleTime: 1500, retry: false } } })
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
type IconName = keyof typeof Ionicons.glyphMap
const icons: Record<keyof Tabs, IconName> = {
  Home: 'home-outline', Inbox: 'mail-outline', Tickets: 'ticket-outline', Knowledge: 'library-outline', Profile: 'person-circle-outline',
}
const cIcons: Record<keyof CustomerTabs, IconName> = {
  Overview: 'home-outline', Discover: 'compass-outline', Tickets: 'ticket-outline',
  Messages: 'chatbubble-outline', Profile: 'person-circle-outline',
}

void SplashScreen.preventAutoHideAsync().catch(() => {})
Notifications.setNotificationHandler({ handleNotification: async () => ({
  shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false,
}) })

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [space, setSpace] = useState<Workspace | null>(null)
  const [mode, setMode] = useState<AppMode>('customer')
  const [loaded, setLoaded] = useState(false)
  const [theme, setTheme] = useState('dark')
  const persistence = useRef(Promise.resolve())
  const identity = useRef<string | undefined>(undefined)
  const [api] = useState(() => new Api(API_URL, next => {
    if (identity.current !== next?.user.id) {
      identity.current = next?.user.id
      setSpace(null)
      setMode(next?.user.default_mode === 'business' ? 'business' : 'customer')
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
    void Promise.all([SecureStore.getItemAsync('relay.session'), SecureStore.getItemAsync('relay.theme')]).then(([raw, modeValue]) => {
      if (!active) return
      if (raw) api.setSession(JSON.parse(raw))
      if (modeValue && ['system', 'dark', 'light'].includes(modeValue)) setTheme(modeValue)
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
        api.json(id === customerDevice ? '/customer/devices' : `/w/${id}/devices`, { method: 'DELETE', body: { token } })))
      if (results.every(result => result.status === 'fulfilled')) await SecureStore.deleteItemAsync('relay.devices')
    } catch { /* The server-side session is revoked below even if device storage fails. */ }
    try { await api.logout() } catch (error) { Alert.alert('Signed out on this device', err(error)) }
  }
  if (!loaded) return null
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={client}>
        <AppContext.Provider value={{
          api, session, space, setSpace, mode, setMode, logout, theme,
          setTheme: nextTheme => {
            setTheme(nextTheme); void SecureStore.setItemAsync('relay.theme', nextTheme, storageOptions).catch(() => {})
          },
        }}>
          <Navigator saveDevice={saveDevice}/>
        </AppContext.Provider>
      </QueryClientProvider>
    </SafeAreaProvider>
  )
}

function CustomerBell({ open }: { open: () => void }) {
  const p = usePalette()
  const overview = useCustomerScoped<CustomerOverview>('/overview', { live: false })
  const unread = overview.data?.stats.unread_notifications ?? 0
  return <Pressable accessibilityRole="button"
    accessibilityLabel={unread ? `Notifications, ${unread} unread` : 'Notifications'}
    onPress={open} style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
    <Ionicons name="notifications-outline" size={24} color={p.ink}/>
    {unread > 0 && <Text style={{ position: 'absolute', top: 2, right: 0, borderRadius: 10, paddingHorizontal: 4,
      backgroundColor: p.accentFill, color: '#fff', fontSize: 11, fontWeight: '700' }}>{unread > 99 ? '99+' : unread}</Text>}
  </Pressable>
}

function Navigator({ saveDevice }: { saveDevice: (id: string, token: string) => Promise<void> }) {
  const { api, session, space, mode, setMode } = useApp()
  const p = usePalette()
  const navigation = useNavigationContainerRef<Routes>()
  const query = useQueryClient()
  const [navigationReady, setNavigationReady] = useState(false)
  const lastResponse = Notifications.useLastNotificationResponse()
  useWorkspaceLive()
  useCustomerLive()
  const initial = p.dark ? DarkTheme : DefaultTheme
  const theme = { ...initial, colors: { ...initial.colors, primary: p.accent, background: p.background, card: p.paper, text: p.ink, border: p.line } }

  const open = (detail: Detail) => {
    if (detail.name === 'Ticket' && 'id' in detail) navigation.navigate('Ticket', { id: detail.id })
    if (detail.name === 'Conversation' && 'id' in detail) navigation.navigate('Conversation', { id: detail.id })
    if (detail.name === 'Article' && 'id' in detail) navigation.navigate('Article', { id: detail.id })
    if (detail.name === 'CustomerCRM' && 'id' in detail) navigation.navigate('CustomerCRM', { id: detail.id })
    if (detail.name === 'Customers') navigation.navigate('Customers')
    if (detail.name === 'Calls') navigation.navigate('Calls')
    if (detail.name === 'Assistant') navigation.navigate('Assistant')
    if (detail.name === 'Escalations') navigation.navigate('Escalations')
    if (detail.name === 'Alerts') navigation.navigate('Alerts')
    if (detail.name === 'Customer') navigation.navigate('Customer')
  }

  const openCustomer = (detail: CustomerDetail) => {
    if (detail.name === 'CustomerBusiness') navigation.navigate('CustomerBusiness', { code: detail.code })
    if (detail.name === 'CustomerTicket') navigation.navigate('CustomerTicket', { id: detail.id })
    if (detail.name === 'CustomerConversation') navigation.navigate('CustomerConversation', { id: detail.id })
    if (detail.name === 'CustomerAlerts') navigation.navigate('CustomerAlerts')
    if (detail.name === 'CustomerCalls') navigation.navigate('CustomerCalls')
    if (detail.name === 'CustomerHistory') navigation.navigate('CustomerHistory')
  }

  useEffect(() => {
    const listener = Notifications.addNotificationResponseReceivedListener(response => {
      const data = response.notification.request.content.data
      if (mode !== 'business' || !space || !navigation.isReady() || data.tenant_id !== space.id) return
      void query.invalidateQueries({ queryKey: ['staff', session?.user.id, space.id] })
      const destination = typeof data.kind === 'string' && typeof data.id === 'string'
        ? notificationDestination(data.kind, data.id) : undefined
      if (destination?.name === 'Conversation' && 'id' in destination) navigation.navigate('Conversation', { id: destination.id })
      else if (destination?.name === 'Ticket' && 'id' in destination) navigation.navigate('Ticket', { id: destination.id })
      else if (destination?.name === 'Calls') navigation.navigate('Calls')
      else navigation.navigate('Alerts')
    })
    return () => listener.remove()
  }, [mode, navigation, query, session?.user.id, space])

  useEffect(() => {
    if (lastResponse?.notification.request.content.data.audience !== 'customer' || !navigationReady) return
    if (!session) {
      Notifications.clearLastNotificationResponse()
      return
    }
    if (mode !== 'customer') {
      setMode('customer')
      return
    }
    void query.invalidateQueries({ queryKey: ['customer', session.user.id] })
    navigation.navigate('CustomerAlerts')
    Notifications.clearLastNotificationResponse()
  }, [lastResponse, mode, navigation, navigationReady, query, session, setMode])

  return (
    <NavigationContainer ref={navigation} theme={theme} onReady={() => setNavigationReady(true)}>
      <Stack.Navigator screenOptions={{ headerBackTitle: 'Back' }}>
        {!session ? (
          <Stack.Screen name="Welcome" options={{
            title: 'Relaydesk',
            headerRight: () => <Button title="Guest chat" secondary onPress={() => open({ name: 'Customer' })}/>,
          }}>
            {() => <Authenticate setSession={(next, intent) => {
              api.setSession(next)
              if (intent === 'create_business' || intent === 'join_business') setMode('business')
              else if (intent === 'customer') setMode('customer')
            }}/>}
          </Stack.Screen>
        ) : mode === 'customer' ? (
          <Stack.Group>
            <Stack.Screen name="CustomerPortal" options={{
              title: 'Customer Portal',
              headerRight: () => <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <CustomerBell open={() => openCustomer({ name: 'CustomerAlerts' })}/>
                <Button title="Business" secondary onPress={() => setMode('business')}/>
              </View>,
            }}>
              {() => (
                <CTab.Navigator screenOptions={({ route }) => ({
                  headerShown: false, tabBarActiveTintColor: p.accent,
                  tabBarInactiveTintColor: p.muted,
                  tabBarIcon: ({ color, size }) => <Ionicons name={cIcons[route.name]} size={size} color={color}/>,
                })}>
                  <CTab.Screen name="Overview">{() => <CustomerHome open={openCustomer}/>}</CTab.Screen>
                  <CTab.Screen name="Discover">{() => <DiscoverBusinesses open={openCustomer}/>}</CTab.Screen>
                  <CTab.Screen name="Tickets">{() => <CustomerTicketsTab open={openCustomer}/>}</CTab.Screen>
                  <CTab.Screen name="Messages">{() => <CustomerMessagesTab open={openCustomer}/>}</CTab.Screen>
                  <CTab.Screen name="Profile">{() => <CustomerProfileTab
                    saveDevice={token => saveDevice(customerDevice, token)}/>}</CTab.Screen>
                </CTab.Navigator>
              )}
            </Stack.Screen>
            <Stack.Screen name="CustomerBusiness" options={{ title: 'Business Profile' }}>
              {({ route }) => <CustomerBusinessScreen code={route.params.code} open={openCustomer}/>}
            </Stack.Screen>
            <Stack.Screen name="CustomerTicket" options={{ title: 'Ticket Details' }}>
              {({ route }) => <CustomerTicketDetailScreen id={route.params.id}/>}
            </Stack.Screen>
            <Stack.Screen name="CustomerConversation" options={{ title: 'Support Chat' }}>
              {({ route }) => <CustomerConversationDetailScreen id={route.params.id} open={openCustomer}/>}
            </Stack.Screen>
            <Stack.Screen name="CustomerCalls" component={CustomerCallsScreen} options={{ title: 'Support calls' }}/>
            <Stack.Screen name="CustomerHistory" options={{ title: 'Support history' }}>
              {() => <CustomerHistoryScreen open={openCustomer}/>}
            </Stack.Screen>
            <Stack.Screen name="CustomerAlerts" options={{ title: 'Notifications' }}>
              {() => <CustomerAlertsScreen open={openCustomer}/>}
            </Stack.Screen>
          </Stack.Group>
        ) : !space ? (
          <Stack.Screen name="Workspaces" component={Workspaces} options={{
            title: 'Workspaces',
            headerRight: () => <Button title="Customer portal" secondary onPress={() => setMode('customer')}/>,
          }}/>
        ) : (
          <Stack.Group navigationKey={space.id}>
            <Stack.Screen name="Workspace" options={{
              title: space.name,
              headerRight: () => <Button title="Alerts" secondary onPress={() => open({ name: 'Alerts' })}/>,
            }}>
              {() => (
                <Tab.Navigator screenOptions={({ route }) => ({
                  headerShown: false, tabBarActiveTintColor: p.accent,
                  tabBarInactiveTintColor: p.muted,
                  tabBarIcon: ({ color, size }) => <Ionicons name={icons[route.name]} size={size} color={color}/>,
                })}>
                  <Tab.Screen name="Home">{() => <Home open={open}/>}</Tab.Screen>
                  <Tab.Screen name="Inbox">{() => <Inbox open={open}/>}</Tab.Screen>
                  <Tab.Screen name="Tickets">{() => <Tickets open={open}/>}</Tab.Screen>
                  <Tab.Screen name="Knowledge">{() => <Knowledge open={open}/>}</Tab.Screen>
                  <Tab.Screen name="Profile">{() => <Profile open={open} saveDevice={saveDevice} updateUser={user => api.updateUser(user)}/>}</Tab.Screen>
                </Tab.Navigator>
              )}
            </Stack.Screen>
            <Stack.Screen name="Ticket">{({ route }) => <TicketScreen key={route.params.id} id={route.params.id} open={open}/>}</Stack.Screen>
            <Stack.Screen name="Conversation">{({ route }) => <ConversationScreen key={route.params.id} id={route.params.id} open={open}/>}</Stack.Screen>
            <Stack.Screen name="Article">{({ route }) => <ArticleScreen id={route.params.id} close={() => navigation.goBack()}/>}</Stack.Screen>
            <Stack.Screen name="Customers">{() => <CustomersScreen open={open}/>}</Stack.Screen>
            <Stack.Screen name="CustomerCRM" options={{ title: 'Customer Profile' }}>
              {({ route }) => <CustomerDetailScreen id={route.params.id} open={open}/>}
            </Stack.Screen>
            <Stack.Screen name="Calls" component={CallsScreen} options={{ title: 'Support Calls' }}/>
            <Stack.Screen name="Assistant" component={AssistantScreen}/>
            <Stack.Screen name="Escalations">{() => <EscalationScreen open={open}/>}</Stack.Screen>
            <Stack.Screen name="Alerts">{() => <Alerts open={open}/>}</Stack.Screen>
          </Stack.Group>
        )}
        <Stack.Screen name="Customer" component={Customer} options={{ title: 'Guest support' }}/>
      </Stack.Navigator>
    </NavigationContainer>
  )
}
