'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Biscuits from 'universal-cookie'
import dayjs from 'dayjs'
import { CalendarDays, Check, ChevronLeft, ChevronRight, Copy, Eraser, Loader2, Minus, Plus, Search, X } from 'lucide-react'

const EDITOR_ROLES = ['superadmin', 'stockadmin']
const PLANTS = ['ATL', 'VCL']
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const PALETTE = [
  '#0F766E', '#2563EB', '#C2410C', '#7C3AED', '#BE185D', '#15803D', '#B45309', '#0369A1',
  '#9333EA', '#DC2626', '#4D7C0F', '#0E7490', '#A16207', '#4338CA', '#BE123C', '#475569',
]

async function api(path, userId, { query, body } = {}) {
  const base = `/api/v2/production/${encodeURIComponent(process.env.NEXT_PUBLIC_API_PASS)}/${path}`
  const response = body
    ? await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, userId }) })
    : await fetch(`${base}?${new URLSearchParams({ ...query, userId })}`, { cache: 'no-store' })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'Unable to connect. Please try again.')
  return result
}

// [1,2,3,9,10] → "1–3, 9–10"
function dayRanges(days) {
  const sorted = [...days].sort((a, b) => a - b), parts = []
  for (let i = 0; i < sorted.length; i++) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}`)
    i = j
  }
  return parts.join(', ')
}

function tint(hex, alpha) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

function ColorPicker({ value, onPick, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const close = event => { if (!ref.current?.contains(event.target)) onClose() }
    const escape = event => { if (event.key === 'Escape') onClose() }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', escape) }
  }, [onClose])
  return (
    <div ref={ref} role="dialog" aria-label="Choose a color" className="absolute left-0 top-9 z-20 grid w-52 grid-cols-8 gap-1.5 rounded-xl border bg-white p-3 shadow-xl">
      {PALETTE.map(color => (
        <button key={color} type="button" aria-label={`Color ${color}`} onClick={() => onPick(color)}
          className="flex size-5 items-center justify-center rounded-full ring-offset-2 hover:ring-2 hover:ring-gray-300" style={{ background: color }}>
          {color === value && <Check size={12} className="text-white" />}
        </button>
      ))}
    </div>
  )
}

export default function ProductionCalendarPage() {
  const [user, setUser] = useState(null)
  const [checked, setChecked] = useState(false)
  const [plant, setPlant] = useState('ATL')
  const [month, setMonth] = useState(() => dayjs().add(dayjs().date() > 20 ? 1 : 0, 'month').startOf('month'))
  const [schedule, setSchedule] = useState(null)
  const [catalogs, setCatalogs] = useState({})
  const [chosen, setChosen] = useState([])
  const [range, setRange] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [search, setSearch] = useState('')
  const [sizeFilter, setSizeFilter] = useState(0)
  const [picker, setPicker] = useState(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)

  useEffect(() => {
    try {
      const parsed = JSON.parse(decodeURIComponent(new Biscuits().get('sc_user_detail')))
      if (EDITOR_ROLES.includes(String(parsed.role).toLowerCase())) setUser(parsed)
    } catch { /* the campus layout redirects signed-out users */ }
    setChecked(true)
  }, [])

  const monthKey = month.format('YYYY-MM')

  const loadMonth = useCallback(async () => {
    if (!user) return
    try {
      setSchedule(await api('month', user.id, { query: { month: monthKey } }))
    } catch (err) { setNotice({ tone: 'error', text: err.message }) }
  }, [user, monthKey])

  const loadCatalog = useCallback(async (force = false) => {
    if (!user || (!force && catalogs[plant])) return
    try {
      const result = await api('catalog', user.id, { query: { plant } })
      setCatalogs(current => ({ ...current, [plant]: result }))
    } catch (err) { setNotice({ tone: 'error', text: err.message }) }
  }, [user, plant, catalogs])

  useEffect(() => { setSchedule(null); setRange(null); loadMonth() }, [loadMonth])
  useEffect(() => { loadCatalog() }, [loadCatalog])
  useEffect(() => { setChosen([]); setSizeFilter(0); setRange(null) }, [plant])
  useEffect(() => {
    const stop = () => setDragging(false)
    window.addEventListener('mouseup', stop)
    return () => window.removeEventListener('mouseup', stop)
  }, [])

  const catalog = catalogs[plant]
  const planned = schedule?.plants?.[plant]
  const byKey = useMemo(() => {
    const map = new Map()
    for (const c of planned?.categories || []) map.set(c.key, c)
    for (const c of catalog?.categories || []) map.set(c.key, { ...map.get(c.key), ...c, color: c.color || map.get(c.key)?.color || null })
    return map
  }, [planned, catalog])

  const days = useMemo(() => {
    const lead = (month.day() + 6) % 7
    const count = month.daysInMonth()
    return [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => month.date(i + 1))]
  }, [month])

  const selection = useMemo(() => {
    if (!range) return null
    const [a, b] = [range.start, range.end].sort((x, y) => x - y)
    return { from: a, to: b, count: b - a + 1 }
  }, [range])
  const inSelection = day => selection && day >= selection.from && day <= selection.to

  const term = search.trim().toLowerCase()
  const visible = (catalog?.categories || []).filter(c =>
    (!sizeFilter || c.sizeTagId === sizeFilter) && (!term || c.name.toLowerCase().includes(term)))

  const legend = useMemo(() => (planned?.categories || []).map(category => ({
    ...category,
    color: byKey.get(category.key)?.color || category.color,
    days: Object.entries(planned.days).filter(([, keys]) => keys.includes(category.key)).map(([day]) => Number(day.slice(8, 10))),
  })), [planned, byKey])

  async function run(label, action, success) {
    setBusy(label)
    setNotice(null)
    try {
      await action()
      await loadMonth()
      if (success) setNotice({ tone: 'ok', text: success })
    } catch (err) { setNotice({ tone: 'error', text: err.message }) }
    finally { setBusy('') }
  }

  const dayText = day => month.date(day).format('D MMM')
  const rangeBody = () => ({ plant, from: month.date(selection.from).format('YYYY-MM-DD'), to: month.date(selection.to).format('YYYY-MM-DD') })
  const rangeLabel = selection ? (selection.count === 1 ? dayText(selection.from) : `${dayText(selection.from)} – ${dayText(selection.to)}`) : ''
  const chosenCategories = chosen.map(key => byKey.get(key)).filter(Boolean)
  const asBody = list => list.map(c => ({ sizeTagId: c.sizeTagId, styleTagId: c.styleTagId }))

  const assign = mode => run(mode, () => api('assign', user.id, { body: { ...rangeBody(), mode, categories: asBody(chosenCategories) } }),
    mode === 'add' ? `Added to ${rangeLabel}` : mode === 'remove' ? `Removed from ${rangeLabel}` : `Cleared ${rangeLabel}`)
  const removeOne = (day, category) => run('chip', () => api('assign', user.id, {
    body: { plant, from: month.date(day).format('YYYY-MM-DD'), to: month.date(day).format('YYYY-MM-DD'), mode: 'remove', categories: asBody([category]) },
  }))
  const copyPrevious = () => {
    const previous = month.subtract(1, 'month')
    run('copy', () => api('copy', user.id, { body: { plant, fromMonth: previous.format('YYYY-MM'), toMonth: monthKey } }),
      `Copied ${previous.format('MMMM')} into ${month.format('MMMM')}`)
  }
  const setColor = (category, color) => {
    setPicker(null)
    run('color', async () => {
      await api('color', user.id, { body: { plant, sizeTagId: category.sizeTagId, styleTagId: category.styleTagId, color } })
      await loadCatalog(true)
    })
  }

  if (!checked) return null
  if (!user) return <main><h1 className="text-2xl font-semibold">Production calendar</h1><p className="text-sm text-gray-600">SuperAdmin or StockAdmin access is required.</p></main>

  const monthEmpty = planned && !planned.categories.length
  const today = dayjs()

  return (
    <main className="flex w-full flex-1 flex-col gap-4 pb-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Production calendar</h1>
          <p className="text-sm text-gray-500">Plan what each plant makes. The app shows this to everyone signed in.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Plant" className="flex rounded-full bg-gray-100 p-1">
            {PLANTS.map(name => (
              <button key={name} role="tab" aria-selected={plant === name} type="button" onClick={() => setPlant(name)}
                className={`rounded-full px-4 py-1.5 text-sm font-semibold transition ${plant === name ? 'bg-emerald-700 text-white shadow' : 'text-gray-600 hover:text-gray-900'}`}>{name}</button>
            ))}
          </div>
          <div className="flex items-center rounded-full border bg-white">
            <button type="button" aria-label="Previous month" onClick={() => setMonth(m => m.subtract(1, 'month'))} className="rounded-l-full p-2 hover:bg-gray-50"><ChevronLeft size={18} /></button>
            <span className="min-w-36 text-center text-sm font-semibold text-gray-900">{month.format('MMMM YYYY')}</span>
            <button type="button" aria-label="Next month" onClick={() => setMonth(m => m.add(1, 'month'))} className="rounded-r-full p-2 hover:bg-gray-50"><ChevronRight size={18} /></button>
          </div>
        </div>
      </div>

      {notice && (
        <p role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between rounded-lg border p-3 text-sm ${notice.tone === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={16} /></button>
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
        <aside className="flex max-h-[calc(100svh-10rem)] min-h-[420px] flex-col rounded-2xl border bg-white">
          <div className="space-y-3 border-b p-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-gray-900">{plant} categories</h2>
              {chosen.length > 0 && <button type="button" onClick={() => setChosen([])} className="text-xs font-medium text-emerald-700">Clear ({chosen.length})</button>}
            </div>
            <label className="flex items-center gap-2 rounded-full bg-gray-100 px-3 py-2">
              <Search size={16} className="text-gray-500" />
              <input aria-label="Search categories" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search size, finish or series" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
            </label>
            {catalog && (
              <div className="flex flex-wrap gap-1.5 text-xs font-medium">
                {[{ id: 0, name: 'All sizes' }, ...catalog.sizes].map(size => (
                  <button key={size.id} type="button" aria-pressed={sizeFilter === size.id} onClick={() => setSizeFilter(size.id)}
                    className={`rounded-full px-2.5 py-1 ${sizeFilter === size.id ? 'bg-emerald-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>{size.name}</button>
                ))}
              </div>
            )}
          </div>
          <ul className="flex-1 overflow-y-auto p-2" aria-label="Categories">
            {!catalog && <li className="flex items-center gap-2 p-4 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" />Loading categories…</li>}
            {catalog && !visible.length && <li className="p-4 text-sm text-gray-500">No categories match.</li>}
            {visible.map(category => {
              const selected = chosen.includes(category.key)
              return (
                <li key={category.key} className="relative">
                  <div className={`flex items-center gap-3 rounded-xl px-2 py-2 ${selected ? 'bg-emerald-50' : 'hover:bg-gray-50'}`}>
                    <button type="button" aria-label={`Color for ${category.name}`} onClick={() => setPicker(picker === category.key ? null : category.key)}
                      className={`size-6 shrink-0 rounded-lg ${category.color ? "ring-1 ring-black/5" : "border-2 border-dashed border-gray-300"}`} style={{ background: category.color || "transparent" }}
                      title={category.color ? "Change color" : "Gets a color when first scheduled"} />
                    <button type="button" aria-pressed={selected} onClick={() => setChosen(list => selected ? list.filter(k => k !== category.key) : [...list, category.key])}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-gray-900">{category.name}</span>
                        <span className="text-xs text-gray-500">{category.products} {category.products === 1 ? "design" : "designs"}</span>
                      </span>
                      <span className={`flex size-5 shrink-0 items-center justify-center rounded-md border ${selected ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-gray-300'}`}>
                        {selected && <Check size={14} />}
                      </span>
                    </button>
                  </div>
                  {picker === category.key && <ColorPicker value={category.color} onPick={color => setColor(category, color)} onClose={() => setPicker(null)} />}
                </li>
              )
            })}
          </ul>
        </aside>

        <section className="flex min-w-0 flex-col gap-4">
          <div className="flex min-h-14 flex-wrap items-center gap-2 rounded-2xl border bg-white p-3">
            {selection ? (
              <>
                <span className="mr-auto text-sm"><span className="font-semibold text-gray-900">{rangeLabel}</span>
                  <span className="text-gray-500"> · {selection.count} {selection.count === 1 ? 'day' : 'days'}{chosen.length ? ` · ${chosen.length} selected` : ' · pick categories on the left'}</span></span>
                <button type="button" disabled={!chosen.length || !!busy} onClick={() => assign('add')}
                  className="inline-flex items-center gap-1.5 rounded-full bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">
                  {busy === 'add' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}Add</button>
                <button type="button" disabled={!chosen.length || !!busy} onClick={() => assign('remove')}
                  className="inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium text-gray-700 disabled:opacity-40">
                  {busy === 'remove' ? <Loader2 size={16} className="animate-spin" /> : <Minus size={16} />}Remove</button>
                <button type="button" disabled={!!busy} onClick={() => { if (window.confirm(`Remove every category from ${rangeLabel}?`)) assign('clear') }}
                  className="inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium text-red-700 disabled:opacity-40">
                  {busy === 'clear' ? <Loader2 size={16} className="animate-spin" /> : <Eraser size={16} />}Clear days</button>
                <button type="button" aria-label="Clear selection" onClick={() => setRange(null)} className="rounded-full p-2 text-gray-500 hover:bg-gray-100"><X size={16} /></button>
              </>
            ) : (
              <>
                <span className="mr-auto flex items-center gap-2 text-sm text-gray-500"><CalendarDays size={16} />Click a date, or drag across dates, then add the categories you picked.</span>
                {monthEmpty && (
                  <button type="button" disabled={!!busy} onClick={copyPrevious}
                    className="inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-sm font-medium text-gray-700 disabled:opacity-40">
                    {busy === 'copy' ? <Loader2 size={16} className="animate-spin" /> : <Copy size={16} />}Copy {month.subtract(1, 'month').format('MMMM')}</button>
                )}
              </>
            )}
          </div>

          <div className="overflow-hidden rounded-2xl border bg-white select-none">
            <div className="grid grid-cols-7 border-b bg-gray-50 text-center text-xs font-semibold uppercase tracking-wide text-gray-500">
              {WEEKDAYS.map(day => <div key={day} className="py-2">{day}</div>)}
            </div>
            <div className={`grid grid-cols-7 ${!schedule ? 'opacity-50' : ''}`}>
              {days.map((date, index) => {
                if (!date) return <div key={`blank-${index}`} className="min-h-28 border-b border-r bg-gray-50/60" />
                const day = date.date(), key = date.format('YYYY-MM-DD')
                const keys = planned?.days?.[key] || []
                const selected = inSelection(day), isToday = date.isSame(today, 'day')
                return (
                  <div key={key} role="button" tabIndex={0} aria-pressed={!!selected} aria-label={`${date.format('D MMMM')}, ${keys.length} categories`}
                    onMouseDown={event => {
                      if (event.button !== 0 || event.target.closest('[data-chip]')) return
                      setRange(event.shiftKey && range ? { ...range, end: day } : { start: day, end: day })
                      setDragging(true)
                    }}
                    onMouseEnter={() => { if (dragging) setRange(r => r && { ...r, end: day }) }}
                    onKeyDown={event => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      setRange(event.shiftKey && range ? { ...range, end: day } : { start: day, end: day })
                    }}
                    className={`min-h-28 cursor-pointer border-b border-r p-1.5 outline-none transition focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-600 ${selected ? 'bg-emerald-50' : 'hover:bg-gray-50'} ${index % 7 >= 5 ? 'bg-gray-50/40' : ''}`}>
                    <div className="mb-1 flex items-center justify-between">
                      <span className={`flex size-6 items-center justify-center rounded-full text-xs font-semibold ${isToday ? 'bg-emerald-700 text-white' : selected ? 'text-emerald-800' : 'text-gray-700'}`}>{day}</span>
                    </div>
                    <div className="space-y-1">
                      {keys.map(categoryKey => {
                        const category = byKey.get(categoryKey)
                        if (!category) return null
                        return (
                          <span key={categoryKey} data-chip className="group flex items-center gap-1 rounded-md py-0.5 pl-1.5 pr-0.5 text-[11px] font-medium leading-tight"
                            style={{ background: tint(category.color, 0.12), color: category.color, borderLeft: `3px solid ${category.color}` }}>
                            <span className="min-w-0 flex-1 truncate" title={category.name}>{category.name}</span>
                            <button type="button" aria-label={`Remove ${category.name} from ${date.format('D MMM')}`} disabled={!!busy}
                              onClick={() => removeOne(day, category)} className="rounded p-0.5 opacity-0 hover:bg-white/70 focus:opacity-100 group-hover:opacity-100"><X size={11} /></button>
                          </span>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="rounded-2xl border bg-white p-4">
            <h2 className="mb-3 font-semibold text-gray-900">{plant} in {month.format('MMMM')}</h2>
            {!schedule && <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 size={16} className="animate-spin" />Loading…</p>}
            {monthEmpty && <p className="text-sm text-gray-500">Nothing planned yet. The app shows “Schedule not published yet” for this month.</p>}
            <ul className="flex flex-wrap gap-2">
              {legend.map(category => (
                <li key={category.key} className="flex items-center gap-2 rounded-full border py-1 pl-1.5 pr-3 text-sm">
                  <span className="size-4 rounded-full" style={{ background: category.color }} />
                  <span className="font-medium text-gray-900">{category.name}</span>
                  <span className="text-gray-500">{dayRanges(category.days)}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </main>
  )
}
