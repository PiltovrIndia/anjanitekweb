// Pure helpers for the production calendar, kept apart from the route so they can be tested without a database.

export const PLANTS = { ATL: 1, VCL: 2 }
export const SIZE_TYPE = 'size'
export const STYLE_TYPES = ['finish', 'series']
export const MAX_RANGE_DAYS = 62
export const MAX_CATEGORIES = 40

// Colors that stay readable as white text and as small bars on white.
export const PALETTE = [
    '#0F766E', '#2563EB', '#C2410C', '#7C3AED', '#BE185D', '#15803D', '#B45309', '#0369A1',
    '#9333EA', '#DC2626', '#4D7C0F', '#0E7490', '#A16207', '#4338CA', '#BE123C', '#475569',
]

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const COLOR = /^#[0-9a-f]{6}$/i

export function plantCode(value) {
    return PLANTS[String(value || '').toUpperCase()] || null
}

export function plantName(code) {
    return Number(code) === 1 ? 'ATL' : Number(code) === 2 ? 'VCL' : null
}

export function parseMonth(value) {
    const match = MONTH.exec(String(value || ''))
    if (!match) return null
    const year = Number(match[1]), month = Number(match[2])
    if (year < 2020 || year > 2100) return null
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const pad = n => String(n).padStart(2, '0')
    return { year, month, days, first: `${match[1]}-${match[2]}-01`, last: `${match[1]}-${match[2]}-${pad(days)}` }
}

export function parseDay(value) {
    const text = String(value || '')
    if (!DAY.test(text)) return null
    const date = new Date(`${text}T00:00:00Z`)
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text ? null : date
}

// Every date from `from` to `to`, both included, as YYYY-MM-DD. Null when invalid or too long.
export function daysBetween(from, to) {
    const start = parseDay(from), end = parseDay(to)
    if (!start || !end || end < start) return null
    const count = Math.round((end - start) / 86400000) + 1
    if (count > MAX_RANGE_DAYS) return null
    return Array.from({ length: count }, (_, i) => new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10))
}

export function categoryKey(sizeTagId, styleTagId) {
    return `${Number(sizeTagId) || 0}-${Number(styleTagId) || 0}`
}

export function defaultColor(sizeTagId, styleTagId) {
    // Same category, same color, without storing anything.
    let hash = 0
    for (const ch of categoryKey(sizeTagId, styleTagId)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
    return PALETTE[hash % PALETTE.length]
}

// Colors for categories scheduled for the first time: the palette colors this plant uses least,
// so the first 16 categories of a plant never share a color. `taken` holds colors already saved.
export function pickColors(taken, count) {
    const uses = new Map(PALETTE.map(color => [color, 0]))
    for (const color of taken) if (uses.has(String(color).toUpperCase())) uses.set(String(color).toUpperCase(), uses.get(String(color).toUpperCase()) + 1)
    const picked = []
    for (let i = 0; i < count; i++) {
        const color = PALETTE.reduce((best, c) => (uses.get(c) < uses.get(best) ? c : best), PALETTE[0])
        uses.set(color, uses.get(color) + 1)
        picked.push(color)
    }
    return picked
}

export function validColor(value) {
    return COLOR.test(String(value || '')) ? String(value).toUpperCase() : null
}

export function sizeLabel(name) {
    return String(name || '').trim().replace(/\s*mm$/i, '')
}

// Tag rows from product_tags, indexed by id, keeping only the types a category can use.
export function indexTags(rows) {
    const tags = new Map()
    for (const row of rows || []) {
        const type = String(row.type || '').trim().toLowerCase()
        if (type !== SIZE_TYPE && !STYLE_TYPES.includes(type)) continue
        tags.set(Number(row.tagId), { id: Number(row.tagId), name: String(row.name || '').trim(), type })
    }
    return tags
}

export function categoryName(tags, sizeTagId, styleTagId) {
    const size = tags.get(Number(sizeTagId)), style = tags.get(Number(styleTagId))
    const parts = [size ? sizeLabel(size.name) : null, style ? style.name : null].filter(Boolean)
    return parts.length ? parts.join(' ') : 'Removed category'
}

// A category the caller sent: a known size tag and/or a known finish or series tag, at least one of them.
export function cleanCategory(tags, input) {
    const sizeTagId = Number(input?.sizeTagId) || 0
    const styleTagId = Number(input?.styleTagId) || 0
    if (!sizeTagId && !styleTagId) return null
    if (sizeTagId && tags.get(sizeTagId)?.type !== SIZE_TYPE) return null
    if (styleTagId && !STYLE_TYPES.includes(tags.get(styleTagId)?.type)) return null
    return { sizeTagId, styleTagId }
}

// The sizes, finishes and series that appear on one plant's products, and which pairs exist.
export function buildCatalog(products, tags, plant, colors = new Map()) {
    const sizes = new Map(), styles = new Map(), pairs = new Map()
    const bump = (map, key, value) => { const item = map.get(key) || { ...value, products: 0 }; item.products += 1; map.set(key, item) }

    for (const product of products || []) {
        if (Number(product.designType) !== plant) continue
        const ids = [...new Set(String(product.tags || '').split(',').map(id => Number(id.trim())).filter(Boolean))]
        const productSizes = ids.filter(id => tags.get(id)?.type === SIZE_TYPE)
        const productStyles = ids.filter(id => STYLE_TYPES.includes(tags.get(id)?.type))
        for (const id of productSizes) bump(sizes, id, tags.get(id))
        for (const id of productStyles) bump(styles, id, tags.get(id))
        for (const size of productSizes) for (const style of productStyles) bump(pairs, categoryKey(size, style), { sizeTagId: size, styleTagId: style })
    }

    const describe = (sizeTagId, styleTagId, products) => {
        const key = categoryKey(sizeTagId, styleTagId)
        return { key, sizeTagId, styleTagId, name: categoryName(tags, sizeTagId, styleTagId), products,
            color: colors.get(key) || null }
    }
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })

    return {
        sizes: [...sizes.values()].map(s => ({ id: s.id, name: sizeLabel(s.name), products: s.products })).sort(byName),
        styles: [...styles.values()].map(s => ({ id: s.id, name: s.name, type: s.type, products: s.products })).sort(byName),
        categories: [
            ...[...sizes.values()].map(s => describe(s.id, 0, s.products)),
            ...[...pairs.values()].map(p => describe(p.sizeTagId, p.styleTagId, p.products)),
        ].sort(byName),
    }
}

// Schedule rows for one plant and month → the categories used and the keys on each day.
export function buildMonth(rows, tags, colors = new Map()) {
    const categories = new Map(), days = {}
    for (const row of rows || []) {
        const key = categoryKey(row.size_tag_id, row.style_tag_id)
        if (!categories.has(key)) {
            categories.set(key, {
                key, sizeTagId: Number(row.size_tag_id), styleTagId: Number(row.style_tag_id),
                name: categoryName(tags, row.size_tag_id, row.style_tag_id),
                color: colors.get(key) || defaultColor(row.size_tag_id, row.style_tag_id),
            })
        }
        const day = String(row.day).slice(0, 10)
        if (!(days[day] ||= []).includes(key)) days[day].push(key)
    }
    const list = [...categories.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    const order = new Map(list.map((c, i) => [c.key, i]))
    for (const keys of Object.values(days)) keys.sort((a, b) => order.get(a) - order.get(b))
    return { categories: list, days }
}

// Copying a month: day N goes to day N, dropping days the target month lacks.
export function copyRows(rows, target) {
    const out = []
    for (const row of rows || []) {
        const day = Number(String(row.day).slice(8, 10))
        if (day < 1 || day > target.days) continue
        out.push({ day: `${target.first.slice(0, 8)}${String(day).padStart(2, '0')}`, sizeTagId: Number(row.size_tag_id), styleTagId: Number(row.style_tag_id) })
    }
    return out
}
