import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { colors } from '@relaydesk/tokens'
import { SessionProvider } from './data'
import { GoogleCallback } from './google'
import { Auth, Landing, PublicChat } from './public'
import { Staff } from './staff'
import { Toasts } from './ui'
import './style.css'

for (const [name, value] of Object.entries(colors)) document.documentElement.style.setProperty(`--${name}`, value)
const query = new QueryClient({ defaultOptions: { queries: { staleTime: 1500, retry: false } } })
createRoot(document.querySelector('#root')!).render(<StrictMode><QueryClientProvider client={query}>
  <SessionProvider><Toasts><BrowserRouter><Routes>
    <Route path="/" element={<Landing/>}/><Route path="/features" element={<Landing features/>}/>
    {(['login', 'register', 'recover', 'reset', 'join'] as const).map(mode => <Route key={mode} path={mode} element={<Auth key={mode} mode={mode}/>}/>)}
    <Route path="/chat/:code" element={<PublicChat/>}/>
    <Route path="/google/callback" element={<GoogleCallback/>}/>
    <Route path="/app/*" element={<Staff/>}/>
    <Route path="*" element={<Navigate to="/" replace/>}/>
  </Routes></BrowserRouter></Toasts></SessionProvider>
</QueryClientProvider></StrictMode>)
