import pool from '../../../db'
import { Keyverify } from '../../../secretverify'
import { send_notification } from '../../../send_notification'

// Dealer <-> Marketing support chat. Each dealer has one conversation, shared by the whole Marketing team and SuperAdmins.
//
// GET  /api/v2/support/{pass}/conversations?userId=                          all conversations (Marketing, SuperAdmin)
// GET  /api/v2/support/{pass}/messages?userId=&conversationId=&before=       latest 50 messages, or the 50 before an id
// GET  /api/v2/support/{pass}/unread?userId=                                 number of unread replies (dealer)
// GET  /api/v2/support/{pass}/contact?userId=                                the marketing person shown to dealers
// POST /api/v2/support/{pass}/messages  { userId, conversationId, message, clientMessageId }
// POST /api/v2/support/{pass}/read      { userId, conversationId, lastMessageId }
//
// Read positions are kept per side: one for the dealer, one shared by Marketing and SuperAdmin.
//
// conversationId is only used for Marketing and SuperAdmin; a dealer always gets their own conversation.
// Times are stored in UTC and returned as ISO strings.

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 50
const MAX_LENGTH = 4000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const USER_JOIN = 'CONVERT(u.id USING utf8mb4) COLLATE utf8mb4_general_ci'
const ISO = "'%Y-%m-%dT%H:%i:%sZ'"

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
const error = (message, status) => json({ error: message }, status)

// The role always comes from the database, never from the caller.
async function getActor(db, userId) {
    if (typeof userId !== 'string' || !userId) return null
    const [rows] = await db.execute('SELECT id, role FROM user WHERE id = ? AND isActive = 1', [userId])
    if (rows.length !== 1) return null
    const role = String(rows[0].role || '').toLowerCase()
    if (!['dealer', 'marketing', 'superadmin'].includes(role)) return null
    return { id: String(rows[0].id), isDealer: role === 'dealer' }
}

async function findConversation(db, actor, requestedId) {
    if (!actor.isDealer && !/^\d+$/.test(String(requestedId ?? ''))) return null
    const [rows] = actor.isDealer
        ? await db.execute('SELECT id, dealer_id FROM support_conversations WHERE dealer_id = ?', [actor.id])
        : await db.execute('SELECT id, dealer_id FROM support_conversations WHERE id = ?', [String(requestedId)])
    return rows[0] || null
}

export async function GET(request, { params }) {
    if (!(await Keyverify(params.ids[0]))) return error('Unauthorized', 401)
    const query = new URL(request.url).searchParams
    let db
    try {
        db = await pool.getConnection()
        const actor = await getActor(db, query.get('userId'))
        if (!actor) return error('You do not have access to support messages', 403)

        if (params.ids[1] === 'conversations') {
            if (actor.isDealer) return error('You do not have access to support messages', 403)
            const [rows] = await db.execute(
                `SELECT c.id, c.dealer_id, COALESCE(u.name, c.dealer_id) AS dealer_name, u.mobile AS dealer_mobile,
                    m.message AS last_message, DATE_FORMAT(m.created_at, ${ISO}) AS last_message_at,
                    (m.sender_id = c.dealer_id) AS needs_reply,
                    (SELECT COUNT(*) FROM support_messages x WHERE x.conversation_id = c.id
                        AND x.id > c.marketing_read_id AND x.sender_id = c.dealer_id) AS unread
                 FROM support_conversations c
                 JOIN support_messages m ON m.id = (SELECT MAX(id) FROM support_messages WHERE conversation_id = c.id)
                 LEFT JOIN user u ON ${USER_JOIN} = c.dealer_id
                 ORDER BY m.id DESC`)
            return json({ data: rows.map((row) => ({ ...row, needs_reply: Boolean(row.needs_reply), unread: Number(row.unread) })) })
        }

        if (params.ids[1] === 'unread') {
            if (!actor.isDealer) return error('Not found', 404)
            const [rows] = await db.execute(
                `SELECT COUNT(*) AS unread FROM support_conversations c
                 JOIN support_messages m ON m.conversation_id = c.id AND m.id > c.dealer_read_id AND m.sender_id <> c.dealer_id
                 WHERE c.dealer_id = ?`, [actor.id])
            return json({ unread: Number(rows[0].unread) })
        }

        if (params.ids[1] === 'contact') {
            // The longest-serving active Marketing user is the dealers' contact; the photo is looked up by id.
            const [rows] = await db.execute(
                "SELECT id, name FROM user WHERE LOWER(role) = 'marketing' AND isActive = 1 ORDER BY id LIMIT 1")
            return json({ data: rows.length ? { id: String(rows[0].id), name: String(rows[0].name || '').trim() } : null })
        }

        if (params.ids[1] === 'messages') {
            const before = query.get('before')
            if (before && !/^\d+$/.test(before)) return error('Invalid cursor', 400)
            const conversation = await findConversation(db, actor, query.get('conversationId'))
            if (!conversation) return json({ data: [], hasMore: false })
            const [rows] = await db.execute(
                `SELECT m.id, m.sender_id, u.name AS sender_name, (m.sender_id = ?) AS from_dealer,
                    m.message, DATE_FORMAT(m.created_at, ${ISO}) AS created_at
                 FROM support_messages m LEFT JOIN user u ON ${USER_JOIN} = m.sender_id
                 WHERE m.conversation_id = ?${before ? ' AND m.id < ?' : ''}
                 ORDER BY m.id DESC LIMIT ${PAGE_SIZE + 1}`,
                [conversation.dealer_id, conversation.id, ...(before ? [before] : [])])
            return json({
                data: rows.slice(0, PAGE_SIZE).reverse().map((row) => ({ ...row, from_dealer: Boolean(row.from_dealer) })),
                hasMore: rows.length > PAGE_SIZE,
            })
        }
        return error('Not found', 404)
    } catch (err) {
        console.error('Support read failed', err.code || err.name)
        return error('Support is temporarily unavailable', 500)
    } finally {
        db?.release()
    }
}

async function markRead(body) {
    if (!/^\d{1,19}$/.test(String(body?.lastMessageId ?? ''))) return error('Invalid request', 400)
    let db
    try {
        db = await pool.getConnection()
        const actor = await getActor(db, body.userId)
        if (!actor) return error('You do not have access to support messages', 403)
        const conversation = await findConversation(db, actor, body.conversationId)
        if (!conversation) return error('Conversation not found', 404)
        // Only moves forward, and only to a message that belongs to this conversation.
        const column = actor.isDealer ? 'dealer_read_id' : 'marketing_read_id'
        await db.execute(
            `UPDATE support_conversations SET ${column} = ?, updated_at = updated_at
             WHERE id = ? AND ${column} < ? AND EXISTS (SELECT 1 FROM support_messages WHERE id = ? AND conversation_id = ?)`,
            [String(body.lastMessageId), conversation.id, String(body.lastMessageId), String(body.lastMessageId), conversation.id])
        return json({ ok: true })
    } catch (err) {
        console.error('Support read update failed', err.code || err.name)
        return error('Support is temporarily unavailable', 500)
    } finally {
        db?.release()
    }
}

export async function POST(request, { params }) {
    if (!(await Keyverify(params.ids[0]))) return error('Unauthorized', 401)
    if (!['messages', 'read'].includes(params.ids[1])) return error('Not found', 404)

    let body
    try { body = await request.json() } catch { return error('Invalid request', 400) }
    if (params.ids[1] === 'read') return markRead(body)
    const message = typeof body?.message === 'string' ? body.message.trim() : ''
    const clientMessageId = body?.clientMessageId
    if (!message || message.length > MAX_LENGTH || typeof clientMessageId !== 'string' || !UUID.test(clientMessageId)) {
        return error('Invalid message', 400)
    }

    let db
    let messageId
    let notifyDealer = null
    try {
        db = await pool.getConnection()
        const actor = await getActor(db, body.userId)
        if (!actor) return error('You do not have access to support messages', 403)

        await db.beginTransaction()
        if (actor.isDealer) {
            await db.execute('INSERT INTO support_conversations (dealer_id, created_at, updated_at) VALUES (?, UTC_TIMESTAMP(), UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE id = id', [actor.id])
        }
        const conversation = await findConversation(db, actor, body.conversationId)
        if (!conversation) {
            await db.rollback()
            return error('Conversation not found', 404)
        }

        // A retry of a message that was already saved must not create a second copy.
        const [existing] = await db.execute('SELECT id, conversation_id, message FROM support_messages WHERE sender_id = ? AND client_message_id = ?', [actor.id, clientMessageId])
        if (existing.length) {
            await db.rollback()
            const same = String(existing[0].conversation_id) === String(conversation.id) && existing[0].message === message
            return same ? json({ id: existing[0].id }) : error('Message identifier already used', 409)
        }

        const [result] = await db.execute('INSERT INTO support_messages (conversation_id, sender_id, client_message_id, message, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())', [conversation.id, actor.id, clientMessageId, message])
        await db.execute('UPDATE support_conversations SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [conversation.id])
        await db.commit()
        messageId = result.insertId
        if (!actor.isDealer) notifyDealer = conversation.dealer_id
    } catch (err) {
        await db?.rollback().catch(() => {})
        console.error('Support send failed', err.code || err.name)
        return error('Support is temporarily unavailable', 500)
    } finally {
        db?.release()
    }

    // send_notification handles its own failures, so a saved reply is never reported as failed.
    if (notifyDealer) await send_notification(`Marketing: ${message.slice(0, 200)}`, notifyDealer, 'Single', { type: 'support' })
    return json({ id: messageId }, 201)
}
