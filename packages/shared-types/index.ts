export type Role = 'owner' | 'admin' | 'agent'
export type Visibility = 'draft' | 'public' | 'private' | 'suspended' | 'archived'
export type User = {
  id: string
  name: string
  email: string
  platform_role?: string
  phone?: string
  avatar_url?: string
  bio?: string
  default_mode?: 'customer' | 'business'
  email_verified?: boolean
}
export type Session = { access_token: string; refresh_token?: string; user: User }
export type BusinessChannels = { chat: boolean; tickets: boolean; calls: boolean; ai: boolean }
export type Workspace = {
  id: string
  code: string
  name: string
  role: Role
  description: string
  accent: string
  logo_url: string
  category?: string
  email?: string
  phone?: string
  website_url?: string
  visibility?: Visibility
  verified?: boolean
  support_hours?: string
  channels?: BusinessChannels
}
export type PublicBusinessCard = {
  id: string
  code: string
  name: string
  category: string
  description: string
  logo_url: string
  accent: string
  email: string
  phone: string
  website_url: string
  support_hours: string
  verified: boolean
  channels: BusinessChannels
}
export const businessCategories = [
  'General',
  'E-commerce & Retail',
  'SaaS & Technology',
  'Financial Services',
  'Healthcare & Wellness',
  'Education',
  'Logistics & Delivery',
  'Hospitality & Travel',
  'Professional Services',
  'Other',
] as const
export const statuses = [
  'open',
  'assigned',
  'in_progress',
  'waiting_for_customer',
  'confirm_resolution',
  'confirm_closure',
  'awaiting_business',
  'escalated',
  'resolved',
  'closed',
  'reopened',
] as const
export const priorities = ['low', 'medium', 'high', 'urgent'] as const
export const callStatuses = [
  'requested',
  'accepted',
  'scheduled',
  'in_progress',
  'completed',
  'declined',
  'cancelled',
  'missed',
] as const
export const categories = [
  'General Inquiry',
  'Product Issue',
  'Payment and Billing',
  'Shipping and Delivery',
  'Return and Refund',
  'Technical Support',
  'Complaint',
  'Other',
] as const
export type Status = typeof statuses[number]
export type Priority = typeof priorities[number]
export type CallStatus = typeof callStatuses[number]
export type Ticket = {
  id: string
  reference?: string
  title: string
  description: string
  conversation_id: string
  customer_user_id?: string | null
  category: string
  status: Status
  priority: Priority
  assignee_id: string | null
  satisfaction_rating?: number | null
  satisfaction_comment?: string
  created_at: string
  updated_at: string
  business_name?: string
  business_code?: string
}
export type TicketActivity = { id: string; kind: string; body: string; created_at: string; actor?: string }
export type TicketDetail = Ticket & { customer: Conversation; activity: TicketActivity[] }
export type CustomerTicketDetail = Ticket & {
  business: PublicBusinessCard | null
  messages: Message[]
  activity: TicketActivity[]
}
export type Conversation = {
  id: string
  customer_user_id?: string | null
  customer_name: string
  customer_email: string
  channel?: string
  subject?: string
  mode: 'ai' | 'human'
  outcome: string
  unread: boolean
  updated_at: string
}
export type Source = { document: string; page: number | null }
export type Message = {
  id: string
  role: 'customer' | 'assistant' | 'human' | 'system'
  body: string
  sources: Source[]
  attachment_name: string | null
  created_at: string
}
export type ConversationDetail = Conversation & { messages: Message[] }
export type CustomerConversationSummary = {
  id: string
  tenant_id: string
  business_name: string
  business_code: string
  business_accent: string
  channel: string
  subject: string
  mode: 'ai' | 'human'
  outcome: string
  updated_at: string
  created_at: string
}
export type CustomerConversationDetail = {
  id: string
  tenant_id: string
  business: PublicBusinessCard | null
  mode: 'ai' | 'human'
  outcome: string
  messages: Message[]
  tickets: Pick<Ticket, 'id' | 'reference' | 'title' | 'status'>[]
}
export type CallRequest = {
  id: string
  customer_user_id?: string | null
  customer_name: string
  customer_email: string
  customer_phone: string
  conversation_id: string | null
  ticket_id: string | null
  topic: string
  notes: string
  preferred_time: string
  scheduled_at: string | null
  meeting_url: string
  status: CallStatus
  assigned_agent_id: string | null
  resolution_notes: string
  created_at: string
  updated_at: string
  business_name?: string
  business_code?: string
}
export type CustomerRecord = {
  customer_key: string
  user_id: string | null
  name: string
  email: string
  phone: string
  avatar_url: string
  first_interaction_at: string
  last_interaction_at: string
  conversation_count: number
  ticket_count: number
  active_ticket_count: number
  call_count: number
}
export type CustomerCRMDetail = {
  customer: Pick<CustomerRecord, 'customer_key' | 'user_id' | 'name' | 'email' | 'phone' | 'avatar_url'>
  tickets: Ticket[]
  conversations: Conversation[]
  calls: CallRequest[]
  notes: { id: string; author_id: string; body: string; created_at: string }[]
}
export type CustomerOverview = {
  stats: {
    total_tickets: number
    open_tickets: number
    awaiting_response: number
    resolved_tickets: number
    conversations: number
    active_calls: number
    unread_notifications: number
  }
  recent_tickets: Ticket[]
  recent_conversations: {
    id: string
    tenant_id: string
    mode: 'ai' | 'human'
    outcome: string
    subject: string
    updated_at: string
    business_name?: string
    business_code?: string
    business_accent?: string
  }[]
  upcoming_calls: CallRequest[]
  contacted_businesses: PublicBusinessCard[]
}
export type CustomerPreferences = {
  email_notifications: boolean
  push_notifications: boolean
  preferred_contact_method: 'chat' | 'ticket' | 'call' | 'email'
}
export type Assistant = { name: string; welcome: string; behavior: string; fallback: string; suggestions: string[] }
export type PublicBusiness = PublicBusinessCard & Pick<Assistant, 'welcome' | 'suggestions'> & { assistant: string }
export type GuestSession = { token: string; id: string }
export type GuestHistory = {
  mode: 'ai' | 'human'
  messages: Message[]
  tickets: Pick<Ticket, 'id' | 'reference' | 'title' | 'status'>[]
}
export type Action = 'message' | 'create_ticket' | 'request_human' | 'update_ticket'
export type Answer = { body: string | null; sources?: Source[]; status: string; ticket_id?: string; ticket_ref?: string }
export type KnowledgeDocument = {
  id: string
  name: string
  kind: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  error: string
  file_size?: number
  storage_provider?: string
  updated_at: string
}
export type Hit = Source & { id: string; text: string; score: number }
export type Article = { title: string; content: string; kind: 'faq' | 'article' }
export type Member = User & { user_id: string; role: Role }
export type InvitationItem = {
  id: string
  email: string
  role: 'admin' | 'agent'
  code_hint: string
  expires_at: string
  accepted_at: string | null
  created_at: string
}
export type Alert = {
  id: string
  title: string
  kind: string
  resource_id: string
  link?: string
  business_name?: string
  read: boolean
  created_at: string
}
export type Overview = {
  conversations: number
  tickets: number
  statuses: Partial<Record<Status, number>>
  categories: Record<string, number>
  priorities: Record<string, number>
  documents: Record<string, number>
  outcomes: Record<string, number>
  ai_resolution_rate: number | null
  recent: Ticket[]
  customers?: number
  unassigned_tickets?: number
  active_conversations?: number
  pending_calls?: number
  avg_satisfaction?: number | null
}
export type Escalation = { id: string; reason: string; summary: string; resolved: boolean; ticket: Ticket }
export type Execution = {
  id: string
  route: string
  status: string
  created_at: string
  tools: { id: string; name: string; outcome: string }[]
}
export type AuditEntry = {
  id: string
  actor_id: string | null
  action: string
  target_type: string
  target_id: string
  summary: string
  created_at: string
}
export const ticketRef = (ticket: { id: string; reference?: string }) =>
  ticket.reference || `TKT-${ticket.id.slice(-4).toUpperCase()}`
export function needsTicketConfirmation(status: string) {
  return status === 'confirm_resolution' || status === 'confirm_closure'
}

export const label = (value: string) => value === 'confirm_resolution' ? 'Awaiting resolution confirmation'
  : value === 'confirm_closure' ? 'Awaiting closure confirmation'
    : value.replace(/_/g, ' ').replace(/^./, (character) => character.toUpperCase())
