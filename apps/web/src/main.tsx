import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { palettes, surface } from '@relaydesk/tokens'
import { SessionProvider } from './data'
import { GoogleCallback } from './google'
import { Auth, BusinessDirectory, BusinessPublicProfile, Landing, PublicChat } from './public'
import { Load, Toasts } from './ui'
import './style.css'

const CustomerPortal = lazy(() => import('./customer').then(module => ({ default: module.CustomerPortal })))
const Staff = lazy(() => import('./staff').then(module => ({ default: module.Staff })))
const CreateBusinessScreen = lazy(() => import('./staff').then(module => ({ default: module.CreateBusinessScreen })))
const JoinBusinessScreen = lazy(() => import('./staff').then(module => ({ default: module.JoinBusinessScreen })))

for (const [name, value] of Object.entries({ ...palettes.dark, ...surface })) {
  document.documentElement.style.setProperty(`--${name}`, typeof value === 'number' ? `${value}px` : value)
}
const query = new QueryClient({ defaultOptions: { queries: { staleTime: 1500, retry: false } } })

createRoot(document.querySelector('#root')!).render(
  <StrictMode>
    <QueryClientProvider client={query}>
      <SessionProvider>
        <Toasts>
          <BrowserRouter>
            <Suspense fallback={<main className="route-loading"><Load/></main>}>
              <Routes>
                <Route path="/" element={<Landing/>}/>
                <Route path="/features" element={<Landing features/>}/>
                <Route path="/businesses" element={<BusinessDirectory/>}/>
                <Route path="/businesses/:slug" element={<BusinessPublicProfile/>}/>
                {(['login', 'register', 'recover', 'reset', 'join'] as const).map(mode => (
                  <Route key={mode} path={mode} element={<Auth key={mode} mode={mode}/>}/>
                ))}
                <Route path="/chat/:code" element={<PublicChat/>}/>
                <Route path="/google/callback" element={<GoogleCallback/>}/>
                <Route path="/customer/*" element={<CustomerPortal/>}/>
                <Route path="/business/create" element={<CreateBusinessScreen/>}/>
                <Route path="/business/join" element={<JoinBusinessScreen/>}/>
                <Route path="/business/invitations/:token" element={<Auth key="invite-token" mode="join"/>}/>
                <Route path="/business/:slug/*" element={<Staff/>}/>
                <Route path="/app/*" element={<Staff/>}/>
                <Route path="*" element={<Navigate to="/" replace/>}/>
              </Routes>
            </Suspense>
          </BrowserRouter>
        </Toasts>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
)
