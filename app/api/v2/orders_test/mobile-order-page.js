// Mobile orders list, paged by whole orders (carts) instead of by ordered items.
//
// GET /api/v2/orders_test/{pass}/U0.19/{status}/{offset}/{role}/{userId}/{sortBy}
//     ?dealerId= | ?orderedById=   &fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD
//
// offset counts orders. A page is up to PAGE_SIZE orders, each with all of its
// items that match the filters, so an order is never split across two pages.
// The date range is on each item's createdOn only: an older item edited inside
// the range is not listed. An order's date is its earliest listed item's.
// The response matches U0 (status, data grouped by cart, filtersApplied) and adds
// hasMore and nextOffset.
//
// Who can see which orders is the same as U0, which older app versions still use
// and which is left unchanged.

export const PAGE_SIZE = 20

export const ORDER_STATUSES = ['All', 'Submitted', 'InReview', 'Approved', 'Modified', 'Cancelled', 'Rejected', 'OutOfStock', 'SaleOrder', 'Dispatched']
const SORTS = ['createdOn', 'approvedOn', 'modifiedOn']
const GLOBAL_ROLES = ['globaladmin', 'GlobalAdmin', 'superadmin', 'SuperAdmin']
const DAY = /^\d{4}-\d{2}-\d{2}$/

export function isGlobalRole(role) {
    return GLOBAL_ROLES.includes(role)
}

// The same role scope as U0, with every value passed as a parameter.
// relatedTo is the signed-in user's own user.relatedTo (only used for other roles).
export function orderScope(role, userId, relatedTo) {
    const like = `%${userId}%`
    if (role == 'dealer' || role == 'Dealer' || isGlobalRole(role)) {
        return {
            names: 'u_dealer.name AS orderedBy, u.name AS dealer,',
            joins: 'LEFT JOIN user u ON o.dealerId = u.id LEFT JOIN user u_dealer ON o.userId = u_dealer.id',
            where: isGlobalRole(role) ? '' : '(u.relatedTo LIKE ? OR u.id LIKE ?) AND',
            params: isGlobalRole(role) ? [] : [like, like],
        }
    }
    // Orders placed by the user, by anyone under them, or by anyone in their relatedTo list.
    const params = [like, like]
    let where = '((u.relatedTo LIKE ? OR u.id LIKE ?)'
    const related = relatedTo ? String(relatedTo).split(',') : []
    if (related.length > 0 && related[0] != '-') {
        where += ' OR (' + related.map(() => 'u.id LIKE ?').join(' OR ') + ' OR u.id LIKE ?)'
        params.push(...related.map((element) => `%${element}%`), like)
    }
    return {
        names: 'u.name AS orderedBy, u_dealer.name AS dealer,',
        joins: 'LEFT JOIN user u ON o.userId = u.id LEFT JOIN user u_dealer ON o.dealerId = u_dealer.id',
        where: where + ') AND',
        params,
    }
}

// Checks the request; returns { error } or the cleaned values.
export function readRequest(ids, searchParams) {
    const status = ids[2]
    const offset = String(ids[3] ?? '')
    const role = String(ids[4] ?? '')
    const userId = String(ids[5] ?? '')
    const sortBy = ids[6] || 'createdOn'
    const orderedById = (searchParams.get('orderedById') || '').trim().slice(0, 100)
    const dealerId = (searchParams.get('dealerId') || '').trim().slice(0, 100)
    const fromDate = (searchParams.get('fromDate') || '').trim()
    const toDate = (searchParams.get('toDate') || '').trim()

    if (!ORDER_STATUSES.includes(status)) return { error: 'Invalid order status' }
    if (!/^\d{1,7}$/.test(offset)) return { error: 'Invalid offset' }
    if (!SORTS.includes(sortBy)) return { error: 'Invalid sort' }
    if (!userId && !isGlobalRole(role)) return { error: 'Invalid user' }
    if (orderedById && dealerId) return { error: 'Invalid order filter' }
    if ((fromDate || toDate) && (!DAY.test(fromDate) || !DAY.test(toDate) || fromDate > toDate)) {
        return { error: 'A valid date range is required' }
    }
    return { status, offset: Number(offset), role, userId, sortBy, orderedById, dealerId, fromDate, toDate }
}

// Puts the grouped orders back in page order (grouping keeps first-seen order already,
// but the item query is sorted by cart, not by the page's sort).
export function inPageOrder(groups, cartIds) {
    const position = new Map(cartIds.map((id, index) => [String(id), index]))
    return [...groups].sort((a, b) => (position.get(String(a.cartId)) ?? 0) - (position.get(String(b.cartId)) ?? 0))
}

// An order's date is the earliest createdOn among its listed items.
export function withEarliestDate(groups) {
    for (const group of groups) {
        let earliest = null
        for (const item of group.items || []) {
            const time = new Date(item.createdOn).getTime()
            if (!Number.isNaN(time) && (earliest === null || time < earliest.time)) earliest = { time, value: item.createdOn }
        }
        if (earliest) group.createdOn = earliest.value
    }
    return groups
}

// groupOrdersByCart is the route's own grouping, so both lists build orders the same way.
export async function mobileOrderPage(connection, ids, searchParams, groupOrdersByCart) {
    const request = readRequest(ids, searchParams)
    if (request.error) return { httpStatus: 400, body: { status: 400, message: request.error } }
    const { status, offset, role, userId, sortBy, orderedById, dealerId, fromDate, toDate } = request

    let relatedTo = null
    if (!isGlobalRole(role) && role != 'dealer' && role != 'Dealer') {
        const [userRows] = await connection.execute('SELECT relatedTo FROM user WHERE id = ?', [userId])
        relatedTo = userRows.length > 0 ? userRows[0].relatedTo : null
    }
    const scope = orderScope(role, userId, relatedTo)

    let filters = ''
    const filterParams = []
    if (status != 'All') {
        filters += ' AND o.status = ?'
        filterParams.push(status)
    }
    if (orderedById) {
        filters += ' AND o.userId = ?'
        filterParams.push(orderedById)
    }
    if (dealerId) {
        filters += ' AND o.dealerId = ?'
        filterParams.push(dealerId)
    }
    if (fromDate && toDate) {
        // Whole days, written so an index on createdOn can be used.
        filters += ' AND o.createdOn >= ? AND o.createdOn < DATE_ADD(?, INTERVAL 1 DAY)'
        filterParams.push(fromDate, toDate)
    }
    const where = `${scope.where} o.isDeleted = 0 ${filters}`
    const whereParams = [...scope.params, ...filterParams]

    // 1. This page's orders: newest first by their latest item, one more to know if there is another page.
    const [carts] = await connection.query(
        `SELECT o.cartId, MAX(o.${sortBy}) AS sortKey
         FROM orders o ${scope.joins}
         WHERE ${where}
         GROUP BY o.cartId
         ORDER BY sortKey DESC, o.cartId DESC
         LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}`,
        whereParams)
    const hasMore = carts.length > PAGE_SIZE
    const cartIds = carts.slice(0, PAGE_SIZE).map((row) => row.cartId)

    const filtersApplied = { orderedById, dealerId, fromDate, toDate }
    if (cartIds.length === 0) {
        return { httpStatus: 200, body: { status: 201, data: [], hasMore: false, nextOffset: offset, filtersApplied, message: 'No data found' } }
    }

    // 2. Every matching item of those orders, with the same fields as U0.
    const waitlistStatus = status != 'All' ? 'AND x.status = ?' : ''
    const [rows] = await connection.query(
        `SELECT
            o.id, o.userId, o.dealerId, o.cartId, o.serialId, o.design,
            o.requestedQty, o.approvedQty, o.productionQty, o.stockType, o.status,
            o.createdOn, o.approvedOn, o.modifiedOn,
            p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType,
            ${scope.names} u.mobile, u.mapTo,
            CASE
                WHEN o.productionQty > 0 THEN (
                    SELECT COUNT(*) + 1
                    FROM orders x
                    WHERE x.design = o.design
                        AND x.stockType = o.stockType
                        AND x.productionQty > 0
                        AND x.isDeleted = 0
                        ${waitlistStatus}
                        AND (
                            COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(o.modifiedOn, o.approvedOn, o.createdOn)
                            OR (
                                COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(o.modifiedOn, o.approvedOn, o.createdOn)
                                AND x.id < o.id
                            )
                        )
                )
                ELSE NULL
            END AS waitlistPosition
         FROM orders o
         LEFT JOIN products p ON o.design = p.design
         ${scope.joins}
         WHERE ${where} AND o.cartId IN (?)
         ORDER BY o.cartId DESC, o.serialId ASC, o.id ASC`,
        [...(waitlistStatus ? [status] : []), ...whereParams, cartIds])

    return {
        httpStatus: 200,
        body: {
            status: 200,
            data: inPageOrder(withEarliestDate(groupOrdersByCart(rows)), cartIds),
            hasMore,
            nextOffset: offset + cartIds.length,
            filtersApplied,
            message: 'Orders found',
        },
    }
}
