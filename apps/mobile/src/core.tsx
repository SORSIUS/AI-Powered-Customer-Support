import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, useColorScheme, View, type TextInputProps } from 'react-native'
import { useIsFocused } from '@react-navigation/native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as DocumentPicker from 'expo-document-picker'
import { File, Paths } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { Api, subscribe, type Method } from '@relaydesk/api'
import { colors, surface } from '@relaydesk/tokens'
import { label, type Session, type Workspace, type Message, type Source } from '@relaydesk/types'

export const API_URL = process.env.EXPO_PUBLIC_API_URL || (__DEV__ ? 'http://localhost:8000' : '')
export type AppMode = 'customer' | 'business'
export const AppContext = createContext<{
  api: Api
  session: Session | null
  space: Workspace | null
  setSpace: (space: Workspace | null) => void
  mode: AppMode
  setMode: (mode: AppMode) => void
  logout: () => Promise<void>
  theme: string
  setTheme: (mode: string) => void
}>(null!)
export const useApp = () => useContext(AppContext)
export const err = (error: unknown) => error instanceof Error ? error.message : 'The request failed. Try again.'

export function useWorkspaceLive() {
  const { session, space, mode } = useApp()
  const client = useQueryClient()
  useEffect(() => {
    if (mode === 'business' && space && session && API_URL) {
      return subscribe(API_URL, `/live/${space.id}`, session.access_token, () => {
        void client.invalidateQueries({ queryKey: ['staff', session.user.id, space.id] })
      })
    }
  }, [client, mode, session, space])
}

export function useCustomerLive() {
  const { session, mode } = useApp()
  const client = useQueryClient()
  useEffect(() => {
    if (mode === 'customer' && session && API_URL) {
      return subscribe(API_URL, '/customer/live', session.access_token, () => {
        void client.invalidateQueries({ queryKey: ['customer', session.user.id] })
      })
    }
  }, [client, mode, session])
}

export function usePalette() {
  const { theme } = useApp()
  const system = useColorScheme()
  const dark = theme === 'dark' || (theme === 'system' && system === 'dark')
  return dark ? { dark, paper: '#21322c', background: '#13231d', ink: '#f1f7f3', muted: '#b4c8bd', line: '#3b554a', accent: '#a8eace', error: '#ffb5a7', tint: '#2b4940' }
    : { dark, paper: colors.paper, background: colors.background, ink: colors.ink, muted: colors.muted, line: colors.line,
      accent: colors.teal, error: colors.coral, tint: colors.tealLight }
}

export const styles = StyleSheet.create({
  page: { flex: 1 }, pageContent: { padding: surface.padding, gap: surface.gap, width: '100%', maxWidth: 760, alignSelf: 'center' }, title: { fontSize: 27, fontWeight: '800', letterSpacing: -0.9 },
  heading: { fontSize: 17, fontWeight: '700' }, body: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 13, lineHeight: 18 }, card: { borderRadius: surface.radius, borderWidth: 1, padding: surface.padding, gap: 7 },
  field: { borderRadius: surface.controlRadius, borderWidth: 1, minHeight: 46, paddingHorizontal: 12, paddingVertical: 9, fontSize: 16 },
  button: { borderRadius: surface.controlRadius, borderWidth: 1, minHeight: 45, paddingHorizontal: 12, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  split: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  gap: { gap: 8 }, large: { fontSize: 27, fontWeight: '800' }, bubble: { borderRadius: 12, padding: 10, gap: 4, maxWidth: '94%' },
})

export function useScoped<T>(path: string, { live = true, enabled = true } = {}) {
  const { api, space, session } = useApp()
  const focused = useIsFocused()
  return useQuery({ queryKey: ['staff', session?.user.id, space?.id, path], enabled: !!space && enabled,
    queryFn: () => api.json<T>(`/w/${space!.id}${path}`), refetchInterval: live && focused ? 4000 : false })
}

export function useCustomerScoped<T>(path: string, { live = true, enabled = true } = {}) {
  const { api, session } = useApp()
  const focused = useIsFocused()
  return useQuery({
    queryKey: ['customer', session?.user.id, path],
    enabled: !!session && enabled,
    queryFn: () => api.json<T>(`/customer${path}`),
    refetchInterval: live && focused ? 4500 : false,
  })
}

export function useActions() {
  const { api, space, session } = useApp()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  async function go<T>(path: string, method: Method, body?: unknown) {
    setBusy(true)
    try {
      const result = await api.json<T>(`/w/${space!.id}${path}`, { method, body })
      await client.invalidateQueries({ queryKey: ['staff', session?.user.id, space?.id] })
      return { result }
    } catch (error) { Alert.alert('Request failed', err(error)); return null }
    finally { setBusy(false) }
  }
  return { go, busy }
}

export function useCustomerActions() {
  const { api, session } = useApp()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  async function go<T>(path: string, method: Method, body?: unknown) {
    setBusy(true)
    try {
      const result = await api.json<T>(`/customer${path}`, { method, body })
      await client.invalidateQueries({ queryKey: ['customer', session?.user.id] })
      return { result }
    } catch (error) { Alert.alert('Request failed', err(error)); return null }
    finally { setBusy(false) }
  }
  return { go, busy }
}

export function Title({ children }: { children: ReactNode }) {
  const p = usePalette()
  return <Text accessibilityRole="header" style={[styles.title, { color: p.ink }]}>{children}</Text>
}

export function Paragraph({ children, type = 'body' }: { children: ReactNode; type?: 'body' | 'small' | 'heading' | 'large' }) {
  const p = usePalette()
  return <Text style={[styles[type], { color: type === 'small' ? p.muted : p.ink }]}>{children}</Text>
}

export function Card({ children, onPress, accent }: { children: ReactNode; onPress?: () => void; accent?: boolean }) {
  const p = usePalette()
  const style = [styles.card, { backgroundColor: accent ? p.tint : p.paper, borderColor: p.line }]
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [...style, pressed && { opacity: 0.8 }]}>{children}</Pressable> : <View style={style}>{children}</View>
}

export function Button({ title, onPress, disabled, secondary, selected }: { title: string; onPress: () => void; disabled?: boolean; secondary?: boolean; selected?: boolean }) {
  const p = usePalette()
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, { backgroundColor: secondary ? p.paper : colors.teal, borderColor: secondary ? p.line : colors.teal, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}>
    <Text style={{ color: secondary ? p.ink : '#fff', fontWeight: '700' }}>{title}</Text></Pressable>
}

export function Field({ label: title, ...props }: TextInputProps & { label: string }) {
  const p = usePalette()
  return <View style={styles.gap}><Text style={{ color: p.ink, fontWeight: '600' }}>{title}</Text><TextInput {...props}
    accessibilityLabel={title} placeholderTextColor={p.muted}
    style={[styles.field, { color: p.ink, backgroundColor: p.paper, borderColor: p.line },
      props.multiline && { minHeight: 80, textAlignVertical: 'top' }]}/></View>
}

export function Page({ children, refresh, refreshing = false }: { children: ReactNode; refresh?: () => void; refreshing?: boolean }) {
  const p = usePalette()
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.page, { backgroundColor: p.background }]}>
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={75}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.pageContent}
        refreshControl={refresh ? <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={p.accent}/> : undefined}>{children}</ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>
}

export function DashboardHeader({ title, description }: { title: string; description: string }) {
  return <View style={[styles.card, { backgroundColor: surface.overview, borderColor: surface.overview, paddingVertical: 22 }]}>
    <Text accessibilityRole="header" style={[styles.title, { color: surface.overviewInk }]}>{title}</Text>
    <Text style={[styles.body, { color: surface.overviewMuted }]}>{description}</Text>
  </View>
}

export function DashboardMetrics({ items }: { items: ReadonlyArray<readonly [string, number]> }) {
  const p = usePalette()
  return <View style={styles.row}>
    {items.map(([title, value]) => <View key={title} style={[styles.card, {
      flexGrow: 1, flexBasis: 96, minHeight: 96, borderColor: p.line, backgroundColor: p.paper,
    }]}>
      <Paragraph type="large">{value}</Paragraph>
      <Paragraph type="small">{title}</Paragraph>
    </View>)}
  </View>
}

export function Pending({ error, retry }: { error?: unknown; retry?: () => void }) {
  const p = usePalette()
  return error ? <Card><Text accessibilityRole="alert" style={{ color: p.error }}>{err(error)}</Text>
    {retry && <Button title="Try again" secondary onPress={retry}/>}</Card> : <Card><ActivityIndicator accessibilityLabel="Loading" color={p.accent}/></Card>
}

export function Chips({ options, value, onChange }: { options: readonly string[]; value: string; onChange: (value: string) => void }) {
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.row}>
    {options.map(option => <Button key={option} title={label(option) || 'All'} selected={option === value} secondary={option !== value} onPress={() => onChange(option)}/>)}
  </ScrollView>
}

export function Sources({ sources }: { sources: Source[] }) {
  return <>{sources.map((source, index) => <Paragraph type="small" key={index}>{source.document}{source.page ? ` · p. ${source.page}` : ''}</Paragraph>)}</>
}

export function Messages({ items, open }: { items: Message[]; open: (item: Message) => void }) {
  const p = usePalette()
  return <View style={styles.gap}>{items.length ? items.map(item =>
    <View key={item.id} style={[styles.bubble, { backgroundColor: item.role === 'customer' ? p.tint : p.paper,
      alignSelf: item.role === 'customer' ? 'flex-end' : 'flex-start' }]}>
      <Paragraph type="small">{label(item.role)} · {new Date(item.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Paragraph>
      {item.attachment_name ? <Button title={item.attachment_name} onPress={() => open(item)} secondary/> : <Paragraph>{item.body}</Paragraph>}
      <Sources sources={item.sources}/>
    </View>) : <Paragraph type="small">No messages yet.</Paragraph>}</View>
}

export function confirm(title: string, content: string, run: () => void) {
  Alert.alert(title, content, [{ text: 'Cancel', style: 'cancel' }, { text: 'Confirm', onPress: run }])
}

export async function pickFile(attachment = false) {
  const type = ['application/pdf', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
  if (attachment) type.push('image/png', 'image/jpeg')
  const result = await DocumentPicker.getDocumentAsync({ type, copyToCacheDirectory: true })
  if (result.canceled) return null
  const file = result.assets[0]
  const form = new FormData()
  form.append('file', { uri: file.uri, name: file.name, type: file.mimeType || 'application/octet-stream' } as unknown as Blob)
  return form
}

export async function openAttachment(api: Api, path: string, title: string, token?: string) {
  try {
    const result = await api.response(path, { token })
    const file = new File(Paths.cache, `relay-${Date.now()}-${title.replace(/[^a-z0-9._-]/gi, '_')}`)
    file.write(new Uint8Array(await result.arrayBuffer()))
    try {
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(file.uri)
      else Alert.alert('Unavailable', 'This device cannot open the sharing menu.')
    } finally { file.delete() }
  } catch (error) { Alert.alert('Attachment unavailable', err(error)) }
}
