'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Biscuits from 'universal-cookie'
import dayjs from 'dayjs'
import { ArrowLeft, MessageSquare, Search, Send } from 'lucide-react'

const POLL_MS = 5000

async function api(path, userId, { query, body } = {}) {
  const base = `/api/v2/support/${encodeURIComponent(process.env.NEXT_PUBLIC_API_PASS)}/${path}`
  const response = body
    ? await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, userId }) })
    : await fetch(`${base}?${new URLSearchParams({ ...query, userId })}`, { cache: 'no-store' })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'Unable to connect. Please try again.')
  return result
}

function merge(current, incoming) {
  const byId = new Map([...current, ...incoming].map(item => [String(item.id), item]))
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id))
}

function dayLabel(value) {
  const day = dayjs(value)
  if (day.isSame(dayjs(), 'day')) return 'Today'
  if (day.isSame(dayjs().subtract(1, 'day'), 'day')) return 'Yesterday'
  return day.format('D MMM YYYY')
}

const listTime = value => dayjs(value).isSame(dayjs(), 'day') ? dayjs(value).format('h:mm A') : dayLabel(value)

export default function SupportPage() {
  const [user, setUser] = useState(null)
  const [checked, setChecked] = useState(false)
  const [conversations, setConversations] = useState(null)
  const [selected, setSelected] = useState(null)
  const [search, setSearch] = useState('')
  const [needsReplyOnly, setNeedsReplyOnly] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    try {
      const parsed = JSON.parse(decodeURIComponent(new Biscuits().get('sc_user_detail')))
      if (['marketing', 'superadmin'].includes(String(parsed.role).toLowerCase())) setUser(parsed)
    } catch { /* the campus layout redirects signed-out users */ }
    setChecked(true)
  }, [])

  const refresh = useCallback(async () => {
    if (!user) return
    try {
      const result = await api('conversations', user.id)
      setConversations(result.data)
      setNotice('')
    } catch (err) { setNotice(err.message) }
  }, [user])

  useEffect(() => {
    refresh()
    const timer = setInterval(() => { if (!document.hidden) refresh() }, POLL_MS)
    return () => clearInterval(timer)
  }, [refresh])

  if (!checked) return null
  if (!user) return <main><div><h1 className="text-2xl font-semibold">Support</h1></div><p className="text-sm text-gray-600">Marketing or SuperAdmin access is required.</p></main>

  const term = search.trim().toLowerCase()
  const waiting = (conversations || []).filter(item => item.needs_reply).length
  const visible = (conversations || []).filter(item =>
    (!needsReplyOnly || item.needs_reply) &&
    (!term || [item.dealer_name, item.dealer_id, item.dealer_mobile].some(value => String(value || '').toLowerCase().includes(term))))

  return (
    <main className="flex min-h-0 w-full flex-1 flex-col pb-4">
      <div><h1 className="text-2xl font-semibold text-gray-900">Support</h1></div>
      {notice && <p role="alert" className="mb-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{notice}</p>}
      <div className="grid h-[calc(100svh-7rem)] min-h-[420px] grid-cols-1 overflow-hidden rounded-lg border md:grid-cols-[320px_1fr]">
        <aside className={`${selected ? 'hidden md:flex' : 'flex'} min-h-0 flex-col border-r bg-white`}>
          <div className="space-y-2 border-b p-3">
            <label className="flex items-center gap-2 rounded-full bg-gray-100 px-3 py-2">
              <Search size={16} className="text-gray-500" />
              <input aria-label="Search dealers" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search dealer, ID or mobile" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
            </label>
            <div className="flex gap-2 text-xs font-medium">
              {[[false, 'All'], [true, `Needs reply${waiting ? ` (${waiting})` : ''}`]].map(([value, label]) =>
                <button key={label} type="button" aria-pressed={needsReplyOnly === value} onClick={() => setNeedsReplyOnly(value)}
                  className={`rounded-full px-3 py-1 ${needsReplyOnly === value ? 'bg-emerald-700 text-white' : 'bg-gray-100 text-gray-700'}`}>{label}</button>)}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {conversations === null && !notice && <p className="p-4 text-sm text-gray-500">Loading conversations...</p>}
            {conversations !== null && !visible.length && <p className="p-4 text-sm text-gray-500">{conversations.length ? 'No matching conversations.' : 'No dealer has sent a message yet.'}</p>}
            {visible.map(item => (
              <button key={item.id} type="button" onClick={() => setSelected(item)}
                className={`block w-full border-b px-4 py-3 text-left hover:bg-gray-50 ${selected?.id === item.id ? 'bg-emerald-50' : ''}`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-gray-900">{item.dealer_name}</span>
                  <time className="shrink-0 text-xs text-gray-500">{listTime(item.last_message_at)}</time>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <span className={`min-w-0 flex-1 truncate text-sm ${item.unread ? 'font-semibold text-gray-900' : 'text-gray-500'}`}>{item.needs_reply ? '' : 'Marketing: '}{item.last_message}</span>
                  {item.unread > 0 && <span aria-label={`${item.unread} unread`} className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-xs font-semibold text-white">{item.unread > 99 ? '99+' : item.unread}</span>}
                  {item.needs_reply && !item.unread && <span role="img" aria-label="Needs reply" title="Needs reply" className="size-2.5 shrink-0 rounded-full border-2 border-emerald-600" />}
                </div>
              </button>
            ))}
          </div>
        </aside>
        {selected
          ? <Conversation key={selected.id} conversation={selected} user={user} onBack={() => setSelected(null)} onChanged={refresh} />
          : <div className="hidden flex-col items-center justify-center gap-2 bg-gray-50 text-gray-500 md:flex"><MessageSquare size={24} /><span className="text-sm">Select a conversation</span></div>}
      </div>
    </main>
  )
}

// Keyed by conversation, so a draft or a late response can never reach another dealer's chat.
function Conversation({ conversation, user, onBack, onChanged }) {
  const [messages, setMessages] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const pending = useRef(null)
  const scroller = useRef(null)
  const atBottom = useRef(true)
  const heightBeforeOlder = useRef(null)
  const firstLoad = useRef(true)
  const lastRead = useRef(0)

  const refresh = useCallback(async () => {
    try {
      const result = await api('messages', user.id, { query: { conversationId: conversation.id } })
      setMessages(current => merge(current, result.data))
      if (firstLoad.current) { firstLoad.current = false; setHasMore(result.hasMore) }
      setLoaded(true)
      setNotice('')
      const latest = Number(result.data.at(-1)?.id || 0)
      if (latest > lastRead.current) {
        // The badge is not worth an error message; the next refresh tries again.
        await api('read', user.id, { body: { conversationId: conversation.id, lastMessageId: latest } })
          .then(() => { lastRead.current = latest; return onChanged() }).catch(() => {})
      }
    } catch (err) { setNotice(err.message) }
  }, [conversation.id, user.id, onChanged])

  useEffect(() => {
    refresh()
    const timer = setInterval(() => { if (!document.hidden) refresh() }, POLL_MS)
    return () => clearInterval(timer)
  }, [refresh])

  // Follow new messages only when already at the bottom; keep the reading position when older ones load.
  useLayoutEffect(() => {
    const element = scroller.current
    if (heightBeforeOlder.current !== null) {
      element.scrollTop += element.scrollHeight - heightBeforeOlder.current
      heightBeforeOlder.current = null
    } else if (atBottom.current) element.scrollTop = element.scrollHeight
  }, [messages])

  async function loadOlder() {
    setLoadingOlder(true)
    try {
      const result = await api('messages', user.id, { query: { conversationId: conversation.id, before: messages[0].id } })
      heightBeforeOlder.current = scroller.current?.scrollHeight ?? null
      setMessages(current => merge(current, result.data))
      setHasMore(result.hasMore)
    } catch (err) { setNotice(err.message) } finally { setLoadingOlder(false) }
  }

  async function send(event) {
    event?.preventDefault()
    const value = text.trim()
    if (!value || busy) return
    // Reuse the identifier when retrying the same text, so it is never saved twice.
    if (pending.current?.text !== value) pending.current = { text: value, id: crypto.randomUUID() }
    setBusy(true)
    setNotice('')
    try {
      await api('messages', user.id, { body: { message: value, conversationId: conversation.id, clientMessageId: pending.current.id } })
      pending.current = null
      setText('')
      atBottom.current = true
      await Promise.all([refresh(), onChanged()])
    } catch (err) { setNotice(err.message) } finally { setBusy(false) }
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-col">
      <header className="flex items-center gap-3 border-b bg-white px-4 py-3">
        <button type="button" onClick={onBack} aria-label="Back to conversations" className="md:hidden"><ArrowLeft size={20} /></button>
        <div className="min-w-0">
          <div className="truncate font-semibold text-gray-900">{conversation.dealer_name}</div>
          <div className="text-xs text-gray-500">{[conversation.dealer_id, conversation.dealer_mobile].filter(Boolean).join(' · ')}</div>
        </div>
      </header>
      <div ref={scroller} onScroll={e => { const t = e.currentTarget; atBottom.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60 }}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[#efeae2] p-4">
        {!loaded && !notice && <p className="text-center text-sm text-gray-600">Loading messages...</p>}
        {hasMore && <div className="text-center"><button type="button" onClick={loadOlder} disabled={loadingOlder} className="rounded-full bg-white px-3 py-1 text-xs font-medium text-emerald-800 shadow-sm disabled:opacity-50">{loadingOlder ? 'Loading...' : 'Load earlier messages'}</button></div>}
        {messages.map((item, index) => {
          const newDay = index === 0 || !dayjs(item.created_at).isSame(messages[index - 1].created_at, 'day')
          return (
            <div key={item.id} className="space-y-2">
              {newDay && <div className="text-center"><span className="rounded-md bg-white px-3 py-1 text-xs text-gray-600 shadow-sm">{dayLabel(item.created_at)}</span></div>}
              <div className={`flex ${item.from_dealer ? 'justify-start' : 'justify-end'}`}>
                <div className={`max-w-[75%] rounded-lg px-3 py-2 text-sm text-gray-900 shadow-sm ${item.from_dealer ? 'rounded-tl-none bg-white' : 'rounded-tr-none bg-[#d9fdd3]'}`}>
                  {!item.from_dealer && <div className="text-xs font-semibold text-emerald-800">{String(item.sender_id) === String(user.id) ? 'You' : item.sender_name || 'Marketing'}</div>}
                  <p className="whitespace-pre-wrap break-words">{item.message}</p>
                  <time className="mt-0.5 block text-right text-[11px] text-gray-500">{dayjs(item.created_at).format('h:mm A')}</time>
                </div>
              </div>
            </div>
          )
        })}
      </div>
      {notice && <p role="alert" className="border-t border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">{notice}</p>}
      <form onSubmit={send} className="flex items-end gap-2 border-t bg-white p-3">
        <textarea aria-label="Message" value={text} onChange={e => setText(e.target.value)} maxLength={4000} rows={2} placeholder="Write a reply"
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }}
          className="min-w-0 flex-1 resize-none rounded-2xl border px-4 py-2 text-sm" />
        <button type="submit" disabled={busy || !text.trim()} aria-label="Send reply" title="Send reply" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-white disabled:opacity-50"><Send size={18} /></button>
      </form>
    </section>
  )
}
