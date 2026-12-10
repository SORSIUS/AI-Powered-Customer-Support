import { useEffect, useState, type ReactNode } from 'react'
import { Inbox, LoaderCircle, MessageSquareText, Search, X } from 'lucide-react'
import { label, type Message, type Source } from '@relaydesk/types'
import { ToastContext, date, errorText } from './data'

export function Brand() {
  return <span className="brand"><span className="brand-icon"><MessageSquareText size={21}/></span>Relaydesk</span>
}

export function Toasts({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; kind: string; id: number }>()
  return <ToastContext.Provider value={(text, kind = 'ok') => {
    const id = Date.now()
    setToast({ text, kind, id })
    window.setTimeout(() => setToast(current => current?.id === id ? undefined : current), 4600)
  }}>
    {children}
    {toast && <div className={`toast ${toast.kind}`} role="status">{toast.text}<button className="icon" aria-label="Dismiss notification" onClick={() => setToast(undefined)}><X size={16}/></button></div>}
  </ToastContext.Provider>
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><Inbox size={24} aria-hidden/>{children}</div>
}

export function Load({ error }: { error?: unknown }) {
  return error ? <div className="error" role="alert">{errorText(error)}</div> :
    <div className="skeleton" role="status" aria-label="Loading"><span/><span/><span/></div>
}

export function PageTitle({ title, text, children, overview }: { title: string; text?: string; children?: ReactNode; overview?: boolean }) {
  return <header className={overview ? "page-title overview-title" : "page-title"}><div><h1>{title}</h1>{text && <p>{text}</p>}</div>{children}</header>
}

export function Badge({ value }: { value: string }) {
  return <span className={`badge badge-${value}`}>{label(value)}</span>
}

export function Avatar({ name }: { name: string }) {
  return <span className="avatar" aria-hidden>{name.trim().split(/\s+/).slice(0,2).map(part => part[0]?.toUpperCase()).join('') || 'G'}</span>
}

export function SearchBox({ value, onChange, placeholder = 'Search…' }: { value: string; onChange: (value: string) => void; placeholder?: string }) {
  return <label className="search"><Search size={17} aria-hidden/><input type="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={event => onChange(event.target.value)}/></label>
}

export function Sources({ sources }: { sources: Source[] }) {
  if (!sources.length) return null
  return <ul className="sources" aria-label="Sources">{sources.map((source, index) => <li key={index}>{source.document}{source.page ? ` · p. ${source.page}` : ''}</li>)}</ul>
}

function Preview({ load, name }: { load: () => Promise<Response>; name: string }) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState('')
  const [failure, setFailure] = useState(false)
  useEffect(() => () => { if (view) URL.revokeObjectURL(view) }, [view])
  return <div className="attachment-preview"><button className="text-button" type="button" aria-expanded={open}
    onClick={async () => {
      if (open) { setOpen(false); return }
      setOpen(true); setFailure(false)
      if (view) return
      try {
        const response = await load()
        const kind = name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
        setView(URL.createObjectURL(new Blob([await response.arrayBuffer()], { type: kind })))
      } catch { setFailure(true) }
    }}>{open ? 'Hide preview' : 'Preview image'}</button>
    {open && (failure ? <small role="alert">Preview unavailable.</small> : view ? <img src={view} alt={name}/> : <Spinner text="Loading preview…"/>)}
  </div>
}

export function Messages({ messages, download, attachment }: { messages: Message[]; download?: (message: Message) => void;
  attachment?: (message: Message) => Promise<Response> }) {
  if (!messages.length) return <Empty>No messages yet.</Empty>
  return <div className="messages" aria-live="polite">{messages.map(message => <article key={message.id} className={`bubble ${message.role}`}>
    <small>{label(message.role)} · {date(message.created_at)}</small>
    {message.attachment_name && download ? <button className="text-button" onClick={() => download(message)}>{message.attachment_name}</button> : <p>{message.body}</p>}
    {attachment && message.attachment_name && /\.(png|jpe?g)$/i.test(message.attachment_name) &&
      <Preview name={message.attachment_name} load={() => attachment(message)}/>}
    <Sources sources={message.sources}/>
  </article>)}</div>
}

export function Spinner({ text }: { text: string }) {
  return <span className="spinner"><LoaderCircle size={16}/>{text}</span>
}

export function downloadFile(response: Response, filename: string) {
  return response.blob().then(blob => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.download = filename
    anchor.href = url
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
}
