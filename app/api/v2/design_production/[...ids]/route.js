import pool from '../../../db'
import { Keyverify } from '../../../secretverify'
import { canChangeProduction, readStatusRequest } from '../status-logic'

// Marks designs "Stop production" or back to "In production".
// A stopped design takes premium orders only up to the available stock in the app.
//
// POST /api/v2/design_production/{pass}/status { userId, designs: ['D1', ...], stopped: true|false }
//   -> { updated, stopped }   (SuperAdmin and StockAdmin only)

export const dynamic = 'force-dynamic'

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
const error = (message, status) => json({ error: message }, status)

export async function POST(request, { params }) {
    if (!(await Keyverify(params.ids[0]))) return error('Unauthorized', 401)
    if (params.ids[1] !== 'status') return error('Not found', 404)

    let body
    try {
        body = await request.json()
    } catch {
        return error('Invalid request', 400)
    }
    const input = readStatusRequest(body)
    if (input.error) return error(input.error, 400)

    let db
    try {
        db = await pool.getConnection()
        // The role always comes from the database, never from the caller.
        const [actors] = await db.execute('SELECT id, role FROM user WHERE id = ? AND isActive = 1', [input.userId])
        if (actors.length !== 1 || !canChangeProduction(actors[0].role)) {
            return error('Only SuperAdmin and StockAdmin can change production status', 403)
        }
        const [result] = await db.query(
            `UPDATE products
             SET productionStopped = ?, productionStoppedOn = ?, productionStoppedBy = ?
             WHERE design IN (?)`,
            input.stopped
                ? [1, new Date(), String(actors[0].id), input.designs]
                : [0, null, null, input.designs]
        )
        return json({ updated: result.affectedRows, stopped: input.stopped })
    } catch (err) {
        console.error('design_production status', err)
        return error('Could not update production status. Try again.', 500)
    } finally {
        db?.release()
    }
}
