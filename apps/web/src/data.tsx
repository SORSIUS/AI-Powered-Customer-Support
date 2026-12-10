import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Api, subscribe, type Method } from '@relaydesk/api'
import type { Session, Workspace } from '@relaydesk/types'

export function stored(key: string, value?: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key)
    else if (value !== undefined) sessionStorage.setItem(key, value)
    else return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

export const base = import.meta.env.VITE_API_URL || ''
const rawWs = import.meta.env.VITE_WS_URL || base || (typeof window !== 'undefined' ? window.location.origin : '')
export const wsBase = /^https?:\/\/|^wss?:\/\//.test(rawWs) ? rawWs : (rawWs ? `https://${rawWs}` : '')

export const SessionContext = createContext<{
  session: Session | null
  ready: boolean
  api: Api
  update: (session: Session | null) => void
}>(null!)

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const previousUser = useRef<string | undefined>(undefined)

  const [api] = useState(() => {
    const client = new Api(base, next => {
      const nextId = next?.user.id
      if (previousUser.current !== nextId) {
        previousUser.current = nextId
        queryClient.clear()
        if (!nextId) stored('relay.workspace', null)
      }
      setSession(next)
    })
    return client
  })

  useEffect(() => {
    let active = true
    void api.restoreCookieSession().finally(() => {
      if (active) setReady(true)
    })
    return () => { active = false }
  }, [api])

  return (
    <SessionContext.Provider value={{ session, ready, api, update: next => api.setSession(next) }}>
      {children}
    </SessionContext.Provider>
  )
}

export const useSession = () => useContext(SessionContext)
export const WorkspaceContext = createContext<Workspace>(null!)
export const useWorkspace = () => useContext(WorkspaceContext)
export const ToastContext = createContext<(text: string, kind?: 'ok' | 'error') => void>(() => {})

export function useWorkspaceLive() {
  const { session } = useSession()
  const space = useWorkspace()
  const client = useQueryClient()
  useEffect(() => {
    if (session) {
      return subscribe(wsBase, `/live/${space.id}`, session.access_token, () => {
        void client.invalidateQueries({ queryKey: ['staff', session.user.id, space.id] })
      })
    }
  }, [client, session, space.id])
}

export function useCustomerLive() {
  const { session } = useSession()
  const client = useQueryClient()
  useEffect(() => {
    if (session) {
      return subscribe(wsBase, '/customer/live', session.access_token, () => {
        void client.invalidateQueries({ queryKey: ['customer', session.user.id] })
      })
    }
  }, [client, session])
}

export function useScopeQuery<T>(path: string, enabled = true, live = true) {
  const { api, session } = useSession()
  const space = useWorkspace()
  return useQuery({
    queryKey: ['staff', session?.user.id, space.id, path],
    enabled: !!session && enabled,
    queryFn: () => api.json<T>(`/w/${space.id}${path}`),
    refetchInterval: live ? 4000 : false,
  })
}

export function useCustomerQuery<T>(path: string, enabled = true, live = true) {
  const { api, session } = useSession()
  return useQuery({
    queryKey: ['customer', session?.user.id, path],
    enabled: !!session && enabled,
    queryFn: () => api.json<T>(`/customer${path}`),
    refetchInterval: live ? 4500 : false,
  })
}

export function useActions() {
  const { api, session } = useSession()
  const space = useWorkspace()
  const show = useContext(ToastContext)
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  async function go<T>(path: string, method: Method, body?: unknown, success?: string) {
    setBusy(true)
    try {
      const result = await api.json<T>(`/w/${space.id}${path}`, { method, body })
      await client.invalidateQueries({ queryKey: ['staff', session?.user.id, space.id] })
      if (success) show(success)
      return { result }
    } catch (failure) {
      show(errorText(failure), 'error')
      return null
    } finally { setBusy(false) }
  }
  return { go, busy }
}

export function useCustomerActions() {
  const { api, session } = useSession()
  const show = useContext(ToastContext)
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  async function go<T>(path: string, method: Method, body?: unknown, success?: string) {
    setBusy(true)
    try {
      const result = await api.json<T>(`/customer${path}`, { method, body })
      await client.invalidateQueries({ queryKey: ['customer', session?.user.id] })
      if (success) show(success)
      return { result }
    } catch (failure) {
      show(errorText(failure), 'error')
      return null
    } finally { setBusy(false) }
  }
  return { go, busy }
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.'
export const date = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
