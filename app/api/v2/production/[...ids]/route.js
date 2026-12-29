import pool from '../../../db'
import { Keyverify } from '../../../secretverify'
import {
    MAX_CATEGORIES, buildCatalog, buildMonth, categoryKey, cleanCategory, copyRows, daysBetween, pickColors,
    indexTags, parseMonth, plantCode, plantName, validColor,
} from '../calendar-logic'

// Production calendar: which tile categories each plant (ATL, VCL) makes on each date.
// Categories are a Size tag plus a Finish or Series tag from product_tags.
//
// GET  /api/v2/production/{pass}/month?userId=&month=YYYY-MM               both plants' schedule (any signed-in user)
// GET  /api/v2/production/{pass}/catalog?userId=&plant=ATL                  sizes, finishes and series on that plant's products (editors)
// POST /api/v2/production/{pass}/assign { userId, plant, from, to, mode, categories: [{ sizeTagId, styleTagId }] }
//        mode: add | remove | clear (clear ignores categories)
// POST /api/v2/production/{pass}/color  { userId, plant, sizeTagId, styleTagId, color: '#RRGGBB' }
// POST /api/v2/production/{pass}/copy   { userId, plant, fromMonth, toMonth }   only into a month with no entries
//
// Editors are the roles that manage orders on the website: SuperAdmin and StockAdmin.

export const dynamic = 'force-dynamic'

const EDITOR_ROLES = ['superadmin', 'stockadmin']
const CATALOG_TTL_MS = 5 * 60 * 1000
let catalogCache = { at: 0, products: null }

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
const error = (message, status) => json({ error: message }, status)

// The role always comes from the database, never from the caller.
async function getActor(db, userId) {
    if (typeof userId !== 'string' || !userId) return null
    const [rows] = await db.execute('SELECT id, role FROM user WHERE id = ? AND isActive = 1', [userId])
    if (rows.length !== 1) return null
    return { id: String(rows[0].id), canEdit: EDITOR_ROLES.includes(String(rows[0].role || '').toLowerCase()) }
}

async function loadTags(db) {
    const [rows] = await db.execute('SELECT tagId, name, type FROM product_tags')
    return indexTags(rows)
}

async function loadColors(db, plant) {
    const [rows] = await db.execute('SELECT size_tag_id, style_tag_id, color FROM production_category_colors WHERE plant = ?', [plant])
    return new Map(rows.map(row => [categoryKey(row.size_tag_id, row.style_tag_id), row.color]))
}

async function loadProducts(db) {
    if (catalogCache.products && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.products
    const [rows] = await db.execute('SELECT designType, tags FROM products')
    catalogCache = { at: Date.now(), products: rows }
    return rows
}

export async function GET(request, { params }) {
    if (!(await Keyverify(params.ids[0]))) return error('Unauthorized', 401)
    const query = new URL(request.url).searchParams
    let db
    try {
        db = await pool.getConnection()
        const actor = await getActor(db, query.get('userId'))
        if (!actor) return error('Please sign in again to see the production calendar', 403)

        if (params.ids[1] === 'month') {
            const month = parseMonth(query.get('month'))
            if (!month) return error('Invalid month', 400)
            const tags = await loadTags(db)
            const [rows] = await db.execute(
                `SELECT plant, DATE_FORMAT(day, '%Y-%m-%d') AS day, size_tag_id, style_tag_id
                 FROM production_schedule WHERE day BETWEEN ? AND ? ORDER BY day, id`, [month.first, month.last])
            const plants = {}
            for (const code of [1, 2]) {
                plants[plantName(code)] = buildMonth(rows.filter(row => Number(row.plant) === code), tags, await loadColors(db, code))
            }
            return json({ month: query.get('month'), canEdit: actor.canEdit, plants })
        }

        if (params.ids[1] === 'catalog') {
            if (!actor.canEdit) return error('Only order managers can edit the production calendar', 403)
            const plant = plantCode(query.get('plant'))
            if (!plant) return error('Plant must be ATL or VCL', 400)
            const [tags, products, colors] = [await loadTags(db), await loadProducts(db), await loadColors(db, plant)]
            return json(buildCatalog(products, tags, plant, colors))
        }

        return error('Not found', 404)
    } catch (err) {
        console.error('Production calendar read failed', err.code || err.name)
        return error('The production calendar is temporarily unavailable', 500)
    } finally {
        db?.release()
    }
}

export async function POST(request, { params }) {
    if (!(await Keyverify(params.ids[0]))) return error('Unauthorized', 401)
    const action = params.ids[1]
    if (!['assign', 'color', 'copy'].includes(action)) return error('Not found', 404)

    let body
    try { body = await request.json() } catch { return error('Invalid request', 400) }
    const plant = plantCode(body?.plant)
    if (!plant) return error('Plant must be ATL or VCL', 400)

    let db
    try {
        db = await pool.getConnection()
        const actor = await getActor(db, body.userId)
        if (!actor?.canEdit) return error('Only order managers can edit the production calendar', 403)

        if (action === 'assign') {
            const days = daysBetween(body.from, body.to)
            if (!days) return error('Choose up to 62 days, with the end on or after the start', 400)
            const mode = body.mode
            if (!['add', 'remove', 'clear'].includes(mode)) return error('Invalid request', 400)

            if (mode === 'clear') {
                const [result] = await db.execute('DELETE FROM production_schedule WHERE plant = ? AND day BETWEEN ? AND ?', [plant, days[0], days.at(-1)])
                return json({ changed: result.affectedRows })
            }

            const input = Array.isArray(body.categories) ? body.categories : []
            if (!input.length || input.length > MAX_CATEGORIES) return error('Choose at least one category', 400)
            const tags = await loadTags(db)
            const categories = input.map(item => cleanCategory(tags, item))
            if (categories.some(item => !item)) return error('One or more categories are no longer available', 400)
            const unique = [...new Map(categories.map(c => [categoryKey(c.sizeTagId, c.styleTagId), c])).values()]

            if (mode === 'remove') {
                const pairs = unique.map(() => '(size_tag_id = ? AND style_tag_id = ?)').join(' OR ')
                const [result] = await db.execute(
                    `DELETE FROM production_schedule WHERE plant = ? AND day BETWEEN ? AND ? AND (${pairs})`,
                    [plant, days[0], days.at(-1), ...unique.flatMap(c => [c.sizeTagId, c.styleTagId])])
                return json({ changed: result.affectedRows })
            }

            const values = days.flatMap(day => unique.map(c => [plant, day, c.sizeTagId, c.styleTagId, actor.id]))
            const [result] = await db.execute(
                `INSERT IGNORE INTO production_schedule (plant, day, size_tag_id, style_tag_id, created_by) VALUES ${values.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
                values.flat())

            // A category keeps the color it gets the first time it is scheduled.
            const colors = await loadColors(db, plant)
            const fresh = unique.filter(c => !colors.has(categoryKey(c.sizeTagId, c.styleTagId)))
            if (fresh.length) {
                const picked = pickColors(colors.values(), fresh.length)
                await db.execute(
                    `INSERT IGNORE INTO production_category_colors (plant, size_tag_id, style_tag_id, color, updated_by) VALUES ${fresh.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
                    fresh.flatMap((c, i) => [plant, c.sizeTagId, c.styleTagId, picked[i], actor.id]))
            }
            return json({ changed: result.affectedRows })
        }

        if (action === 'color') {
            const color = validColor(body.color)
            if (!color) return error('Choose a color', 400)
            const category = cleanCategory(await loadTags(db), body)
            if (!category) return error('This category is no longer available', 400)
            await db.execute(
                `INSERT INTO production_category_colors (plant, size_tag_id, style_tag_id, color, updated_by) VALUES (?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE color = VALUES(color), updated_by = VALUES(updated_by)`,
                [plant, category.sizeTagId, category.styleTagId, color, actor.id])
            return json({ color })
        }

        // copy
        const from = parseMonth(body.fromMonth), to = parseMonth(body.toMonth)
        if (!from || !to || from.first === to.first) return error('Choose two different months', 400)
        await db.beginTransaction()
        const [existing] = await db.execute(
            'SELECT COUNT(*) AS count FROM production_schedule WHERE plant = ? AND day BETWEEN ? AND ? FOR UPDATE', [plant, to.first, to.last])
        if (Number(existing[0].count) > 0) {
            await db.rollback()
            return error('This month already has a schedule. Clear it first to copy another month.', 409)
        }
        const [rows] = await db.execute(
            `SELECT DATE_FORMAT(day, '%Y-%m-%d') AS day, size_tag_id, style_tag_id FROM production_schedule
             WHERE plant = ? AND day BETWEEN ? AND ?`, [plant, from.first, from.last])
        const copied = copyRows(rows, to)
        if (!copied.length) {
            await db.rollback()
            return error('There is nothing to copy from that month', 400)
        }
        await db.execute(
            `INSERT IGNORE INTO production_schedule (plant, day, size_tag_id, style_tag_id, created_by) VALUES ${copied.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
            copied.flatMap(row => [plant, row.day, row.sizeTagId, row.styleTagId, actor.id]))
        await db.commit()
        return json({ changed: copied.length })
    } catch (err) {
        await db?.rollback().catch(() => {})
        console.error('Production calendar write failed', err.code || err.name)
        return error('The production calendar is temporarily unavailable', 500)
    } finally {
        db?.release()
    }
}
