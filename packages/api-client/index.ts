import type { Session, User } from '@relaydesk/types'

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
type Options = { method?: Method; body?: unknown; token?: string | null; signal?: AbortSignal }

export function subscribe(base: string, path: string, token: string, changed: () => void) {
  const endpoint = base.replace(/^http/, 'ws').replace(/\/$/, '')
  let socket: WebSocket | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  function connect() {
    if (stopped) return
    socket = new WebSocket(`${endpoint}/api/v1${path}`)
    socket.onopen = () => socket?.send(token)
    socket.onmessage = event => { if (event.data === 'ready' || event.data === 'changed') changed() }
    socket.onclose = event => { if (!stopped && event.code !== 1008) timer = setTimeout(connect, 3500) }
  }
  connect()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
    socket?.close()
  }
}

export class Api {
  private session: Session | null = null
  private rotation?: Promise<Session | null>

  constructor(readonly base: string, private readonly onSession: (session: Session | null) => void) {}

  setSession(session: Session | null) {
    this.session = session
    this.onSession(session)
  }

  async restoreCookieSession(): Promise<Session | null> {
    try {
      const next = await this.json<Session>('/auth/refresh', { method: 'POST', body: {}, token: null })
      this.setSession(next)
      return next
    } catch {
      return null
    }
  }

  async logout() {
    if (this.rotation) await this.rotation.catch(() => null)
    const current = this.session
    this.setSession(null)
    if (current) {
      await this.json('/auth/logout', {
        method: 'POST',
        body: current.refresh_token ? { token: current.refresh_token } : {},
        token: null,
      })
    }
  }

  updateUser(user: User) {
    if (this.session?.user.id === user.id) this.setSession({ ...this.session, user })
  }

  private async refresh(previous: Session) {
    if (!this.rotation) {
      this.rotation = this.json<Session>('/auth/refresh', {
        method: 'POST',
        body: previous.refresh_token ? { token: previous.refresh_token } : {},
        token: null,
      }).then(next => {
        if (this.session !== previous) return this.session
        this.setSession(next)
        return next
      }).catch(error => {
        if (error instanceof ApiError && error.status === 401 && this.session === previous) this.setSession(null)
        throw error
      }).finally(() => { this.rotation = undefined })
    }
    return this.rotation
  }

  async response(path: string, options: Options = {}): Promise<Response> {
    const snapshot = this.session
    const token = options.token === undefined ? snapshot?.access_token : options.token
    const send = (credential: string | null | undefined) => {
      const headers: Record<string, string> = {}
      if (credential) headers.Authorization = `Bearer ${credential}`
      const multipart = options.body instanceof FormData
      if (options.body !== undefined && !multipart) headers['Content-Type'] = 'application/json'
      const body = multipart ? options.body as FormData : JSON.stringify(options.body)
      return fetch(`${this.base.replace(/\/$/, '')}/api/v1${path}`, {
        method: options.method ?? 'GET',
        headers,
        body,
        credentials: 'include',
        signal: options.signal,
      })
    }
    let response = await send(token)
    if (response.status === 401 && options.token === undefined && snapshot && this.session) {
      const next = this.session === snapshot ? await this.refresh(snapshot) : this.session
      if (next) response = await send(next.access_token)
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      const detail = payload?.detail
      const message = Array.isArray(detail) ? detail.map((item: { msg: string }) => item.msg).join('. ') : detail
      throw new ApiError(response.status, typeof message === 'string' ? message : `Request failed (${response.status})`)
    }
    return response
  }

  async json<T>(path: string, options?: Options): Promise<T> {
    const response = await this.response(path, options)
    return response.status === 204 ? undefined as T : response.json()
  }
}
