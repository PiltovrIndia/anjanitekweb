import pool from '../../../db'
import { Keyverify } from '../../../secretverify';
import { send_notification } from '../../../send_notification';
import { recordOrderAction, resolveOrderActionActor } from '../../orders/order-action-audit';
import { teamOrderSummary } from '../team-order-summary';
import { mobileOrderPage } from '../mobile-order-page';

// API for updates to user data
export async function GET(request,{params}) {

    // get the pool connection to db
    const connection = await pool.getConnection();

    try{

        // authorize secret key
        if(await Keyverify(params.ids[0])){

            // get the list of orders ordered by createdOn and by selected status
            
            // get listing for admins on web
            // /U0/$selectedStatus/$offset/$role/$id/$sortBy
            if (params.ids[1] == "U0.1" || params.ids[1] == "U0.8") {
                try {
                    const waitlistOnly = params.ids[1] == "U0.8";
                    const status = params.ids[2];      // All / Submitted / Approved / etc.
                    // const offset = params.ids[3];        // GlobalAdmin
                    const role = params.ids[4];        // GlobalAdmin
                    const userId = params.ids[5];      // Test002
                    const sortBy = params.ids[6] || "createdOn";

                    const requestUrl = new URL(request.url);
                    const search = (requestUrl.searchParams.get("search") || "").trim().slice(0, 100);
                    const executiveId = (requestUrl.searchParams.get("executiveId") || "").trim().slice(0, 100);
                    const directId = (requestUrl.searchParams.get("directId") || "").trim().slice(0, 100);
                    const basketType = (requestUrl.searchParams.get("basketType") || "All").trim().toUpperCase();
                    const dealerState = (requestUrl.searchParams.get("dealerState") || "All").trim().slice(0, 100);
                    const fromDate = (requestUrl.searchParams.get("fromDate") || "").trim();
                    const toDate = (requestUrl.searchParams.get("toDate") || "").trim();
                    const productionFilter = params.ids[7] || "All";
                    const designType = basketType === "ATL" ? 1 : basketType === "VCL" ? 2 : null;
                    const hasDateRange = Boolean(fromDate && toDate);

                    if ((fromDate || toDate) && (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || fromDate > toDate)) {
                        return Response.json({
                            status: 400,
                            success: false,
                            message: "A valid from and to date are required",
                        }, { status: 400 });
                    }
                    // const page = 1;
                    const page = params.ids[3];
                    const limit = 20;

                    const pageNo = Math.max(Number(page), 1);
                    // const pageLimit = Math.min(Math.max(Number(limit), 1), 100);
                    // const offset = (pageNo - 1) * pageLimit;
                    const pageLimit = 20;
                    // offset value to be integer
                    const offset = parseInt(params.ids[3]);
                    

                    const where = ["o.isDeleted = 0"];
                    const queryParams = [];

                    if (directId) {
                        if (!userId || ["GlobalAdmin", "SuperAdmin"].includes(role)) {
                            return Response.json({ status: 403, success: false, message: "Direct report access is required" }, { status: 403 });
                        }
                        const [directRows] = await connection.execute(
                            "SELECT id FROM user WHERE id = ? AND mapTo = ? LIMIT 1",
                            [directId, userId]
                        );
                        if (directRows.length === 0) {
                            return Response.json({ status: 403, success: false, message: "User is not a direct report" }, { status: 403 });
                        }
                        where.push("o.userId = ?");
                        queryParams.push(directId);
                    }

                    if (executiveId) {
                        if (!["GlobalAdmin", "SuperAdmin"].includes(role)) {
                            return Response.json({
                                status: 403,
                                success: false,
                                message: "Executive order browsing is available to administrators only",
                            }, { status: 403 });
                        }

                        const [executiveRows] = await connection.execute(
                            "SELECT id FROM user WHERE id = ? AND role = 'SalesExecutive' LIMIT 1",
                            [executiveId]
                        );

                        if (executiveRows.length === 0) {
                            return Response.json({
                                status: 400,
                                success: false,
                                message: "A valid Sales Executive is required",
                            }, { status: 200 });
                        }

                        where.push("o.userId = ?");
                        queryParams.push(executiveId);
                    }

                    if (status && status !== "All") {
                        where.push("o.status = ?");
                        queryParams.push(status);
                    }

                    if (waitlistOnly) {
                        where.push("o.productionQty > 0");
                    }

                    if (hasDateRange) {
                        where.push("((DATE(o.createdOn) BETWEEN ? AND ?) OR (DATE(o.modifiedOn) BETWEEN ? AND ?))");
                        queryParams.push(fromDate, toDate, fromDate, toDate);
                    }

                    // Date-scoped executive browsing must respect the selected production filter.
                    if (hasDateRange && executiveId && productionFilter !== "All") {
                        where.push("o.isProduction = ?");
                        queryParams.push(productionFilter);
                    }

                    if (designType !== null) {
                        where.push("p.designType = ?");
                        queryParams.push(designType);
                    }

                    if (dealerState && dealerState !== "All") {
                        where.push("d.state = ?");
                        queryParams.push(dealerState);
                    }

                    /**
                     * Access scoping
                     *
                     * If GlobalAdmin should see everything, do not filter by user.
                     * If this admin should see mapped users/dealers only, apply relation filter.
                     */
                    if ((role !== "GlobalAdmin" && role !== "SuperAdmin") && userId) {
                        where.push("(u.relatedTo LIKE ? OR u.id = ? OR o.userId = ? OR o.dealerId = ?)");
                        queryParams.push(`%${userId}%`, userId, userId, userId);
                    }

                    if (search) {
                    where.push(`
                        (
                        o.cartId LIKE ?
                        OR o.design LIKE ?
                        OR o.userId LIKE ?
                        OR o.dealerId LIKE ?
                        OR u.name LIKE ?
                        OR u_dealer.name LIKE ?
                        OR p.name LIKE ?
                        OR o.status LIKE ?
                        )
                    `);

                    queryParams.push(
                        `%${search}%`,
                        `%${search}%`,
                        `%${search}%`,
                        `%${search}%`,
                        `%${search}%`,
                        `%${search}%`,
                        `%${search}%`,
                        `%${search}%`
                    );
                    }

                    const whereSql = `WHERE ${where.join(" AND ")}`;

                    const orderBySql =
                    sortBy === "createdOn"
                        ? "createdOn DESC"
                        : "createdOn DESC";

                    /**
                     * Step 1:
                     * Fetch paginated cartIds.
                     * Keep access filter here.
                     */
                    const cartQuery = `
                    SELECT
                        o.cartId,
                        MIN(o.createdOn) AS createdOn
                    FROM orders o
                    LEFT JOIN products p ON o.design = p.design
                    LEFT JOIN user u ON o.userId = u.id
                    LEFT JOIN user u_dealer ON o.dealerId = u_dealer.id
                    LEFT JOIN dealer d ON d.dealerId = o.dealerId
                    ${whereSql}
                    GROUP BY o.cartId
                    ORDER BY ${orderBySql}
                    LIMIT ? OFFSET ?`;

                    const [cartRows] = await pool.query(cartQuery, [
                    ...queryParams,
                    pageLimit,
                    offset,
                    ]);

                    const cartIds = cartRows.map((row) => row.cartId);

                    if (cartIds.length === 0) {
                    return Response.json({
                        status: 200,
                        success: true,
                        message: "Orders fetched successfully",
                        page: pageNo,
                        limit: pageLimit,
                        totalOrders: 0,
                        totalPages: 0,
                        data: [],
                    });
                    }

                    const placeholders = cartIds.map(() => "?").join(",");

                    /**
                     * Step 2:
                     * Fetch all rows for selected cartIds.
                     */
                    const itemsQuery = `
                    SELECT
                        o.id,
                        o.userId,
                        o.dealerId,
                        o.cartId,
                        o.serialId,
                        o.design,
                        o.requestedQty,
                        o.approvedQty,
                        o.productionQty,
                        o.stockType,
                        o.status,
                        o.notes,
                        o.lastActionById,
                        o.lastActionByName,
                        o.lastActionType,
                        o.lastActionOn,
                        o.createdOn,
                        o.approvedOn,
                        o.modifiedOn,

                        p.name,
                        p.productId,
                        p.description,
                        p.size,
                        p.tags,
                        p.media,
                        p.prm,
                        p.std,
                        p.isActive,
                        p.designType,

                        u.name AS orderedBy,
                        u.mobile,
                        u.mapTo,

                        u_dealer.name AS dealer,
                        d.state AS dealerState,

                        CASE
                            WHEN o.productionQty > 0 THEN (
                                SELECT COUNT(*) + 1
                                FROM orders x
                                WHERE x.design = o.design
                                AND x.stockType = o.stockType
                                AND x.productionQty > 0
                                AND x.isDeleted = 0
                                AND x.status NOT IN ('Cancelled', 'Rejected')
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
                    LEFT JOIN products p 
                        ON o.design = p.design
                    LEFT JOIN user u 
                        ON o.userId = u.id
                    LEFT JOIN user u_dealer 
                        ON o.dealerId = u_dealer.id
                    LEFT JOIN dealer d
                        ON d.dealerId = o.dealerId

                    WHERE o.cartId IN (${placeholders})
                        AND o.isDeleted = 0
                        ${directId ? "AND o.userId = ?" : ""}
                        ${waitlistOnly ? "AND o.productionQty > 0" : ""}
                        ${hasDateRange ? "AND ((DATE(o.createdOn) BETWEEN ? AND ?) OR (DATE(o.modifiedOn) BETWEEN ? AND ?))" : ""}
                        ${hasDateRange && executiveId && productionFilter !== "All" ? "AND o.isProduction = ?" : ""}

                    ORDER BY o.createdOn DESC, o.cartId DESC, o.serialId ASC, o.id ASC

                    
                    `;

                    const itemQueryParams = [
                        ...cartIds,
                        ...(directId ? [directId] : []),
                        ...(hasDateRange ? [fromDate, toDate, fromDate, toDate] : []),
                        ...(hasDateRange && executiveId && productionFilter !== "All" ? [productionFilter] : []),
                    ];
                    const [itemRows] = await pool.query(itemsQuery, itemQueryParams);

                    // Attach the net PRM batch allocations so cart-level Excel
                    // downloads can emit one row for each allocated batch.
                    if (itemRows.length > 0) {
                        const orderIds = itemRows.map((row) => row.id);
                        const allocationPlaceholders = orderIds.map(() => "?").join(",");
                        const [allocationRows] = await connection.query(
                            `
                            SELECT oba.orderId, psb.batchId, SUM(oba.allocatedQty) AS allocatedQty
                            FROM order_batch_allocations oba
                            JOIN product_stock_batches psb ON psb.id = oba.stockBatchId
                            WHERE oba.orderId IN (${allocationPlaceholders})
                            AND oba.stockType = 'prm'
                            GROUP BY oba.orderId, psb.batchId
                            HAVING allocatedQty > 0
                            ORDER BY oba.orderId ASC, MIN(oba.id) ASC
                            `,
                            orderIds
                        );

                        const allocationsByOrderId = new Map();
                        for (const allocation of allocationRows) {
                            const key = String(allocation.orderId);
                            if (!allocationsByOrderId.has(key)) allocationsByOrderId.set(key, []);
                            allocationsByOrderId.get(key).push({
                                batchId: allocation.batchId,
                                qty: Number(allocation.allocatedQty || 0),
                            });
                        }

                        itemRows.forEach((row) => {
                            row.batchAllocations = allocationsByOrderId.get(String(row.id)) || [];
                        });
                    }

                    /**
                     * Count total cart groups with same filters as Step 1.
                     */
                    const countQuery = `
                    SELECT COUNT(*) AS total
                    FROM (
                        SELECT o.cartId
                        FROM orders o
                        LEFT JOIN products p ON o.design = p.design
                        LEFT JOIN user u ON o.userId = u.id
                        LEFT JOIN user u_dealer ON o.dealerId = u_dealer.id
                        LEFT JOIN dealer d ON d.dealerId = o.dealerId
                        ${whereSql}
                        GROUP BY o.cartId
                    ) t
                    `;

                    const [countRows] = await pool.query(countQuery, queryParams);
                    const totalOrders = Number(countRows[0]?.total || 0);

                    const groupedOrders = groupAdminOrders(itemRows);

                    return Response.json({
                    status: 200,
                    success: true,
                    message: waitlistOnly ? "Waitlist orders fetched successfully" : "Orders fetched successfully",
                    page: pageNo,
                    limit: pageLimit,
                    totalOrders,
                    totalPages: Math.ceil(totalOrders / pageLimit),
                    data: groupedOrders,
                    });
                } catch (error) {
                    console.error("Admin orders fetch error:", error);

                    return Response.json({
                    status: 500,
                    success: false,
                    message: "Failed to fetch admin orders",
                    error: error.message,
                    });
                } finally {
                    connection.release();
                }
            }
            // executive-level order summaries for the administrator Orders view
            else if (params.ids[1] == "U0.10") {
                try {
                    const status = params.ids[2];
                    const role = params.ids[3];
                    const actorId = params.ids[4];
                    const requestUrl = new URL(request.url);
                    const search = (requestUrl.searchParams.get("search") || "").trim().slice(0, 100);
                    const waitlistOnly = requestUrl.searchParams.get("waitlist") === "1";
                    const basketType = (requestUrl.searchParams.get("basketType") || "All").trim().toUpperCase();
                    const dealerState = (requestUrl.searchParams.get("dealerState") || "All").trim().slice(0, 100);
                    const fromDate = (requestUrl.searchParams.get("fromDate") || "").trim();
                    const toDate = (requestUrl.searchParams.get("toDate") || "").trim();
                    const productionFilter = params.ids[5] || "All";
                    const designType = basketType === "ATL" ? 1 : basketType === "VCL" ? 2 : null;

                    if ((fromDate || toDate) && (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || fromDate > toDate)) {
                        return Response.json({
                            status: 400,
                            success: false,
                            message: "A valid from and to date are required",
                        }, { status: 400 });
                    }

                    if (!actorId) {
                        return Response.json({
                            status: 400,
                            success: false,
                            message: "A user ID is required",
                        }, { status: 400 });
                    }

                    const isAdmin = ["GlobalAdmin", "SuperAdmin"].includes(role);
                    const where = ["o.isDeleted = 0", isAdmin ? "u.role = 'SalesExecutive'" : "u.mapTo = ?"];
                    const values = [];
                    if (!isAdmin) {
                        values.push(actorId);
                        where.push("(u.relatedTo LIKE ? OR u.id = ? OR o.userId = ? OR o.dealerId = ?)");
                        values.push(`%${actorId}%`, actorId, actorId, actorId);
                    }

                    if (status && status !== "All") {
                        where.push("o.status = ?");
                        values.push(status);
                    }

                    if (waitlistOnly) {
                        where.push("o.productionQty > 0");
                    }

                    if (fromDate && toDate) {
                        where.push("((DATE(o.createdOn) BETWEEN ? AND ?) OR (DATE(o.modifiedOn) BETWEEN ? AND ?))");
                        values.push(fromDate, toDate, fromDate, toDate);
                    }

                    if (productionFilter !== "All") {
                        where.push("o.isProduction = ?");
                        values.push(productionFilter);
                    }

                    if (designType !== null) {
                        where.push("p.designType = ?");
                        values.push(designType);
                    }

                    if (dealerState && dealerState !== "All") {
                        where.push("d.state = ?");
                        values.push(dealerState);
                    }

                    if (search) {
                        where.push(`(
                            o.cartId LIKE ?
                            OR o.design LIKE ?
                            OR o.userId LIKE ?
                            OR o.dealerId LIKE ?
                            OR u.name LIKE ?
                            OR u_dealer.name LIKE ?
                            OR p.name LIKE ?
                            OR o.status LIKE ?
                        )`);
                        values.push(...Array(8).fill(`%${search}%`));
                    }

                    const [rows] = await connection.execute(
                        `
                        SELECT
                            u.id AS executiveId,
                            u.name AS executiveName,
                            u.isActive AS executiveIsActive,
                            COUNT(DISTINCT o.cartId) AS cartCount,
                            COALESCE(SUM(o.requestedQty), 0) AS totalRequestedQty,
                            COALESCE(SUM(o.approvedQty), 0) AS totalApprovedQty,
                            COALESCE(SUM(o.productionQty), 0) AS totalProductionQty,
                            COALESCE(SUM(CASE WHEN o.productionQty > 0 THEN 1 ELSE 0 END), 0) AS waitlistItems,
                            MAX(o.createdOn) AS latestOrderOn
                        FROM orders o
                        INNER JOIN user u ON o.userId = u.id
                        LEFT JOIN user u_dealer ON o.dealerId = u_dealer.id
                        LEFT JOIN products p ON o.design = p.design
                        LEFT JOIN dealer d ON d.dealerId = o.dealerId
                        WHERE ${where.join(" AND ")}
                        GROUP BY u.id, u.name, u.isActive
                        ORDER BY cartCount DESC, latestOrderOn DESC, executiveName ASC
                        `,
                        values
                    );

                    return Response.json({
                        status: 200,
                        success: true,
                        data: rows.map((row) => ({
                            ...row,
                            cartCount: Number(row.cartCount || 0),
                            totalRequestedQty: Number(row.totalRequestedQty || 0),
                            totalApprovedQty: Number(row.totalApprovedQty || 0),
                            totalProductionQty: Number(row.totalProductionQty || 0),
                            waitlistItems: Number(row.waitlistItems || 0),
                        })),
                        message: "Executive order summaries fetched successfully",
                    }, { status: 200 });
                } catch (error) {
                    console.error("Executive order summary fetch error:", error);
                    return Response.json({
                        status: 500,
                        success: false,
                        message: "Failed to fetch executive order summaries",
                        error: error.message,
                    }, { status: 200 });
                } finally {
                    connection.release();
                }
            }
            // available dealer states for the current caller's eligible order scope
            // /U0.16/$role/$userId
            else if (params.ids[1] == "U0.16") {
                try {
                    const role = params.ids[2] || "";
                    const userId = params.ids[3] || "";
                    const where = ["o.isDeleted = 0", "d.state IS NOT NULL", "TRIM(d.state) <> ''"];
                    const values = [];

                    if (!["GlobalAdmin", "SuperAdmin"].includes(role) && userId) {
                        where.push("(u.relatedTo LIKE ? OR u.id = ? OR o.userId = ? OR o.dealerId = ?)");
                        values.push(`%${userId}%`, userId, userId, userId);
                    }

                    const [rows] = await connection.execute(
                        `SELECT DISTINCT d.state
                         FROM orders o
                         INNER JOIN dealer d ON d.dealerId = o.dealerId
                         LEFT JOIN user u ON o.userId = u.id
                         WHERE ${where.join(" AND ")}
                         ORDER BY d.state ASC`,
                        values
                    );

                    return Response.json({
                        status: 200,
                        success: true,
                        data: rows.map((row) => row.state),
                        message: "Order states fetched successfully",
                    });
                } catch (error) {
                    console.error("Order state fetch error:", error);
                    return Response.json({
                        status: 500,
                        success: false,
                        message: "Failed to fetch order states",
                        error: error.message,
                    }, { status: 200 });
                } finally {
                    connection.release();
                }
            }
            // get listing for admin group by designs
            else if (params.ids[1] == "U00.1") {
                try {
                    // const status = params.ids[2]; // All / Submitted / Approved / Rejected
                    // const search = params.ids[3] || "-";
                    // const page = Number(params.ids[4] || 1);
                    // const limit = Number(params.ids[5] || 20);

                    const status = params.ids[2];          // All / Submitted / Approved
                    const requestedPage = Number(params.ids[3]) || 1;
                    const role = params.ids[4];            // GlobalAdmin
                    const userId = params.ids[5];          // Test002
                    const sortBy = params.ids[6] || "createdOn";
                    const search = params.ids[7] || "";

                    const pageNo = Math.max(requestedPage, 1);
                    const pageLimit = 20;
                    const offset = (pageNo - 1) * pageLimit;

                    const where = ["o.isDeleted = 0"];
                    const values = [];

                    if (status && status !== "All") {
                        where.push("o.status = ?");
                        values.push(status);
                    }

                    // GlobalAdmin sees all.
                    // Non-global admins see mapped users/dealers.
                    if ((role !== "GlobalAdmin" && role !== "SuperAdmin") && userId) {
                        where.push("(u.relatedTo LIKE ? OR u.id = ? OR o.userId = ? OR o.dealerId = ?)");
                        values.push(`%${userId}%`, userId, userId, userId);
                    }

                    if (search && search !== "All" && search !== "0") {
                        where.push("(o.design LIKE ? OR p.name LIKE ?)");
                        values.push(`%${search}%`, `%${search}%`);
                    }

                    const whereSql = `WHERE ${where.join(" AND ")}`;

                    const query = `
                    SELECT
                        o.design,

                        MAX(o.createdOn) AS latestCreatedOn,
                        MIN(o.createdOn) AS firstCreatedOn,

                        COUNT(*) AS totalOrders,
                        COUNT(DISTINCT o.cartId) AS totalBaskets,
                        COUNT(DISTINCT o.dealerId) AS totalDealers,

                        SUM(o.requestedQty) AS totalRequestedQty,
                        SUM(o.approvedQty) AS totalApprovedQty,
                        SUM(o.productionQty) AS totalProductionQty,

                        SUM(CASE WHEN o.status IN ('Submitted', 'InReview') THEN 1 ELSE 0 END) AS submittedItems,
                        SUM(CASE WHEN o.status = 'Approved' THEN 1 ELSE 0 END) AS approvedItems,
                        SUM(CASE WHEN o.status = 'Rejected' THEN 1 ELSE 0 END) AS rejectedItems,
                        SUM(CASE WHEN o.productionQty > 0 THEN 1 ELSE 0 END) AS waitlistItems,

                        p.productId,
                        p.name,
                        p.description,
                        p.size,
                        p.tags,
                        p.media,
                        p.prm,
                        p.std,
                        p.isActive,
                        p.designType

                    FROM orders o

                    LEFT JOIN products p
                        ON o.design = p.design

                    LEFT JOIN user u
                        ON o.userId = u.id

                    ${whereSql}

                    GROUP BY
                        o.design,
                        p.productId,
                        p.name,
                        p.description,
                        p.size,
                        p.tags,
                        p.media,
                        p.prm,
                        p.std,
                        p.isActive,
                        p.designType

                    ORDER BY latestCreatedOn DESC

                    LIMIT ${pageLimit} OFFSET ${offset}
                    `;

                    const [rows] = await connection.execute(query, values);

                    const countQuery = `
                    SELECT COUNT(*) AS total
                    FROM (
                        SELECT o.design
                        FROM orders o
                        LEFT JOIN products p
                        ON o.design = p.design
                        LEFT JOIN user u ON o.userId = u.id
                        ${whereSql}
                        GROUP BY o.design
                    ) t
                    `;

                    const [countRows] = await connection.execute(countQuery, values);
                    const totalDesigns = Number(countRows[0]?.total || 0);

                    const data = rows.map((row) => {
                    const totalRequestedQty = Number(row.totalRequestedQty || 0);
                    const totalApprovedQty = Number(row.totalApprovedQty || 0);
                    const totalProductionQty = Number(row.totalProductionQty || 0);

                    return {
                        design: row.design,

                        productId: row.productId,
                        name: row.name,
                        description: row.description,
                        size: row.size,
                        tags: row.tags,
                        media: row.media,
                        prm: Number(row.prm || 0),
                        std: Number(row.std || 0),
                        isActive: row.isActive,
                        designType: row.designType,

                        latestCreatedOn: row.latestCreatedOn,
                        firstCreatedOn: row.firstCreatedOn,

                        totalOrders: Number(row.totalOrders || 0),
                        totalBaskets: Number(row.totalBaskets || 0),
                        totalDealers: Number(row.totalDealers || 0),

                        totalRequestedQty,
                        totalApprovedQty,
                        totalProductionQty,

                        submittedItems: Number(row.submittedItems || 0),
                        approvedItems: Number(row.approvedItems || 0),
                        rejectedItems: Number(row.rejectedItems || 0),
                        waitlistItems: Number(row.waitlistItems || 0),

                        availabilityPercent:
                        totalRequestedQty > 0
                            ? Math.round((totalApprovedQty / totalRequestedQty) * 100)
                            : 0,

                        designOrderStatus: getDesignOrderStatus({
                            totalRequestedQty,
                            totalApprovedQty,
                            totalProductionQty,
                            submittedItems: Number(row.submittedItems || 0),
                            rejectedItems: Number(row.rejectedItems || 0),
                            totalOrders: Number(row.totalOrders || 0),
                        }),
                    };
                    });

                    return Response.json(
                    {
                        status: 200,
                        success: true,
                        message: "Design-wise orders fetched successfully",
                        page: pageNo,
                        limit: pageLimit,
                        totalDesigns,
                        totalPages: Math.ceil(totalDesigns / pageLimit),
                        data,
                    },
                    { status: 200 }
                    );
                } catch (error) {
                    return Response.json(
                    {
                        status: 500,
                        success: false,
                        message: "Failed to fetch design-wise orders " + error.message,
                    },
                    { status: 200 }
                    );
                } finally {
                    connection.release();
                }
            }
            // get status-wise order counts for a design
            // /U00.3/$design
            else if (params.ids[1] === "U00.3") {
                try {
                    const [rows] = await connection.execute(
                        `
                        SELECT status, COUNT(*) AS count
                        FROM orders
                        WHERE design = ? AND isDeleted = 0
                        GROUP BY status
                        `,
                        [params.ids[2]]
                    );

                    return Response.json({ status: 200, success: true, data: rows }, { status: 200 });
                } catch (error) {
                    return Response.json({ status: 500, success: false, message: "Failed to fetch design order counts", error: error.message }, { status: 200 });
                } finally {
                    connection.release();
                }
            }
            // get paged order items for a design and status
            // /U00.4/$design/$status/$page
            else if (params.ids[1] === "U00.4") {
                try {
                    const design = params.ids[2];
                    const status = params.ids[3];
                    const page = Math.max(Number(params.ids[4]) || 1, 1);
                    const limit = 50;
                    const offset = (page - 1) * limit;
                    const where = ["r.design = ?", "r.isDeleted = 0"];
                    const values = [design];

                    if (status && status !== "All") {
                        where.push("r.status = ?");
                        values.push(status);
                    }

                    const whereSql = `WHERE ${where.join(" AND ")}`;
                    const [rows] = await connection.execute(
                        `
                        SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType,
                            u.name AS orderedBy, u.mobile, u.mapTo, u_dealer.name AS dealer,
                            CASE WHEN r.productionQty > 0 THEN (
                                SELECT COUNT(*) + 1
                                FROM orders x
                                WHERE x.design = r.design
                                    AND x.stockType = r.stockType
                                    AND x.productionQty > 0
                                    AND x.isDeleted = 0
                                    AND x.status NOT IN ('Cancelled', 'Rejected')
                                    AND (
                                        COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                        OR (
                                            COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                            AND x.id < r.id
                                        )
                                    )
                            ) ELSE NULL END AS waitlistPosition
                        FROM orders r
                        LEFT JOIN products p ON r.design = p.design
                        LEFT JOIN user u ON r.userId = u.id
                        LEFT JOIN user u_dealer ON r.dealerId = u_dealer.id
                        ${whereSql}
                        ORDER BY r.createdOn DESC, r.id DESC
                        LIMIT ${limit} OFFSET ${offset}
                        `,
                        values
                    );
                    const [countRows] = await connection.execute(
                        `SELECT COUNT(*) AS total FROM orders r ${whereSql}`,
                        values
                    );

                    return Response.json({
                        status: 200,
                        success: true,
                        data: rows,
                        total: Number(countRows[0]?.total || 0),
                        page,
                        limit,
                    }, { status: 200 });
                } catch (error) {
                    return Response.json({ status: 500, success: false, message: "Failed to fetch design orders", error: error.message }, { status: 200 });
                } finally {
                    connection.release();
                }
            }
            // get all orders for a design in a date range, including batch allocations for export
            // /U00.5/$design/$fromDate,$toDate
            else if (params.ids[1] === "U00.5") {
                try {
                    const design = params.ids[2];
                    const [fromDate, toDate] = String(params.ids[3] || "").split(",");

                    if (!fromDate || !toDate) {
                        return Response.json({ status: 400, success: false, message: "A valid date range is required" }, { status: 200 });
                    }

                    const [rows] = await connection.execute(
                        `
                        SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType,
                            u.name AS orderedBy, u.mobile, u.mapTo, u_dealer.name AS dealer,
                            CASE WHEN r.productionQty > 0 THEN (
                                SELECT COUNT(*) + 1
                                FROM orders x
                                WHERE x.design = r.design
                                    AND x.stockType = r.stockType
                                    AND x.productionQty > 0
                                    AND x.isDeleted = 0
                                    AND x.status NOT IN ('Cancelled', 'Rejected')
                                    AND (
                                        COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                        OR (
                                            COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                            AND x.id < r.id
                                        )
                                    )
                            ) ELSE NULL END AS waitlistPosition
                        FROM orders r
                        LEFT JOIN products p ON r.design = p.design
                        LEFT JOIN user u ON r.userId = u.id
                        LEFT JOIN user u_dealer ON r.dealerId = u_dealer.id
                        WHERE r.design = ?
                            AND r.isDeleted = 0
                            AND (DATE(r.createdOn) BETWEEN ? AND ? OR DATE(r.modifiedOn) BETWEEN ? AND ?)
                        ORDER BY r.createdOn DESC, r.id DESC
                        `,
                        [design, fromDate, toDate, fromDate, toDate]
                    );

                    if (rows.length > 0) {
                        const orderIds = rows.map((row) => row.id);
                        const placeholders = orderIds.map(() => "?").join(",");
                        const [allocationRows] = await connection.query(
                            `
                            SELECT oba.orderId, psb.batchId, SUM(oba.allocatedQty) AS allocatedQty
                            FROM order_batch_allocations oba
                            JOIN product_stock_batches psb ON psb.id = oba.stockBatchId
                            WHERE oba.orderId IN (${placeholders})
                                AND oba.stockType = 'prm'
                            GROUP BY oba.orderId, psb.batchId
                            HAVING allocatedQty > 0
                            ORDER BY oba.orderId ASC, MIN(oba.id) ASC
                            `,
                            orderIds
                        );
                        const allocationsByOrderId = new Map();
                        allocationRows.forEach((allocation) => {
                            const key = String(allocation.orderId);
                            if (!allocationsByOrderId.has(key)) allocationsByOrderId.set(key, []);
                            allocationsByOrderId.get(key).push({ batchId: allocation.batchId, qty: Number(allocation.allocatedQty || 0) });
                        });
                        rows.forEach((row) => {
                            row.batchAllocations = allocationsByOrderId.get(String(row.id)) || [];
                        });
                    }

                    return Response.json({ status: 200, success: true, data: rows }, { status: 200 });
                } catch (error) {
                    return Response.json({ status: 500, success: false, message: "Failed to fetch design orders for export", error: error.message }, { status: 200 });
                } finally {
                    connection.release();
                }
            }
            // get list of order of single group of design
            else if (params.ids[1] == "U00.2") {
                try {
                    const design = params.ids[2];
                    const stockType = params.ids[3]; // All / prm / std

                    const where = ["r.design = ?", "r.isDeleted = 0"];
                    const values = [design];

                    if (stockType && stockType !== "All") {
                    where.push("r.stockType = ?");
                    values.push(stockType);
                    }

                    const whereSql = `WHERE ${where.join(" AND ")}`;

                    const [rows] = await connection.execute(
                    `
                    SELECT
                        r.*,

                        p.name,
                        p.productId,
                        p.description,
                        p.size,
                        p.tags,
                        p.media,
                        p.prm,
                        p.std,
                        p.isActive,
                        p.designType,

                        u.name AS orderedBy,
                        u.mobile,
                        u.mapTo,

                        u_dealer.name AS dealer,

                        CASE
                        WHEN r.productionQty > 0 THEN (
                            SELECT COUNT(*) + 1
                            FROM orders x
                            WHERE x.design = r.design
                            AND x.stockType = r.stockType
                            AND x.productionQty > 0
                            AND x.isDeleted = 0
                            AND x.status NOT IN ('Cancelled', 'Rejected')
                            AND (
                                
                                COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                OR (
                                COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                AND x.id < r.id
                                )
                            )
                        )
                        ELSE NULL
                        END AS waitlistSequence,

                        CASE
                        WHEN r.requestedQty > 0 THEN ROUND((r.approvedQty / r.requestedQty) * 100)
                        ELSE 0
                        END AS availabilityPercent

                    FROM orders r

                    LEFT JOIN products p
                        ON r.design = p.design

                    LEFT JOIN user u
                        ON r.userId = u.id

                    LEFT JOIN user u_dealer
                        ON r.dealerId = u_dealer.id

                    ${whereSql}

                    ORDER BY
                        r.createdOn DESC,
                        r.id DESC
                    `,
                    values
                    );

                    if (rows.length > 0) {
                    return Response.json(
                        {
                        status: 200,
                        success: true,
                        message: "Design order items fetched successfully",
                        data: rows,
                        },
                        { status: 200 }
                    );
                    }

                    return Response.json(
                    {
                        status: 201,
                        success: true,
                        message: "No data found!",
                        data: [],
                    },
                    { status: 200 }
                    );
                } catch (error) {
                    return Response.json(
                    {
                        status: 404,
                        success: false,
                        message: "No Order found! " + error.message,
                    },
                    { status: 200 }
                    );
                } finally {
                    connection.release();
                }
                }
            // Approve by admin for an order item
            else if(params.ids[1] == 'U0.2'){
                // 1. Fail fast: Parse body and validate orderId before hitting the database
                
                // var adminId = params.ids[2];
                var orderId = params.ids[2];
                var toBeApprovedQty = params.ids[3];
                var adminId = params.ids[4];
                var actionDate = params.ids[5];
                const notes = getOrderNotes(request);
                const allocationMode = getPrmAllocationMode(request);
                const sendAllToProduction = allocationMode === 'production';

                // optional admin-chosen batch allocation order (?batchSeq=id1,id2,... or id1:qty,id2:qty,...)
                var batchSequence = [];
                try {
                    const batchSeqParam = new URL(request.url).searchParams.get('batchSeq');
                    if (batchSeqParam) batchSequence = parseBatchSequenceParam(batchSeqParam);
                } catch (e) {}
                
                if (!orderId) {
                    return Response.json({
                    status: 400,
                    success: false,
                    message: "orderId is required",
                    });
                }

                // 2. Get connection only when data validation passes
                const connection = await pool.getConnection();

                try {
                    await connection.beginTransaction();

                    // 3. Combined Query: Fetch both order and product in a single DB round-trip using FOR UPDATE
                    const [[order], [product]] = await Promise.all([
                    connection.query(`SELECT id, cartId, status, stockType, requestedQty, approvedQty, productionQty, design, dealerId, notes, modifiedOn, waitlistSequence FROM orders WHERE id = ? AND isDeleted = 0 FOR UPDATE`, [orderId]).then(([rows]) => rows),
                    
                    connection.query(`SELECT productId, design, prm, std FROM products WHERE design = (SELECT design FROM orders WHERE id = ? AND isDeleted = 0) FOR UPDATE`, [orderId]).then(([rows]) => rows)]);

                    // 4. Validate Order existence and state
                    if (!order) {
                    await connection.rollback();
                    return Response.json({ status: 404, success: false, message: "Order item not found" });
                    }

                    // if (order.status === "Approved") {
                    // await connection.rollback();
                    // return Response.json({ status: 409, success: false, message: "Order item is already approved" });
                    // }

                    if (["Rejected", "Cancelled", "Dispatched"].includes(order.status)) {
                    await connection.rollback();
                    return Response.json({ status: 409, success: false, message: `Cannot approve ${order.status} item` });
                    }

                    // 5. Validate Product existence
                    if (!product) {
                    await connection.rollback();
                    return Response.json({ status: 404, success: false, message: "Product not found" });
                    }

                    const actor = await resolveOrderActionActor(connection, adminId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: "A valid active user is required to take order actions" });
                    }

                    // Sale Orders remain fulfilled, zero-production items even when their
                    // quantity or allocation is corrected. They must be fully covered by
                    // current stock; unlike a normal approval, no shortfall can move to production.
                    if (order.status === 'SaleOrder') {
                        const newRequestedQty = Number(toBeApprovedQty || 0);
                        if (!Number.isFinite(newRequestedQty) || newRequestedQty <= 0) {
                            await connection.rollback();
                            return Response.json({ status: 409, success: false, message: 'Sale Order quantity must be greater than zero' });
                        }
                        if (sendAllToProduction) {
                            await connection.rollback();
                            return Response.json({ status: 409, success: false, message: 'Sale Orders cannot be routed to production' });
                        }

                        const notesToSave = notes === undefined ? order.notes : notes;
                        const oldApprovedQty = Number(order.approvedQty || 0);
                        let batchAllocations = [];
                        let stockAfterAllocation = 0;

                        if (order.stockType === 'prm') {
                            await releasePrmToBatches(connection, {
                                orderId,
                                design: order.design,
                                qty: oldApprovedQty,
                                adminId,
                            });

                            const batches = await lockPrmBatches(connection, order.design);
                            const availableStock = batchSequence.length > 0
                                ? getManualBatchAvailableStock(batches, batchSequence)
                                : batches.reduce((sum, batch) => sum + Number(batch.availableQty || 0), 0);

                            if (availableStock < newRequestedQty) {
                                await connection.rollback();
                                return Response.json({ status: 409, success: false, message: `Sale Order requires ${newRequestedQty} PRM stock, but only ${availableStock} is available` });
                            }

                            batchAllocations = drainPrmBatches(batches, newRequestedQty, batchSequence);
                            const allocatedQty = batchAllocations.reduce((sum, entry) => sum + Number(entry.qty || 0), 0);
                            if (allocatedQty !== newRequestedQty) {
                                await connection.rollback();
                                return Response.json({ status: 409, success: false, message: 'Selected PRM batches do not fully cover this Sale Order quantity' });
                            }

                            await recordBatchLedger(connection, {
                                orderId,
                                design: order.design,
                                entries: batchAllocations,
                                allocationType: 'SaleOrderModified',
                                adminId,
                            });
                            await persistPrmBatchDrain(connection, batches, adminId);
                            stockAfterAllocation = batches.reduce((sum, batch) => sum + Number(batch.availableQty || 0), 0);
                            await connection.query('UPDATE products SET prm = ? WHERE design = ?', [stockAfterAllocation, order.design]);
                        } else {
                            const stockColumn = getStockColumn(order.stockType);
                            const availableStock = Number(product[stockColumn] || 0) + oldApprovedQty;
                            if (availableStock < newRequestedQty) {
                                await connection.rollback();
                                return Response.json({ status: 409, success: false, message: `Sale Order requires ${newRequestedQty} ${order.stockType.toUpperCase()} stock, but only ${availableStock} is available` });
                            }

                            stockAfterAllocation = availableStock - newRequestedQty;
                            await connection.query(`UPDATE products SET ${stockColumn} = ? WHERE design = ?`, [stockAfterAllocation, order.design]);
                        }

                        await connection.query(
                            `UPDATE orders
                             SET requestedQty = ?, approvedQty = ?, productionQty = 0, status = 'SaleOrder', notes = ?, modifiedOn = ?
                             WHERE id = ?`,
                            [newRequestedQty, newRequestedQty, notesToSave, actionDate, orderId]
                        );
                        await recordOrderAction(connection, {
                            orderId,
                            cartId: order.cartId,
                            actor,
                            actionType: 'SaleOrderModified',
                            actionOn: actionDate,
                            actionNotes: notesToSave,
                        });

                        await connection.commit();
                        return Response.json({
                            status: 200,
                            success: true,
                            message: 'Sale Order updated successfully',
                            data: {
                                orderId,
                                design: order.design,
                                stockType: order.stockType,
                                newRequestedQty,
                                newApprovedQty: newRequestedQty,
                                newProductionQty: 0,
                                status: 'SaleOrder',
                                notes: notesToSave,
                                batchAllocations: batchAllocations.map((entry) => ({ batch: entry.batchId, qty: entry.qty })),
                                waitlistAllocations: [],
                                totalAllocatedQty: 0,
                                stockAfterAllocation,
                                lastActionById: actor.id,
                                lastActionByName: actor.name,
                                lastActionType: 'SaleOrderModified',
                                lastActionOn: actionDate,
                            },
                        });
                    }

                    if (notes !== undefined) {
                        await connection.query(`UPDATE orders SET notes = ? WHERE id = ?`, [notes, orderId]);
                    }

                    if (order.status === "Approved" && order.stockType === 'prm') {

                        const oldRequestedQty = Number(order.requestedQty || 0);
                        const newRequestedQty = Number(toBeApprovedQty || 0);
                        const oldApprovedQty = Number(order.approvedQty || 0);

                        // return the previous allocation to the batches it came from (via the ledger)
                        const releaseResult = await releasePrmToBatches(connection, {
                            orderId,
                            design: order.design,
                            qty: oldApprovedQty,
                            adminId,
                        });

                        // batches are the source of truth for prm availability
                        const batches = await lockPrmBatches(connection, order.design);
                        // when the admin manually picked batches, only their stock counts toward
                        // approvedQty — the rest of the design's stock is off-limits and any
                        // shortfall goes to production instead of being silently backfilled
                        const availableStock = sendAllToProduction
                            ? 0
                            : batchSequence.length > 0
                            ? getManualBatchAvailableStock(batches, batchSequence)
                            : batches.reduce((sum, b) => sum + b.availableQty, 0);

                        const newApprovedQty = Math.min(newRequestedQty, availableStock);
                        const newProductionQty = Math.max(0, newRequestedQty - newApprovedQty);

                        // compare the new requestedQty to oldRequestedQty, if decrease and productionQty > 0, then avoid modifiedOn update.
                        const shouldUpdateModifiedOn = newRequestedQty >= oldRequestedQty || newProductionQty === 0;
                        await connection.query(`UPDATE orders SET requestedQty = ?, approvedQty = ?, productionQty = ?, modifiedOn = ? WHERE id = ?`, [newRequestedQty, newApprovedQty, newProductionQty, shouldUpdateModifiedOn ? actionDate : order.modifiedOn, orderId]);

                        const batchAllocations = drainPrmBatches(batches, newApprovedQty, batchSequence);
                        await recordBatchLedger(connection, { orderId, design: order.design, entries: batchAllocations, allocationType: 'ManualAdjustment', adminId });

                        // Approving/editing one order item must never approve anything else:
                        // stock freed by this edit stays in the batches and is only handed out
                        // when an admin explicitly approves another item.
                        const stockAfterAllocation = batches.reduce((sum, b) => sum + b.availableQty, 0);

                        await persistPrmBatchDrain(connection, batches, adminId);
                        await connection.query(`UPDATE products SET prm = ? WHERE design = ?`, [stockAfterAllocation, order.design]);
                        await recordOrderAction(connection, {
                            orderId,
                            cartId: order.cartId,
                            actor,
                            actionType: 'Modified',
                            actionOn: actionDate,
                            actionNotes: notes,
                        });

                        await connection.commit();

                        // send notification
                        const [nrows1] = await pool.query(`SELECT id, name, relatedTo FROM user where mapTo ='${order.dealerId}'`);

                        var gcmIds = [];
                        // nrows1 has 2 columns one is id which we can add to the gcmIds directly the other is relatedTo which will be comma separated string, lets split and add into gcmIds
                        if(nrows1.length > 0){
                            for (let index = 0; index < nrows1.length; index++) {
                                const element = nrows1[index];
                                gcmIds.push(element.id);
                                if(element.relatedTo){
                                    const relatedIds = element.relatedTo.split(',');
                                    for (let index = 0; index < relatedIds.length; index++) {
                                        const relatedId = relatedIds[index];
                                        gcmIds.push(relatedId);
                                    }
                                }
                            }
                        }

                        // send the notification
                        gcmIds.length > 0 ? await send_notification(`Order is Approved for ${nrows1[0].name}`, gcmIds, 'Multiple') : null;

                        return Response.json({
                            status: 200,
                            success: true,
                            message: "Order item updated successfully",
                            data: {
                                orderId, design: order.design, stockType: order.stockType,
                                newRequestedQty, newApprovedQty, newProductionQty,
                                previousStock: availableStock,
                                batchAllocations: batchAllocations.map((e) => ({ batch: e.batchId, qty: e.qty })),
                                releasedToBatches: releaseResult,
                                waitlistAllocations: [],
                                totalAllocatedQty: 0,
                                stockAfterAllocation,
                            },
                        });
                    }
                    else if (order.status === "Approved") {

                        const oldRequestedQty = Number(order.requestedQty || 0); // requestedQty – old requestedQty = 30
                        const newRequestedQty = Number(toBeApprovedQty || 0); // toBeApprovedQty – new requestedQty = 28
                        const oldApprovedQty = Number(order.approvedQty || 0); // approvedQty – old approvedQty = 10
                        const stockWeGetBack = oldApprovedQty; // If we reduce approved qty, we get back that stock to the available pool
                        
                        let availableStock = Number(product[getStockColumn(order.stockType)] || 0) + stockWeGetBack;

                        const newApprovedQty = Math.min(newRequestedQty, availableStock); // approvedQty – new approvedQty = min(28, 20 + 2) = 22
                        const newProductionQty = Math.max(0, (newRequestedQty - newApprovedQty));
                        const newAvailableStock = availableStock - newApprovedQty;
                        
                        const stockColumn = getStockColumn(order.stockType);

                        // compare the new requestedQty to oldRequestedQty, if decrease and productionQty > 0, then avoid modifiedOn update.
                        const shouldUpdateModifiedOn = newRequestedQty >= oldRequestedQty || newProductionQty === 0;
                        await connection.query(`UPDATE orders SET requestedQty = ?, approvedQty = ?, productionQty = ?, modifiedOn = ? WHERE id = ?`, [newRequestedQty, newApprovedQty, newProductionQty, shouldUpdateModifiedOn ? actionDate : order.modifiedOn, orderId]);

                        // Editing this order item must not approve any other item — stock freed
                        // here goes back to the pool and waits for an explicit admin approval.
                        const stockAfterAllocation = newAvailableStock;

                        await connection.query(`UPDATE products SET ${stockColumn} = ? WHERE design = ?`, [stockAfterAllocation, order.design]);
                        await recordOrderAction(connection, {
                            orderId,
                            cartId: order.cartId,
                            actor,
                            actionType: 'Modified',
                            actionOn: actionDate,
                            actionNotes: notes,
                        });

                        await connection.commit();

                        
                        // send notification
                        const [nrows1] = await connection.execute(`SELECT id, name, relatedTo FROM user where mapTo ='${order.dealerId}'`);
                        connection.release();

                        var gcmIds = [];
                        // nrows1 has 2 columns one is id which we can add to the gcmIds directly the other is relatedTo which will be comma separated string, lets split and add into gcmIds
                        if(nrows1.length > 0){
                            for (let index = 0; index < nrows1.length; index++) {
                                const element = nrows1[index];
                                gcmIds.push(element.id);
                                if(element.relatedTo){
                                    const relatedIds = element.relatedTo.split(',');
                                    for (let index = 0; index < relatedIds.length; index++) {
                                        const relatedId = relatedIds[index];
                                        gcmIds.push(relatedId);
                                    }
                                }
                            }
                        }
                        
                        // send the notification
                        gcmIds.length > 0 ? await send_notification(`Order is Approved for ${nrows1[0].name}`, gcmIds, 'Multiple') : null;


                        return Response.json({
                            status: 200,
                            success: true,
                            message: "Order item updated successfully",
                            data: {
                                orderId, design: order.design, stockType: order.stockType,
                                newRequestedQty, newApprovedQty, newProductionQty,
                                previousStock: availableStock, newAvailableStock,
                                waitlistAllocations: [],
                                totalAllocatedQty: 0,
                                stockAfterAllocation,
                            },
                        });
                    }
                    else if (order.stockType === 'prm') {
                        // batches are the source of truth for prm availability
                        const batches = await lockPrmBatches(connection, order.design);
                        // when the admin manually picked batches, only their stock counts toward
                        // approvedQty — the rest of the design's stock is off-limits and any
                        // shortfall goes to production instead of being silently backfilled
                        const availableStock = sendAllToProduction
                            ? 0
                            : batchSequence.length > 0
                            ? getManualBatchAvailableStock(batches, batchSequence)
                            : batches.reduce((sum, b) => sum + b.availableQty, 0);
                        const requestedQty = Number(order.requestedQty || 0);

                        const approvedQty = Math.min(Number(toBeApprovedQty), availableStock);
                        const productionQty = Math.max(0, Number(toBeApprovedQty) - approvedQty);

                        await connection.query(`UPDATE orders SET approvedQty = ?, productionQty = ?, status = 'Approved', approvedOn = ?, modifiedOn = ? WHERE id = ?`,
                            [approvedQty, productionQty, actionDate, actionDate, orderId]
                        );

                        const batchAllocations = drainPrmBatches(batches, approvedQty, batchSequence);
                        await recordBatchLedger(connection, { orderId, design: order.design, entries: batchAllocations, allocationType: 'InitialApproval', adminId });

                        // Only this order item is approved — leftover batch stock stays available
                        // for other items until an admin approves them explicitly.
                        const stockAfterAllocation = batches.reduce((sum, b) => sum + b.availableQty, 0);

                        await persistPrmBatchDrain(connection, batches, adminId);
                        await connection.query(`UPDATE products SET prm = ? WHERE design = ?`, [stockAfterAllocation, order.design]);
                        await recordOrderAction(connection, {
                            orderId,
                            cartId: order.cartId,
                            actor,
                            actionType: 'Approved',
                            actionOn: actionDate,
                            actionNotes: notes,
                        });

                        await connection.commit();

                        return Response.json({
                            status: 200,
                            success: true,
                            message: "Order item approved successfully",
                            data: {
                                orderId, design: order.design, stockType: order.stockType,
                                requestedQty, approvedQty, productionQty,
                                previousStock: availableStock, remainingStock: stockAfterAllocation,
                                batchAllocations: batchAllocations.map((e) => ({ batch: e.batchId, qty: e.qty })),
                                waitlistAllocations: [],
                                totalAllocatedQty: 0,
                                stockAfterAllocation,
                            },
                        });
                    }
                    else {
                        // 6. Memory Math Calculations
                        const stockColumn = getStockColumn(order.stockType);
                        const availableStock = Number(product[stockColumn] || 0);
                        const requestedQty = Number(order.requestedQty || 0);

                        const approvedQty = Math.min(toBeApprovedQty, availableStock);
                        const productionQty = (approvedQty - availableStock) >= 0 ? (toBeApprovedQty - availableStock) : 0;
                        const remainingStock = approvedQty - availableStock >= 0 ? 0 : availableStock - toBeApprovedQty;

                        // compare the new requestedQty to oldRequestedQty, if decrease and productionQty > 0, then avoid modifiedOn update.
                        await connection.query(`UPDATE orders SET approvedQty = ?, productionQty = ?, status = 'Approved', approvedOn = ?, modifiedOn = ? WHERE id = ?`,
                            [approvedQty, productionQty, actionDate, actionDate, orderId]
                        );

                        // Only this order item is approved — the rest of the stock stays in the
                        // pool for other items until an admin approves them explicitly.
                        const stockAfterAllocation = remainingStock;

                        await connection.query(`UPDATE products SET ${stockColumn} = ? WHERE design = ?`, [stockAfterAllocation, order.design]
                        );
                        await recordOrderAction(connection, {
                            orderId,
                            cartId: order.cartId,
                            actor,
                            actionType: 'Approved',
                            actionOn: actionDate,
                            actionNotes: notes,
                        });

                        await connection.commit();

                        return Response.json({
                            status: 200,
                            success: true,
                            message: "Order item approved successfully",
                            data: {
                                orderId, design: order.design, stockType: order.stockType,
                                requestedQty, approvedQty, productionQty,
                                previousStock: availableStock, remainingStock,
                                waitlistAllocations: [],
                                totalAllocatedQty: 0,
                                stockAfterAllocation,
                            },
                        });
                    }
                } catch (error) {
                    await connection.rollback();
                    return Response.json({
                    status: 500,
                    success: false,
                    message: "Failed to approve order item",
                    error: error.message,
                    });
                } finally {
                    connection.release();
                }
                
            }
            // Reject by admin
            else if (params.ids[1] === "U0.3") {
                var orderId = params.ids[2];
                var adminId = params.ids[4];
                var actionDate = params.ids[5];
                const notes = getOrderNotes(request);

                if (!orderId) {
                return Response.json({
                    status: 400,
                    success: false,
                    message: "orderId is required",
                });
                }

                const rejectConnection = await pool.getConnection();
                try {
                    await rejectConnection.beginTransaction();

                    // if existing status is Approved or Cancelled or Rejected, then update modifiedOn column else update approvedOn column
                    const [existingRows] = await rejectConnection.query(`SELECT * FROM orders WHERE id = ? AND isDeleted = 0 FOR UPDATE`, [orderId]);

                    if (existingRows.length === 0) {
                    await rejectConnection.rollback();
                    return Response.json({
                        status: 404,
                        success: false,
                        message: "Order item not found",
                    });
                    }

                    const existingOrder = existingRows[0];
                    const currentStatus = existingOrder.status;
                    let waitlistAllocations = [];

                    if (currentStatus === 'SaleOrder' || currentStatus === 'Dispatched') {
                        await rejectConnection.rollback();
                        return Response.json({
                            status: 409,
                            success: false,
                            message: 'Sale Orders must be rejected through the dedicated Sale Order reversal action',
                        });
                    }

                    const actor = await resolveOrderActionActor(rejectConnection, adminId);
                    if (!actor) {
                        await rejectConnection.rollback();
                        return Response.json({ status: 400, success: false, message: "A valid active user is required to take order actions" });
                    }

                    if (notes !== undefined) {
                        await rejectConnection.query(`UPDATE orders SET notes = ? WHERE id = ?`, [notes, orderId]);
                    }

                    if (["Approved"].includes(currentStatus)) {

                        await rejectConnection.query(`UPDATE orders SET status = 'Rejected', productionQty = 0, modifiedOn = ? WHERE id = ? AND isDeleted = 0`, [actionDate, orderId]);

                        // if approvedQty > 0, return that stock to the available pool. It is NOT
                        // handed to other orders — no order is ever approved without an admin
                        // explicitly approving it.
                        const releasedQty = Number(existingOrder.approvedQty || 0);
                        if (releasedQty > 0) {
                            if (existingOrder.stockType === 'prm') {
                                // return the reserved qty to the batches it came from
                                await releasePrmToBatches(rejectConnection, { orderId, design: existingOrder.design, qty: releasedQty, adminId });
                                const batches = await lockPrmBatches(rejectConnection, existingOrder.design);
                                const remainingStock = batches.reduce((sum, b) => sum + b.availableQty, 0);
                                await rejectConnection.query(`UPDATE products SET prm = ? WHERE design = ?`, [remainingStock, existingOrder.design]);
                            }
                            else {
                                const stockColumn = getStockColumn(existingOrder.stockType);
                                await rejectConnection.query(`UPDATE products SET ${stockColumn} = ${stockColumn} + ? WHERE design = ?`, [releasedQty, existingOrder.design]);
                            }
                        }
                    }
                    else {
                        await rejectConnection.query(`UPDATE orders SET status = 'Rejected', productionQty = 0, approvedOn = ?, modifiedOn = ? WHERE id = ? AND isDeleted = 0`, [actionDate, actionDate, orderId]);
                    }

                    await recordOrderAction(rejectConnection, {
                        orderId,
                        cartId: existingOrder.cartId,
                        actor,
                        actionType: 'Rejected',
                        actionOn: actionDate,
                        actionNotes: notes,
                    });

                    await rejectConnection.commit();

                    // send notification
                        const [nrows1] = await pool.query(`SELECT id, name, relatedTo FROM user where mapTo ='${existingOrder.dealerId}'`);

                        var gcmIds = [];
                        // nrows1 has 2 columns one is id which we can add to the gcmIds directly the other is relatedTo which will be comma separated string, lets split and add into gcmIds
                        if(nrows1.length > 0){
                            for (let index = 0; index < nrows1.length; index++) {
                                const element = nrows1[index];
                                gcmIds.push(element.id);
                                if(element.relatedTo){
                                    const relatedIds = element.relatedTo.split(',');
                                    for (let index = 0; index < relatedIds.length; index++) {
                                        const relatedId = relatedIds[index];
                                        gcmIds.push(relatedId);
                                    }
                                }
                            }
                        }

                        // send the notification
                        gcmIds.length > 0 ? await send_notification(`Order is Rejected for ${nrows1[0].name}`, gcmIds, 'Multiple') : null;

                    return Response.json({
                        status: 200,
                        success: true,
                        message: "Order item rejected successfully",
                        data: {
                            orderId,
                            design: existingOrder.design,
                            approvedQty: Number(existingOrder.approvedQty || 0),
                            productionQty: 0,
                            waitlistAllocations,
                        },
                    });
                } catch (error) {
                    await rejectConnection.rollback();
                    return Response.json({
                        status: 500,
                        success: false,
                        message: "Failed to reject order item"+error.message,
                        error: error.message,
                    });
                } finally {
                    rejectConnection.release();
                }
            }
            // Mark as Out of Stock by Admin
            else if (params.ids[1] === "U0.31") {
                var orderId = params.ids[2];
                var adminId = params.ids[4];
                var actionDate = params.ids[5];
                const notes = getOrderNotes(request);

                if (!orderId) {
                return Response.json({
                    status: 400,
                    success: false,
                    message: "orderId is required",
                });
                }

                const oosConnection = await pool.getConnection();
                try {
                    await oosConnection.beginTransaction();

                    // if existing status is Approved or Cancelled or Rejected, then update modifiedOn column else update approvedOn column
                    const [existingRows] = await oosConnection.query(`SELECT * FROM orders WHERE id = ? AND isDeleted = 0 FOR UPDATE`, [orderId]);

                    if (existingRows.length === 0) {
                    await oosConnection.rollback();
                    return Response.json({
                        status: 404,
                        success: false,
                        message: "Order item not found",
                    });
                    }

                    const existingOrder = existingRows[0];
                    const currentStatus = existingOrder.status;
                    let waitlistAllocations = [];

                    if (currentStatus === 'Dispatched') {
                        await oosConnection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Dispatched order items are read-only' });
                    }

                    const actor = await resolveOrderActionActor(oosConnection, adminId);
                    if (!actor) {
                        await oosConnection.rollback();
                        return Response.json({ status: 400, success: false, message: "A valid active user is required to take order actions" });
                    }

                    if (notes !== undefined) {
                        await oosConnection.query(`UPDATE orders SET notes = ? WHERE id = ?`, [notes, orderId]);
                    }

                    if (["Approved"].includes(currentStatus)) {

                        await oosConnection.query(`UPDATE orders SET status = 'OutOfStock', approvedQty = 0, productionQty = 0, modifiedOn = ? WHERE id = ? AND isDeleted = 0`, [actionDate, orderId]);

                        // if approvedQty > 0, return that stock to the available pool. It is NOT
                        // handed to other orders — no order is ever approved without an admin
                        // explicitly approving it.
                        const releasedQty = Number(existingOrder.approvedQty || 0);
                        if (releasedQty > 0) {
                            if (existingOrder.stockType === 'prm') {
                                // return the reserved qty to the batches it came from
                                await releasePrmToBatches(oosConnection, { orderId, design: existingOrder.design, qty: releasedQty, adminId });
                                const batches = await lockPrmBatches(oosConnection, existingOrder.design);
                                const remainingStock = batches.reduce((sum, b) => sum + b.availableQty, 0);
                                await oosConnection.query(`UPDATE products SET prm = ? WHERE design = ?`, [remainingStock, existingOrder.design]);
                            }
                            else {
                                const stockColumn = getStockColumn(existingOrder.stockType);
                                await oosConnection.query(`UPDATE products SET ${stockColumn} = ${stockColumn} + ? WHERE design = ?`, [releasedQty, existingOrder.design]);
                            }
                        }
                    }
                    else {
                        await oosConnection.query(`UPDATE orders SET status = 'OutOfStock', productionQty = 0, approvedQty = 0, approvedOn = ?, modifiedOn = ? WHERE id = ? AND isDeleted = 0`, [actionDate, actionDate, orderId]);
                    }

                    await recordOrderAction(oosConnection, {
                        orderId,
                        cartId: existingOrder.cartId,
                        actor,
                        actionType: 'OutOfStock',
                        actionOn: actionDate,
                        actionNotes: notes,
                    });

                    await oosConnection.commit();

                    return Response.json({
                        status: 200,
                        success: true,
                        message: "Order item is Out of Stock",
                        data: {
                            orderId,
                            design: existingOrder.design,
                            approvedQty: 0,
                            productionQty: 0,
                            waitlistAllocations,
                        },
                    });
                } catch (error) {
                    await oosConnection.rollback();
                    return Response.json({
                        status: 500,
                        success: false,
                        message: "Failed to mark order item"+error.message,
                        error: error.message,
                    });
                } finally {
                    oosConnection.release();
                }
            }
            // soft delete
            else if (params.ids[1] === "U0.4") {
                try {
                    var orderId = params.ids[2];
                    var actionDate = params.ids[3];
                    const actorId = new URL(request.url).searchParams.get('actorId');

                    if (!orderId) {
                    return Response.json({
                        status: 400,
                        success: false,
                        message: "orderId is required",
                    });
                    }

                    await connection.beginTransaction();
                    const [orderRows] = await connection.query(
                        `SELECT id, cartId, userId FROM orders WHERE id = ? AND isDeleted = 0 FOR UPDATE`,
                        [orderId]
                    );
                    // Installed app versions do not send actorId. They only offer Delete to the
                    // person who placed the order, so the action is recorded against them.
                    const actor = await resolveOrderActionActor(connection, actorId || orderRows[0]?.userId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: "A valid active user is required to take order actions" });
                    }

                    const [result] = await connection.query(
                        `UPDATE orders
                         SET status = 'Deleted', isDeleted = 1, modifiedOn = ?
                         WHERE id = ?
                         AND isDeleted = 0
                         AND status NOT IN ('Approved', 'Deleted', 'Rejected', 'Cancelled', 'Dispatched')`,
                        [actionDate, orderId]
                    );

                    if (result.affectedRows === 0) {
                    await connection.rollback();
                    return Response.json({
                        status: 409,
                        success: false,
                        message: "Order item could not be deleted or is already processed",
                    });
                    }

                    await recordOrderAction(connection, {
                        orderId,
                        cartId: orderRows[0]?.cartId,
                        actor,
                        actionType: 'Deleted',
                        actionOn: actionDate,
                    });
                    await connection.commit();

                    return Response.json({
                    status: 200,
                    success: true,
                    message: "Order item deleted successfully",
                    data: { orderId },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({
                    status: 500,
                    success: false,
                    message: "Failed to delete order item",
                    error: error.message,
                    });
                } finally {
                    connection.release();
                }
            }
            // Mark all order items of a cart as Sale Order
            // /U0.5/$cartId/$adminId/$actionDate
            else if (params.ids[1] === "U0.5") {
                var cartId = decodeURIComponent(params.ids[2] || '');
                var adminId = params.ids[3];
                var actionDate = params.ids[4];

                if (!cartId) {
                return Response.json({
                    status: 400,
                    success: false,
                    message: "cartId is required",
                });
                }

                const saleOrderConnection = await pool.getConnection();
                try {
                    await saleOrderConnection.beginTransaction();

                    const [items] = await saleOrderConnection.query(
                        `SELECT id, cartId, dealerId, status, productionQty FROM orders WHERE cartId = ? AND isDeleted = 0 FOR UPDATE`,
                        [cartId]
                    );

                    if (items.length === 0) {
                        await saleOrderConnection.rollback();
                        return Response.json({
                            status: 404,
                            success: false,
                            message: "No order items found for this cart",
                        });
                    }

                    // a cart qualifies only when at least one item is Approved
                    // and no item is still awaiting review (Submitted)
                    if (!items.some((item) => item.status === 'Approved')) {
                        await saleOrderConnection.rollback();
                        return Response.json({
                            status: 409,
                            success: false,
                            message: "Cart has no approved items to mark as Sale Order",
                        });
                    }

                    if (items.some((item) => item.status === 'Submitted' || item.status === 'InReview')) {
                        await saleOrderConnection.rollback();
                        return Response.json({
                            status: 409,
                            success: false,
                            message: "Cart still has pending items awaiting review",
                        });
                    }

                    const actor = await resolveOrderActionActor(saleOrderConnection, adminId);
                    if (!actor) {
                        await saleOrderConnection.rollback();
                        return Response.json({ status: 400, success: false, message: "A valid active user is required to take order actions" });
                    }

                    // flip every live item to SaleOrder and clear pending production;
                    // Cancelled/Rejected items keep their status but any leftover
                    // productionQty is still cleared
                    const [result] = await saleOrderConnection.query(
                        `UPDATE orders SET status = 'SaleOrder', productionQty = 0, modifiedOn = ? WHERE cartId = ? AND isDeleted = 0 AND status NOT IN ('Cancelled', 'Rejected', 'Dispatched')`,
                        [actionDate, cartId]
                    );

                    await saleOrderConnection.query(
                        `UPDATE orders SET productionQty = 0, modifiedOn = ? WHERE cartId = ? AND isDeleted = 0 AND status <> 'Dispatched' AND productionQty > 0`,
                        [actionDate, cartId]
                    );

                    for (const item of items.filter((item) => !['Cancelled', 'Rejected', 'Dispatched'].includes(item.status))) {
                        await recordOrderAction(saleOrderConnection, {
                            orderId: item.id,
                            cartId: item.cartId,
                            actor,
                            actionType: 'SaleOrder',
                            actionOn: actionDate,
                        });
                    }

                    await saleOrderConnection.commit();

                    // send notification
                    const [nrows1] = await pool.query(`SELECT id, name, relatedTo FROM user where mapTo ='${items[0].dealerId}'`);

                    var gcmIds = [];
                    // nrows1 has 2 columns one is id which we can add to the gcmIds directly the other is relatedTo which will be comma separated string, lets split and add into gcmIds
                    if(nrows1.length > 0){
                        for (let index = 0; index < nrows1.length; index++) {
                            const element = nrows1[index];
                            gcmIds.push(element.id);
                            if(element.relatedTo){
                                const relatedIds = element.relatedTo.split(',');
                                for (let index = 0; index < relatedIds.length; index++) {
                                    const relatedId = relatedIds[index];
                                    gcmIds.push(relatedId);
                                }
                            }
                        }
                    }

                    // send the notification
                    gcmIds.length > 0 ? await send_notification(`Order is marked as Sale Order for ${nrows1[0].name}`, gcmIds, 'Multiple') : null;

                    return Response.json({
                        status: 200,
                        success: true,
                        message: "Cart marked as Sale Order",
                        data: {
                            cartId,
                            totalItems: items.length,
                            updatedItems: result.affectedRows,
                        },
                    });
                } catch (error) {
                    await saleOrderConnection.rollback();
                    return Response.json({
                        status: 500,
                        success: false,
                        message: "Failed to mark cart as Sale Order "+error.message,
                        error: error.message,
                    });
                } finally {
                    saleOrderConnection.release();
                }
            }
            // get the prm batch allocations currently held by an order
            // /U0.6/$orderId
            else if (params.ids[1] === "U0.6") {
                try {
                    const [rows] = await connection.query(
                        `
                        SELECT psb.batchId, SUM(oba.allocatedQty) AS allocatedQty
                        FROM order_batch_allocations oba
                        JOIN product_stock_batches psb ON psb.id = oba.stockBatchId
                        WHERE oba.orderId = ?
                        AND oba.stockType = 'prm'
                        GROUP BY psb.batchId
                        HAVING allocatedQty > 0
                        ORDER BY MIN(oba.id) ASC
                        `,
                        [params.ids[2]]
                    );
                    connection.release();

                    return Response.json({status: 200, data: rows, message:'Data found!'}, {status: 200})
                } catch (error) {
                    return Response.json({status: 404, message:'No allocations found!'+error}, {status: 200})
                }
            }
            // mark a Submitted order item as InReview when an admin opens it for review
            // /U0.7/$orderId?actorId=$actorId
            else if (params.ids[1] === "U0.7") {
                try {
                    var orderId = params.ids[2];
                    const actorId = new URL(request.url).searchParams.get('actorId');

                    if (!orderId) {
                        return Response.json({
                            status: 400,
                            success: false,
                            message: "orderId is required",
                        });
                    }

                    await connection.beginTransaction();
                    const [ordersForReview] = await connection.query(
                        `SELECT id, cartId FROM orders WHERE id = ? AND isDeleted = 0 AND status = 'Submitted' FOR UPDATE`,
                        [orderId]
                    );
                    const actor = await resolveOrderActionActor(connection, actorId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: "A valid active user is required to take order actions" });
                    }

                    // only a Submitted item moves to InReview; anything else is left untouched
                    const [result] = await connection.query(
                        `UPDATE orders SET status = 'InReview' WHERE id = ? AND isDeleted = 0 AND status = 'Submitted'`,
                        [orderId]
                    );
                    if (result.affectedRows > 0) {
                        await recordOrderAction(connection, {
                            orderId,
                            cartId: ordersForReview[0]?.cartId,
                            actor,
                            actionType: 'InReview',
                            actionOn: new Date(),
                        });
                    }
                    await connection.commit();

                    return Response.json({
                        status: 200,
                        success: true,
                        message: result.affectedRows > 0 ? "Order item marked as InReview" : "Order item not in Submitted status",
                        data: { orderId, updated: result.affectedRows > 0 },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({
                        status: 500,
                        success: false,
                        message: "Failed to mark order item as InReview",
                        error: error.message,
                    });
                }
            }
            // get the recorded action history for one order item
            // /U0.9/$orderId/$role/$userId
            else if (params.ids[1] === "U0.9") {
                try {
                    const orderId = params.ids[2];
                    const role = params.ids[3];
                    const userId = params.ids[4];
                    const isGlobal = ['GlobalAdmin', 'SuperAdmin'].includes(role);
                    const accessSql = isGlobal || !userId
                        ? ''
                        : 'AND (u.relatedTo LIKE ? OR u.id = ? OR o.userId = ? OR o.dealerId = ?)';
                    const values = isGlobal || !userId
                        ? [orderId]
                        : [orderId, `%${userId}%`, userId, userId, userId];

                    const [rows] = await connection.query(
                        `SELECT h.id, h.orderId, h.cartId, h.actionType, h.actorId, h.actorName, h.actionNotes, h.actionOn
                         FROM order_action_history h
                         JOIN orders o ON o.id = h.orderId
                         LEFT JOIN user u ON u.id = o.userId
                         WHERE h.orderId = ? ${accessSql}
                         ORDER BY h.actionOn DESC, h.id DESC`,
                        values
                    );

                    return Response.json({ status: 200, success: true, data: rows });
                } catch (error) {
                    return Response.json({ status: 500, success: false, message: 'Failed to load order action history', error: error.message });
                }
            }
            // Replace an order item's design while preserving its current status.
            // /U0.13/$orderId/$actorId/$design/$actionDate?notes=
            else if (params.ids[1] === "U0.13") {
                const orderId = params.ids[2];
                const actorId = params.ids[3];
                const nextDesign = decodeURIComponent(params.ids[4] || '').trim();
                const actionDate = params.ids[5] || new Date();
                const notes = getOrderNotes(request);

                if (!orderId || !actorId || !nextDesign) {
                    connection.release();
                    return Response.json({ status: 400, success: false, message: 'An order item, active user, and design are required' });
                }

                try {
                    await connection.beginTransaction();

                    const [orderRows] = await connection.query(
                        `SELECT o.id, o.cartId, o.design, o.stockType, o.status, o.requestedQty, o.approvedQty, o.productionQty, o.notes, p.designType
                         FROM orders o
                         LEFT JOIN products p ON p.design = o.design
                         WHERE o.id = ? AND o.isDeleted = 0
                         FOR UPDATE`,
                        [orderId]
                    );
                    const order = orderRows[0];

                    if (!order) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Order item not found' });
                    }
                    if (order.status === 'Dispatched') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Dispatched order items are read-only' });
                    }
                    if (order.design === nextDesign) {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'This design is already selected for the order item' });
                    }

                    const actor = await resolveOrderActionActor(connection, actorId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: 'A valid active user is required to take order actions' });
                    }

                    const [currentProductRows] = await connection.query(
                        `SELECT productId, design, prm, std
                         FROM products
                         WHERE design = ?
                         LIMIT 1
                         FOR UPDATE`,
                        [order.design]
                    );
                    const currentProduct = currentProductRows[0];
                    if (!currentProduct) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Current design is not available' });
                    }

                    const [productRows] = await connection.query(
                        `SELECT productId, design, name, description, size, tags, media, prm, std, designType
                         FROM products
                         WHERE design = ? AND isActive = 1
                         LIMIT 1
                         FOR UPDATE`,
                        [nextDesign]
                    );
                    const product = productRows[0];
                    if (!product) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Selected design is not available' });
                    }
                    if (order.designType && Number(order.designType) !== Number(product.designType)) {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Select a design with the same ATL or VCL type as this basket' });
                    }

                    const [duplicates] = await connection.query(
                        `SELECT id
                         FROM orders
                         WHERE cartId = ? AND design = ? AND stockType = ? AND id <> ? AND isDeleted = 0
                         LIMIT 1
                         FOR UPDATE`,
                        [order.cartId, product.design, order.stockType, order.id]
                    );
                    if (duplicates.length) {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: `This basket already contains a ${order.stockType.toUpperCase()} request for ${product.design}` });
                    }

                    const notesToSave = notes === undefined ? order.notes : notes;
                    const hasReservedStock = ['Approved', 'Modified', 'SaleOrder'].includes(order.status)
                        && Number(order.approvedQty || 0) > 0;
                    const reservedQty = Number(order.approvedQty || 0);
                    let remainingPrm = Number(product.prm || 0);
                    let remainingStd = Number(product.std || 0);
                    let batchAllocations = [];

                    if (hasReservedStock) {
                        if (order.stockType === 'prm') {
                            await releasePrmToBatches(connection, {
                                orderId,
                                design: order.design,
                                qty: reservedQty,
                                adminId: actor.id,
                            });
                            const oldBatches = await lockPrmBatches(connection, order.design);
                            const oldRemainingPrm = oldBatches.reduce((sum, batch) => sum + Number(batch.availableQty || 0), 0);
                            await connection.query('UPDATE products SET prm = ? WHERE design = ?', [oldRemainingPrm, order.design]);
                        } else {
                            const stockColumn = getStockColumn(order.stockType);
                            await connection.query(
                                `UPDATE products SET ${stockColumn} = ${stockColumn} + ? WHERE design = ?`,
                                [reservedQty, order.design]
                            );
                        }

                        if (order.stockType === 'prm') {
                            const targetAvailableStd = Number(product.std || 0);
                            if (targetAvailableStd < reservedQty) {
                                await connection.rollback();
                                return Response.json({ status: 409, success: false, message: `Replacement design requires ${reservedQty} STD stock, but only ${targetAvailableStd} is available` });
                            }
                            remainingStd = targetAvailableStd - reservedQty;
                            await connection.query('UPDATE products SET std = ? WHERE design = ?', [remainingStd, product.design]);
                        } else {
                            const targetBatches = await lockPrmBatches(connection, product.design);
                            const targetAvailablePrm = targetBatches.reduce((sum, batch) => sum + Number(batch.availableQty || 0), 0);
                            if (targetAvailablePrm < reservedQty) {
                                await connection.rollback();
                                return Response.json({ status: 409, success: false, message: `Replacement design requires ${reservedQty} PRM stock, but only ${targetAvailablePrm} is available` });
                            }
                            batchAllocations = drainPrmBatches(targetBatches, reservedQty, []);
                            await recordBatchLedger(connection, {
                                orderId,
                                design: product.design,
                                entries: batchAllocations,
                                allocationType: 'DesignChanged',
                                adminId: actor.id,
                            });
                            await persistPrmBatchDrain(connection, targetBatches, actor.id);
                            remainingPrm = targetBatches.reduce((sum, batch) => sum + Number(batch.availableQty || 0), 0);
                            await connection.query('UPDATE products SET prm = ? WHERE design = ?', [remainingPrm, product.design]);
                        }
                    }

                    await connection.query(
                        `UPDATE orders
                         SET design = ?, notes = ?, modifiedOn = ?
                         WHERE id = ?`,
                        [product.design, notesToSave, actionDate, order.id]
                    );
                    await recordOrderAction(connection, {
                        orderId: order.id,
                        cartId: order.cartId,
                        actor,
                        actionType: 'DesignChanged',
                        actionOn: actionDate,
                        actionNotes: notesToSave,
                    });

                    await connection.commit();
                    return Response.json({
                        status: 200,
                        success: true,
                        message: 'Requested design updated',
                        data: {
                            orderId: order.id,
                            design: product.design,
                            product,
                            remainingPrm,
                            remainingStd,
                            batchAllocations: batchAllocations.map((entry) => ({ batch: entry.batchId, qty: entry.qty })),
                            notes: notesToSave,
                            lastActionById: actor.id,
                            lastActionByName: actor.name,
                            lastActionType: 'DesignChanged',
                            lastActionOn: actionDate,
                        },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({ status: 500, success: false, message: 'Failed to update the requested design', error: error.message });
                } finally {
                    connection.release();
                }
            }
            // update notes without changing the order status or stock allocation
            // /U0.14/$orderId/$actorId/$actionDate?notes=
            else if (params.ids[1] === "U0.14") {
                const orderId = params.ids[2];
                const actorId = params.ids[3];
                const actionDate = params.ids[4] || new Date();
                const notes = getOrderNotes(request);

                if (!orderId || !actorId || notes === undefined) {
                    connection.release();
                    return Response.json({ status: 400, success: false, message: 'An order item, active user, and notes value are required' });
                }

                try {
                    await connection.beginTransaction();
                    const [orderRows] = await connection.query(
                        `SELECT id, cartId, status
                         FROM orders
                         WHERE id = ? AND isDeleted = 0
                         FOR UPDATE`,
                        [orderId]
                    );
                    const order = orderRows[0];
                    if (!order) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Order item not found' });
                    }

                    if (order.status === 'Dispatched') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Dispatched order items are read-only' });
                    }

                    const actor = await resolveOrderActionActor(connection, actorId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: 'A valid active user is required to take order actions' });
                    }

                    await connection.query(
                        'UPDATE orders SET notes = ?, modifiedOn = ? WHERE id = ?',
                        [notes, actionDate, order.id]
                    );
                    await recordOrderAction(connection, {
                        orderId: order.id,
                        cartId: order.cartId,
                        actor,
                        actionType: 'NotesUpdated',
                        actionOn: actionDate,
                        actionNotes: notes,
                    });

                    await connection.commit();
                    return Response.json({
                        status: 200,
                        success: true,
                        message: 'Notes updated',
                        data: {
                            orderId: order.id,
                            notes,
                            lastActionById: actor.id,
                            lastActionByName: actor.name,
                            lastActionType: 'NotesUpdated',
                            lastActionOn: actionDate,
                        },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({ status: 500, success: false, message: 'Failed to update notes', error: error.message });
                } finally {
                    connection.release();
                }
            }
            // mark one approved order item as Sale Order without changing its cart peers
            // /U0.15/$orderId/$actorId/$actionDate
            else if (params.ids[1] === "U0.15") {
                const orderId = params.ids[2];
                const actorId = params.ids[3];
                const actionDate = params.ids[4] || new Date();

                if (!orderId || !actorId) {
                    connection.release();
                    return Response.json({ status: 400, success: false, message: 'An order item and active user are required' });
                }

                try {
                    await connection.beginTransaction();

                    const [orderRows] = await connection.query(
                        `SELECT id, cartId, design, status
                         FROM orders
                         WHERE id = ? AND isDeleted = 0
                         FOR UPDATE`,
                        [orderId]
                    );
                    const order = orderRows[0];

                    if (!order) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Order item not found' });
                    }
                    if (order.status !== 'Approved') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Only approved order items can be marked as Sale Order' });
                    }

                    const actor = await resolveOrderActionActor(connection, actorId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: 'A valid active user is required to take order actions' });
                    }

                    await connection.query(
                        `UPDATE orders
                         SET status = 'SaleOrder', productionQty = 0, modifiedOn = ?
                         WHERE id = ? AND isDeleted = 0`,
                        [actionDate, order.id]
                    );
                    await recordOrderAction(connection, {
                        orderId: order.id,
                        cartId: order.cartId,
                        actor,
                        actionType: 'SaleOrder',
                        actionOn: actionDate,
                    });

                    await connection.commit();
                    return Response.json({
                        status: 200,
                        success: true,
                        message: 'Order item marked as Sale Order',
                        data: {
                            orderId: order.id,
                            cartId: order.cartId,
                            status: 'SaleOrder',
                            productionQty: 0,
                            modifiedOn: actionDate,
                            lastActionById: actor.id,
                            lastActionByName: actor.name,
                            lastActionType: 'SaleOrder',
                            lastActionOn: actionDate,
                        },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({ status: 500, success: false, message: 'Failed to mark order item as Sale Order', error: error.message });
                } finally {
                    connection.release();
                }
            }
            // Reject one Sale Order item and return its reserved stock.
            // /U0.17/$orderId/$actorId/$actionDate?reason=
            else if (params.ids[1] === "U0.17") {
                const orderId = params.ids[2];
                const actorId = params.ids[3];
                const actionDate = params.ids[4] || new Date();
                const reason = (new URL(request.url).searchParams.get('reason') || '').trim().slice(0, 2000);

                if (!orderId || !actorId || !reason) {
                    connection.release();
                    return Response.json({
                        status: 400,
                        success: false,
                        message: 'An order item, active administrator, and rejection reason are required',
                    });
                }

                try {
                    await connection.beginTransaction();

                    const [actorRows] = await connection.query(
                        `SELECT id, name, role
                         FROM user
                         WHERE id = ? AND isActive = 1
                         LIMIT 1`,
                        [actorId]
                    );
                    const actor = actorRows[0];

                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: 'A valid active user is required to take order actions' });
                    }
                    if (!['GlobalAdmin', 'SuperAdmin'].includes(actor.role)) {
                        await connection.rollback();
                        return Response.json({ status: 403, success: false, message: 'Only administrators can reject Sale Orders' });
                    }

                    const [orderRows] = await connection.query(
                        `SELECT id, cartId, design, stockType, status, approvedQty
                         FROM orders
                         WHERE id = ? AND isDeleted = 0
                         FOR UPDATE`,
                        [orderId]
                    );
                    const order = orderRows[0];

                    if (!order) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Order item not found' });
                    }
                    if (order.status !== 'SaleOrder') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Only Sale Order items can be rejected with this action' });
                    }

                    const [productRows] = await connection.query(
                        `SELECT productId
                         FROM products
                         WHERE design = ?
                         LIMIT 1
                         FOR UPDATE`,
                        [order.design]
                    );
                    if (productRows.length === 0) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Product not found for this Sale Order item' });
                    }

                    const releasedQty = Number(order.approvedQty || 0);
                    let releasedBatches = [];

                    if (releasedQty > 0) {
                        if (order.stockType === 'prm') {
                            const releaseResult = await releasePrmToBatches(connection, {
                                orderId: order.id,
                                design: order.design,
                                qty: releasedQty,
                                adminId: actor.id,
                            });
                            const batches = await lockPrmBatches(connection, order.design);
                            const availablePrm = batches.reduce((sum, batch) => sum + Number(batch.availableQty || 0), 0);
                            await connection.query('UPDATE products SET prm = ? WHERE design = ?', [availablePrm, order.design]);
                            releasedBatches = releaseResult.released;
                        }
                        else {
                            const stockColumn = getStockColumn(order.stockType);
                            await connection.query(
                                `UPDATE products SET ${stockColumn} = ${stockColumn} + ? WHERE design = ?`,
                                [releasedQty, order.design]
                            );
                        }
                    }

                    await connection.query(
                        `UPDATE orders
                         SET status = 'Rejected', productionQty = 0, modifiedOn = ?
                         WHERE id = ? AND isDeleted = 0`,
                        [actionDate, order.id]
                    );
                    await recordOrderAction(connection, {
                        orderId: order.id,
                        cartId: order.cartId,
                        actor,
                        actionType: 'SaleOrderRejected',
                        actionOn: actionDate,
                        actionNotes: reason,
                    });

                    await connection.commit();
                    return Response.json({
                        status: 200,
                        success: true,
                        message: 'Sale Order item rejected and reserved stock returned',
                        data: {
                            orderId: order.id,
                            cartId: order.cartId,
                            status: 'Rejected',
                            approvedQty: releasedQty,
                            productionQty: 0,
                            releasedQty,
                            releasedBatches,
                            modifiedOn: actionDate,
                            lastActionById: actor.id,
                            lastActionByName: actor.name,
                            lastActionType: 'SaleOrderRejected',
                            lastActionOn: actionDate,
                        },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({ status: 500, success: false, message: 'Failed to reject Sale Order item', error: error.message });
                } finally {
                    connection.release();
                }
            }
            // Dispatch a single Sale Order without changing its stock reservations.
            else if (params.ids[1] === 'U0.18') {
                const orderId = params.ids[2];
                const actorId = params.ids[3];
                try {
                    await connection.beginTransaction();
                    const [actors] = await connection.query(
                        'SELECT id, name, role FROM user WHERE id = ? AND isActive = 1 LIMIT 1',
                        [actorId || '']
                    );
                    const actor = actors[0];
                    if (!actor || !['GlobalAdmin', 'SuperAdmin'].includes(actor.role)) {
                        await connection.rollback();
                        return Response.json({ status: 403, success: false, message: 'An active administrator is required to dispatch orders' }, { status: 403 });
                    }
                    const [orders] = await connection.query(
                        'SELECT id, cartId, status FROM orders WHERE id = ? AND isDeleted = 0 FOR UPDATE',
                        [orderId || '']
                    );
                    const order = orders[0];
                    if (!order || order.status !== 'SaleOrder') {
                        await connection.rollback();
                        return Response.json({ status: order ? 409 : 404, success: false, message: order ? 'Only Sale Order items can be dispatched' : 'Order item not found' });
                    }
                    const [[clock]] = await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS actionOn");
                    await connection.query("UPDATE orders SET status = 'Dispatched', modifiedOn = ? WHERE id = ?", [clock.actionOn, order.id]);
                    await recordOrderAction(connection, { orderId: order.id, cartId: order.cartId, actor, actionType: 'Dispatched', actionOn: clock.actionOn });
                    await connection.commit();
                    return Response.json({ status: 200, success: true, message: 'Order item dispatched', data: {
                        orderId: order.id, modifiedOn: clock.actionOn, lastActionOn: clock.actionOn,
                        lastActionById: actor.id, lastActionByName: actor.name, lastActionType: 'Dispatched',
                    } });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({ status: 500, success: false, message: 'Failed to dispatch order item' });
                } finally {
                    connection.release();
                }
            }
            // Dispatch every Sale Order item of a cart at once, without changing stock reservations.
            // Items in other statuses are left as they are. All or nothing.
            // /U0.18.1/$cartId/$actorId
            else if (params.ids[1] === 'U0.18.1') {
                const cartId = decodeURIComponent(params.ids[2] || '');
                const actorId = params.ids[3];
                try {
                    await connection.beginTransaction();
                    const [actors] = await connection.query(
                        'SELECT id, name, role FROM user WHERE id = ? AND isActive = 1 LIMIT 1',
                        [actorId || '']
                    );
                    const actor = actors[0];
                    if (!actor || !['GlobalAdmin', 'SuperAdmin'].includes(actor.role)) {
                        await connection.rollback();
                        return Response.json({ status: 403, success: false, message: 'An active administrator is required to dispatch orders' }, { status: 403 });
                    }
                    const [items] = await connection.query(
                        'SELECT id, cartId, status FROM orders WHERE cartId = ? AND isDeleted = 0 FOR UPDATE',
                        [cartId]
                    );
                    if (items.length === 0) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Order not found' });
                    }
                    const saleOrderItems = items.filter((item) => item.status === 'SaleOrder');
                    if (saleOrderItems.length === 0) {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'This order has no Sale Order items to dispatch' });
                    }
                    const [[clock]] = await connection.query("SELECT DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS actionOn");
                    const ids = saleOrderItems.map((item) => item.id);
                    await connection.query("UPDATE orders SET status = 'Dispatched', modifiedOn = ? WHERE id IN (?)", [clock.actionOn, ids]);
                    for (const item of saleOrderItems) {
                        await recordOrderAction(connection, { orderId: item.id, cartId: item.cartId, actor, actionType: 'Dispatched', actionOn: clock.actionOn });
                    }
                    await connection.commit();
                    return Response.json({ status: 200, success: true, message: `${ids.length} order item${ids.length === 1 ? '' : 's'} dispatched`, data: {
                        cartId, orderIds: ids, skipped: items.length - ids.length,
                        modifiedOn: clock.actionOn, lastActionOn: clock.actionOn,
                        lastActionById: actor.id, lastActionByName: actor.name, lastActionType: 'Dispatched',
                    } });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({ status: 500, success: false, message: 'Failed to dispatch order' });
                } finally {
                    connection.release();
                }
            }
            // change a PRM order item to STD when its full requested quantity is available
            // /U0.11/$orderId/$actorId/$actionDate?notes=
            else if (params.ids[1] === "U0.11") {
                const orderId = params.ids[2];
                const actorId = params.ids[3];
                const actionDate = params.ids[4] || new Date();
                const notes = getOrderNotes(request);

                if (!orderId || !actorId) {
                    connection.release();
                    return Response.json({ status: 400, success: false, message: 'An order item and active user are required' });
                }

                try {
                    await connection.beginTransaction();

                    const [orderRows] = await connection.query(
                        `SELECT id, cartId, design, stockType, status, requestedQty, approvedQty, productionQty, notes
                         FROM orders
                         WHERE id = ? AND isDeleted = 0
                         FOR UPDATE`,
                        [orderId]
                    );
                    const order = orderRows[0];

                    if (!order) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Order item not found' });
                    }
                    if (order.status === 'Dispatched') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Dispatched order items are read-only' });
                    }
                    if (order.stockType !== 'prm') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Only PRM order items can be changed to STD' });
                    }
                    const actor = await resolveOrderActionActor(connection, actorId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: 'A valid active user is required to take order actions' });
                    }

                    const [productRows] = await connection.query(
                        'SELECT productId, design, prm, std FROM products WHERE design = ? FOR UPDATE',
                        [order.design]
                    );
                    const product = productRows[0];
                    if (!product) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Product not found' });
                    }

                    const requestedQty = Number(order.requestedQty || 0);
                    const availableStd = Number(product.std || 0);
                    if (availableStd < requestedQty) {
                        await connection.rollback();
                        return Response.json({
                            status: 409,
                            success: false,
                            message: `STD stock must be at least ${requestedQty} to change this order`,
                        });
                    }

                    // Only these statuses still hold the approved stock. Rejected
                    // legacy rows can retain approvedQty after their stock was returned.
                    const hasReservedStock = ['Approved', 'Modified', 'SaleOrder'].includes(order.status)
                        && Number(order.approvedQty || 0) > 0;
                    const notesToSave = notes === undefined ? order.notes : notes;
                    let remainingPrm = Number(product.prm || 0);
                    let remainingStd = availableStd;
                    let releasedToBatches = [];

                    if (hasReservedStock) {
                        const releaseResult = await releasePrmToBatches(connection, {
                            orderId,
                            design: order.design,
                            qty: Number(order.approvedQty || 0),
                            adminId: actor.id,
                        });
                        releasedToBatches = releaseResult.released;

                        const [batchTotals] = await connection.query(
                            `SELECT COALESCE(SUM(availableQty), 0) AS availableQty
                             FROM product_stock_batches
                             WHERE design = ? AND stockType = 'prm'`,
                            [order.design]
                        );
                        remainingPrm = Number(batchTotals[0]?.availableQty || 0);
                        remainingStd = availableStd - requestedQty;

                        await connection.query(
                            `UPDATE orders
                             SET stockType = 'std', approvedQty = ?, productionQty = 0, notes = ?, modifiedOn = ?
                             WHERE id = ?`,
                            [requestedQty, notesToSave, actionDate, orderId]
                        );
                        await connection.query(
                            'UPDATE products SET prm = ?, std = ? WHERE design = ?',
                            [remainingPrm, remainingStd, order.design]
                        );
                    } else {
                        await connection.query(
                            `UPDATE orders
                             SET stockType = 'std', notes = ?, modifiedOn = ?
                             WHERE id = ?`,
                            [notesToSave, actionDate, orderId]
                        );
                    }

                    await recordOrderAction(connection, {
                        orderId,
                        cartId: order.cartId,
                        actor,
                        actionType: 'StockTypeChanged',
                        actionOn: actionDate,
                        actionNotes: notesToSave,
                    });

                    await connection.commit();

                    return Response.json({
                        status: 200,
                        success: true,
                        message: 'Order item changed from PRM to STD',
                        data: {
                            orderId,
                            design: order.design,
                            stockType: 'std',
                            status: order.status,
                            requestedQty,
                            approvedQty: hasReservedStock ? requestedQty : Number(order.approvedQty || 0),
                            productionQty: hasReservedStock ? 0 : Number(order.productionQty || 0),
                            wasApproved: hasReservedStock,
                            remainingStd,
                            remainingPrm,
                            releasedToBatches,
                        },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({
                        status: 500,
                        success: false,
                        message: 'Failed to change the order item to STD',
                        error: error.message,
                    });
                } finally {
                    connection.release();
                }
            }
            // change an STD order item to PRM when its full requested quantity is available in active PRM batches
            // /U0.12/$orderId/$actorId/$actionDate?notes=
            else if (params.ids[1] === "U0.12") {
                const orderId = params.ids[2];
                const actorId = params.ids[3];
                const actionDate = params.ids[4] || new Date();
                const notes = getOrderNotes(request);

                if (!orderId || !actorId) {
                    connection.release();
                    return Response.json({ status: 400, success: false, message: 'An order item and active user are required' });
                }

                try {
                    await connection.beginTransaction();

                    const [orderRows] = await connection.query(
                        `SELECT id, cartId, design, stockType, status, requestedQty, approvedQty, productionQty, notes
                         FROM orders
                         WHERE id = ? AND isDeleted = 0
                         FOR UPDATE`,
                        [orderId]
                    );
                    const order = orderRows[0];

                    if (!order) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Order item not found' });
                    }
                    if (order.status === 'Dispatched') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Dispatched order items are read-only' });
                    }
                    if (order.stockType !== 'std') {
                        await connection.rollback();
                        return Response.json({ status: 409, success: false, message: 'Only STD order items can be changed to PRM' });
                    }
                    const actor = await resolveOrderActionActor(connection, actorId);
                    if (!actor) {
                        await connection.rollback();
                        return Response.json({ status: 400, success: false, message: 'A valid active user is required to take order actions' });
                    }

                    const [productRows] = await connection.query(
                        'SELECT productId, design, prm, std FROM products WHERE design = ? FOR UPDATE',
                        [order.design]
                    );
                    const product = productRows[0];
                    if (!product) {
                        await connection.rollback();
                        return Response.json({ status: 404, success: false, message: 'Product not found' });
                    }

                    const requestedQty = Number(order.requestedQty || 0);
                    const batches = await lockPrmBatches(connection, order.design);
                    const availablePrm = batches.reduce((sum, batch) => sum + Number(batch.availableQty || 0), 0);
                    if (availablePrm < requestedQty) {
                        await connection.rollback();
                        return Response.json({
                            status: 409,
                            success: false,
                            message: `PRM batch stock must be at least ${requestedQty} to change this order`,
                        });
                    }

                    // Only these statuses still hold the approved stock. Rejected
                    // legacy rows can retain approvedQty after their stock was returned.
                    const hasReservedStock = ['Approved', 'Modified', 'SaleOrder'].includes(order.status)
                        && Number(order.approvedQty || 0) > 0;
                    const notesToSave = notes === undefined ? order.notes : notes;
                    let remainingPrm = availablePrm;
                    let remainingStd = Number(product.std || 0);
                    let batchAllocations = [];

                    if (hasReservedStock) {
                        batchAllocations = drainPrmBatches(batches, requestedQty, []);
                        await recordBatchLedger(connection, {
                            orderId,
                            design: order.design,
                            entries: batchAllocations,
                            allocationType: 'StockTypeChanged',
                            adminId: actor.id,
                        });
                        await persistPrmBatchDrain(connection, batches, actor.id);

                        const [batchTotals] = await connection.query(
                            `SELECT COALESCE(SUM(availableQty), 0) AS availableQty
                             FROM product_stock_batches
                             WHERE design = ? AND stockType = 'prm'`,
                            [order.design]
                        );
                        remainingPrm = Number(batchTotals[0]?.availableQty || 0);
                        remainingStd += Number(order.approvedQty || 0);

                        await connection.query(
                            `UPDATE orders
                             SET stockType = 'prm', approvedQty = ?, productionQty = 0, notes = ?, modifiedOn = ?
                             WHERE id = ?`,
                            [requestedQty, notesToSave, actionDate, orderId]
                        );
                        await connection.query(
                            'UPDATE products SET prm = ?, std = ? WHERE design = ?',
                            [remainingPrm, remainingStd, order.design]
                        );
                    } else {
                        await connection.query(
                            `UPDATE orders
                             SET stockType = 'prm', notes = ?, modifiedOn = ?
                             WHERE id = ?`,
                            [notesToSave, actionDate, orderId]
                        );
                    }

                    await recordOrderAction(connection, {
                        orderId,
                        cartId: order.cartId,
                        actor,
                        actionType: 'StockTypeChanged',
                        actionOn: actionDate,
                        actionNotes: notesToSave,
                    });

                    await connection.commit();

                    return Response.json({
                        status: 200,
                        success: true,
                        message: 'Order item changed from STD to PRM',
                        data: {
                            orderId,
                            design: order.design,
                            stockType: 'prm',
                            status: order.status,
                            requestedQty,
                            approvedQty: hasReservedStock ? requestedQty : Number(order.approvedQty || 0),
                            productionQty: hasReservedStock ? 0 : Number(order.productionQty || 0),
                            wasApproved: hasReservedStock,
                            remainingPrm,
                            remainingStd,
                            batchAllocations: batchAllocations.map((entry) => ({ batch: entry.batchId, qty: entry.qty })),
                        },
                    });
                } catch (error) {
                    await connection.rollback();
                    return Response.json({
                        status: 500,
                        success: false,
                        message: 'Failed to change the order item to PRM',
                        error: error.message,
                    });
                } finally {
                    connection.release();
                }
            }
            // Mobile orders list paged by whole orders; see mobile-order-page.js. U0 stays for older app versions.
            // /U0.19/$selectedStatus/$offset/$role/$id/$sortBy
            else if(params.ids[1] == 'U0.19'){
                try {
                    const page = await mobileOrderPage(connection, params.ids, new URL(request.url).searchParams, groupOrdersByCart);
                    return Response.json(page.body, {status: page.httpStatus});
                } catch (error) {
                    console.error('Mobile order list failed', error.code || error.name);
                    return Response.json({status: 500, message: 'Could not load orders'}, {status: 500});
                } finally {
                    connection.release();
                }
            }
            // get listing for mobile by userId for dealer
            // /U0.1/$selectedStatus/$offset/$role/$id/$sortBy - lets follow this for admins and dealers
            // /U0/$id/$sortBy - currently used for dealers 2-id = 5, 3-soryBy = 6
            else if(params.ids[1] == 'U0'){
                const status = params.ids[2];      // All / Submitted / Approved / etc.
                const offset = params.ids[3];        // 0, 20, 40, etc.
                const role = params.ids[4];        // GlobalAdmin
                const userId = params.ids[5];      // Test002
                const sortBy = params.ids[6] || "createdOn";
                const options = new URL(request.url).searchParams;
                const summaryOnly = options.get('summary') === '1';
                const summaryGroup = options.get('summaryGroup') || 'user';
                const orderedById = (options.get('orderedById') || '').trim().slice(0, 100);
                const dealerId = (options.get('dealerId') || '').trim().slice(0, 100);
                const fromDate = (options.get('fromDate') || '').trim();
                const toDate = (options.get('toDate') || '').trim();

                var statusCond = '';
                var waitListStatusCond = '';
                // based on the role, manage the join condition to filter orders by userId or dealerId
                var joinCond = '', nameCond = '';
                if(role == 'dealer' || role == 'Dealer'){
                    nameCond += ` u_dealer.name as orderedBy, u.name as dealer, `
                    joinCond += ` LEFT JOIN user u ON o.dealerId = u.id `
                    joinCond += ` LEFT JOIN user u_dealer ON o.userId=u_dealer.id `
                    
                    if(status != 'All'){
                        statusCond = ` o.status = '`+status+`' AND `
                        waitListStatusCond = ` AND x.status IN ('${status}') `
                    }
                    statusCond += ` (u.relatedTo LIKE ? OR u.id LIKE ?) AND `
                }
                else if(role == 'globaladmin' || role == 'GlobalAdmin' || role == 'superadmin' || role == 'SuperAdmin'){
                    nameCond += ` u_dealer.name as orderedBy, u.name as dealer, `
                    joinCond += ` LEFT JOIN user u ON o.dealerId = u.id `
                    joinCond += ` LEFT JOIN user u_dealer ON o.userId=u_dealer.id `
                    if(status != 'All'){
                        statusCond = ` o.status = '`+status+`' AND `
                        waitListStatusCond = ` AND x.status IN ('${status}') `
                    }
                }
                else {
                    nameCond += ` u.name as orderedBy, u_dealer.name as dealer, `
                    joinCond += ` LEFT JOIN user u ON o.userId = u.id `
                    joinCond += ` LEFT JOIN user u_dealer ON o.dealerId=u_dealer.id `

                    if(status != 'All'){
                        statusCond = ` o.status = '`+status+`' AND `
                        waitListStatusCond = ` AND x.status IN ('${status}') `
                    }
                    statusCond += ` ((u.relatedTo LIKE ? OR u.id LIKE ?) `

                    // get the relatedTo of the userId and split it into an array and then add it to the where condition to filter the orders by userId or relatedTo
                    // this is to make sure, if anyone in the hirerchy above has placed order for their dealers.
                    // console.log(`SELECT relatedTo FROM user WHERE id = '${userId}'`);
                    
                    const [userRows] = await pool.query(`SELECT relatedTo FROM user WHERE id = '${userId}'`);
                    
                    if(userRows.length > 0){
                        const relatedTo = userRows[0].relatedTo;
                        if(relatedTo){
                            const relatedToArray = relatedTo.split(',');
                            
                            if(relatedToArray.length > 0 && relatedToArray[0] != '-'){
                                var relatedToCond = '';
                                for (let index = 0; index < relatedToArray.length; index++) {
                                    const element = relatedToArray[index];
                                    if(index == 0){
                                        relatedToCond += ` u.id LIKE "%`+element+`%" `
                                    }
                                    else {
                                        relatedToCond += ` OR u.id LIKE "%`+element+`%" `
                                    }
                                }
                                statusCond += ` OR (`+relatedToCond+` OR u.id LIKE "%`+userId+`%")) AND `
                            }
                            else {
                                statusCond += `) AND `
                            }
                        }
                        else {
                            statusCond += `) AND `
                        }
                    }
                    else {
                        statusCond += `) AND `
                    }
                }
                

                try {
                    if ((summaryOnly || orderedById || dealerId || fromDate || toDate) &&
                        !['All', 'Submitted', 'InReview', 'Approved', 'Modified', 'Cancelled', 'Rejected', 'OutOfStock', 'SaleOrder', 'Dispatched'].includes(status)) {
                        connection.release();
                        return Response.json({status: 400, message: 'Invalid order status'}, {status: 400});
                    }
                    if ((fromDate || toDate) && (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || fromDate > toDate)) {
                        connection.release();
                        return Response.json({status: 400, message: 'A valid date range is required'}, {status: 400});
                    }
                    if ((summaryOnly && !['user', 'dealer', 'team'].includes(summaryGroup)) || (orderedById && dealerId)) {
                        connection.release();
                        return Response.json({status: 400, message: 'Invalid order filter'}, {status: 400});
                    }
                    // Preserve the U0 role scope; additional filters can only narrow it.
                    const globalRole = ['globaladmin', 'GlobalAdmin', 'superadmin', 'SuperAdmin'].includes(role);
                    const scopedParams = globalRole ? [] : [`%${userId}%`, `%${userId}%`];
                    let extraConditions = '';
                    if (orderedById) {
                        extraConditions += ' AND o.userId = ?';
                        scopedParams.push(orderedById);
                    }
                    if (dealerId) {
                        extraConditions += ' AND o.dealerId = ?';
                        scopedParams.push(dealerId);
                    }
                    if (fromDate && toDate && options.get('dateBy') === 'createdOn') {
                        // Newer apps: the range is on createdOn only, matching the U0.19 list.
                        extraConditions += ' AND o.createdOn >= ? AND o.createdOn < DATE_ADD(?, INTERVAL 1 DAY)';
                        scopedParams.push(fromDate, toDate);
                    } else if (fromDate && toDate) {
                        extraConditions += ' AND ((DATE(o.createdOn) BETWEEN ? AND ?) OR (DATE(o.modifiedOn) BETWEEN ? AND ?))';
                        scopedParams.push(fromDate, toDate, fromDate, toDate);
                    }
                    if (summaryOnly && summaryGroup === 'team') {
                        // Team totals: every order counts once for each person at or above
                        // its orderer or its dealer in the mapTo hierarchy. Orders are
                        // collected by cartId per person, so nothing is counted twice.
                        const [carts] = await connection.query(`
                            SELECT o.cartId, o.userId, o.dealerId,
                                COALESCE(SUM(o.requestedQty), 0) AS totalRequestedQty,
                                COALESCE(SUM(o.approvedQty), 0) AS totalApprovedQty,
                                COALESCE(SUM(o.productionQty), 0) AS totalProductionQty
                            FROM orders o
                            ${joinCond}
                            WHERE ${statusCond} o.isDeleted = 0 ${extraConditions}
                            GROUP BY o.cartId, o.userId, o.dealerId`, scopedParams);
                        const [users] = await connection.query('SELECT id, mapTo FROM user');
                        connection.release();
                        const teamRows = teamOrderSummary(carts, users);
                        return Response.json({status: 200, summaryVersion: 1, summaryGroup, data: teamRows});
                    }
                    if (summaryOnly) {
                        const groupColumn = summaryGroup === 'dealer' ? 'o.dealerId' : 'o.userId';
                        const [summaries] = await connection.query(`
                            SELECT ${groupColumn} AS executiveId,
                                COUNT(DISTINCT o.cartId) AS cartCount,
                                COALESCE(SUM(o.requestedQty), 0) AS totalRequestedQty,
                                COALESCE(SUM(o.approvedQty), 0) AS totalApprovedQty,
                                COALESCE(SUM(o.productionQty), 0) AS totalProductionQty
                            FROM orders o
                            ${joinCond}
                            WHERE ${statusCond} o.isDeleted = 0 ${extraConditions}
                            GROUP BY ${groupColumn}`, scopedParams);
                        connection.release();
                        return Response.json({status: 200, summaryVersion: 1, summaryGroup, data: summaries.map(row => ({
                            executiveId: row.executiveId,
                            cartCount: Number(row.cartCount || 0),
                            totalRequestedQty: Number(row.totalRequestedQty || 0),
                            totalApprovedQty: Number(row.totalApprovedQty || 0),
                            totalProductionQty: Number(row.totalProductionQty || 0),
                        }))});
                    }
                    var queryCount = 'SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE (u.relatedTo LIKE "%'+userId+'%" OR u.id LIKE "%'+userId+'%") AND r.isDeleted = 0';
                    const query = `
                            SELECT
                                o.id,
                                o.userId,
                                o.dealerId,
                                o.cartId,
                                o.serialId,
                                o.design,
                                o.requestedQty,
                                o.approvedQty,
                                o.productionQty,
                                o.stockType,
                                o.status,
                                o.createdOn,
                                o.approvedOn,
                                o.modifiedOn,
                                p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, ${nameCond} u.mobile, u.mapTo,

                                CASE
                                    WHEN o.productionQty > 0 THEN (
                                    SELECT COUNT(*) + 1
                                    FROM orders x
                                    WHERE x.design = o.design
                                        AND x.stockType = o.stockType
                                        AND x.productionQty > 0
                                        AND x.isDeleted = 0
                                        
                                        ${waitListStatusCond}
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
                            
                            ${joinCond}
                            
                            WHERE 
                            ${statusCond}
                                o.isDeleted = 0
                                ${extraConditions}
                            ORDER BY o.`+sortBy+` DESC, o.cartId DESC, o.serialId ASC, o.id ASC
                            LIMIT 20 OFFSET `+offset+`
                            `;
                            // console.log(query);
                            


                            const [rows] = await pool.query(query, scopedParams);

                            const groupedOrders = groupOrdersByCart(rows);

                            if (orderedById || dealerId) {
                                connection.release();
                                return Response.json({
                                    status: rows.length ? 200 : 201,
                                    data: groupedOrders,
                                    filtersApplied: { orderedById, dealerId, fromDate, toDate },
                                    message: rows.length ? 'Orders found' : 'No data found',
                                });
                            }

                            // return Response.json({
                            //     status: 200, 
                            // success: true,
                            // message: "Orders fetched successfully",
                            // totalOrders: groupedOrders.length,
                            // data: groupedOrders,
                            // });

                           

                            // if status is provided then filter by status as well
                            // if(params.ids[2] != 'All'){

                            //     query = 'SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, u.name as orderedBy, u_dealer.name as dealer, u.mobile, u.mapTo from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id LEFT JOIN user u_dealer ON r.dealerId=u_dealer.id WHERE r.isDeleted = 0 AND r.status="'+params.ids[2]+'" AND (u.relatedTo LIKE "%'+params.ids[5]+'%" OR u.id LIKE "%'+params.ids[5]+'%") ORDER BY r.'+params.ids[6]+' DESC LIMIT 20 OFFSET '+params.ids[3];
                            //     queryCount = 'SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE r.isDeleted = 0 AND r.status="'+params.ids[2]+'" AND (u.relatedTo LIKE "%'+params.ids[5]+'%" OR u.id LIKE "%'+params.ids[5]+'%")';
                            // }
                        // }
                    // }

                    
                    // const [rows, fields] = await connection.execute(query);
                    const [countRows, countFields] = await connection.execute(queryCount);
                    connection.release();

                    if(rows.length > 0){
                        return Response.json({status: 200, totalOrders: groupedOrders.length, data: groupedOrders, count: countRows[0].count, message:'Updated!'}, {status: 200})
                    }
                    else {
                        return Response.json({status: 201, message:'No data found!'}, {status: 200})
                    }
                
                } catch (error) { // error updating
                    connection.release();
                    return Response.json({status: 404, message:'No Order found!'+error}, {status: 200})
                }
            }
            // get listing for mobile by userId for dealer
            // /U0.1/$selectedStatus/$offset/$role/$id/$sortBy - lets follow this for admins and dealers
            // /U0/$id/$sortBy - currently used for dealers 2-id = 5, 3-soryBy = 6
            else if(params.ids[1] == '0U0'){
                const status = params.ids[2];      // All / Submitted / Approved / etc.
                const offset = params.ids[3];        // GlobalAdmin
                const role = params.ids[4];        // GlobalAdmin
                const userId = params.ids[5];      // Test002
                const sortBy = params.ids[6] || "createdOn";

                var statusCond = '';
                if(status != 'All'){
                    statusCond = ` AND o.status = '`+status+`' `
                }

                // based on the role, manage the join condition to filter orders by userId or dealerId
                var joinCond = '';
                if(role == 'dealer' || role == 'Dealer'){
                    joinCond += ` LEFT JOIN user u ON o.userId = u.id `
                    joinCond += ` LEFT JOIN user u_dealer ON o.dealerId=u_dealer.id `
                    
                    statusCond += ` (u.relatedTo LIKE ? OR u.id LIKE ?) AND `
                }
                else if(role == 'globaladmin' || role == 'GlobalAdmin'){
                    joinCond += ` LEFT JOIN user u ON o.userId = u.id `
                    joinCond += ` LEFT JOIN user u_dealer ON o.dealerId=u_dealer.id `
                }
                else {
                    joinCond += ` LEFT JOIN user u ON o.userId = u.id `
                    joinCond += ` LEFT JOIN user u_dealer ON o.dealerId=u_dealer.id `
                    statusCond += ` (u.relatedTo LIKE ? OR u.id LIKE ?) `

                    // get the relatedTo of the userId and split it into an array and then add it to the where condition to filter the orders by userId or relatedTo
                    const [userRows] = await pool.query('SELECT relatedTo FROM user WHERE id = ?', [userId]);
                    if(userRows.length > 0){
                        const relatedTo = userRows[0].relatedTo;
                        if(relatedTo){
                            const relatedToArray = relatedTo.split(',');
                            if(relatedToArray.length > 0){
                                var relatedToCond = '';
                                for (let index = 0; index < relatedToArray.length; index++) {
                                    const element = relatedToArray[index];
                                    if(index == 0){
                                        relatedToCond += ` u.id LIKE "%`+element+`%" `
                                    }
                                    else {
                                        relatedToCond += ` OR u.id LIKE "%`+element+`%" `
                                    }
                                }
                                statusCond += ` OR (`+relatedToCond+` OR u.id LIKE "%`+userId+`%") AND `
                            }
                        }
                    }
                }

                try {
                    var queryCount = 'SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE (u.relatedTo LIKE "%'+userId+'%" OR u.id LIKE "%'+userId+'%") AND r.isDeleted = 0';
                    const query = `
                            SELECT
                                o.id,
                                o.userId,
                                o.dealerId,
                                o.cartId,
                                o.serialId,
                                o.design,
                                o.requestedQty,
                                o.approvedQty,
                                o.productionQty,
                                o.stockType,
                                o.status,
                                o.createdOn,
                                o.approvedOn,
                                o.modifiedOn,
                                p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, u.name as orderedBy, u_dealer.name as dealer, u.mobile, u.mapTo,

                                CASE
                                    WHEN o.productionQty > 0 THEN (
                                    SELECT COUNT(*) + 1
                                    FROM orders x
                                    WHERE x.design = o.design
                                        AND x.stockType = o.stockType
                                        AND x.productionQty > 0
                                        AND x.isDeleted = 0
                                        AND x.status NOT IN ('Cancelled', 'Rejected')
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
                            
                            ${joinCond}
                            
                            WHERE 
                            ${statusCond}
                                o.isDeleted = 0
                            ORDER BY o.`+sortBy+` DESC, o.cartId DESC, o.serialId ASC 
                            LIMIT 20 OFFSET `+offset+`
                            `;
// console.log(query);

                            const [rows] = await pool.query(query, [`%${userId}%`, `%${userId}%`]);

                            const groupedOrders = groupOrdersByCart(rows);

                            // return Response.json({
                            //     status: 200, 
                            // success: true,
                            // message: "Orders fetched successfully",
                            // totalOrders: groupedOrders.length,
                            // data: groupedOrders,
                            // });

                           

                            // if status is provided then filter by status as well
                            // if(params.ids[2] != 'All'){

                            //     query = 'SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, u.name as orderedBy, u_dealer.name as dealer, u.mobile, u.mapTo from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id LEFT JOIN user u_dealer ON r.dealerId=u_dealer.id WHERE r.isDeleted = 0 AND r.status="'+params.ids[2]+'" AND (u.relatedTo LIKE "%'+params.ids[5]+'%" OR u.id LIKE "%'+params.ids[5]+'%") ORDER BY r.'+params.ids[6]+' DESC LIMIT 20 OFFSET '+params.ids[3];
                            //     queryCount = 'SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE r.isDeleted = 0 AND r.status="'+params.ids[2]+'" AND (u.relatedTo LIKE "%'+params.ids[5]+'%" OR u.id LIKE "%'+params.ids[5]+'%")';
                            // }
                        // }
                    // }

                    
                    // const [rows, fields] = await connection.execute(query);
                    const [countRows, countFields] = await connection.execute(queryCount);
                    connection.release();

                    if(rows.length > 0){
                        return Response.json({status: 200, totalOrders: groupedOrders.length, data: groupedOrders, count: countRows[0].count, message:'Updated!'}, {status: 200})
                    }
                    else {
                        return Response.json({status: 201, message:'No data found!'}, {status: 200})
                    }
                
                } catch (error) { // error updating
                    return Response.json({status: 404, message:'No Order found!'+error}, {status: 200})
                }
            }
            // get the list of orders by userId
            else if(params.ids[1] == 'U1'){
                try {
                    const [rows, fields] = await connection.execute('SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType from orders r LEFT JOIN products p ON r.design = p.design WHERE r.isDeleted = 0 AND (r.userId LIKE "%'+params.ids[2]+'%" OR r.dealerId LIKE "%'+params.ids[2]+'%") ORDER BY r.createdOn DESC LIMIT 20 OFFSET '+params.ids[3]);
                    const [countRows, countFields] = await connection.execute('SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design WHERE r.isDeleted = 0 AND (r.userId LIKE "%'+params.ids[2]+'%" OR r.dealerId LIKE "%'+params.ids[2]+'%")');
                    connection.release();

                    if(rows.length > 0)
                        return Response.json({status: 200, data: rows, count: countRows[0].count}, {status: 200})
                    else 
                        return Response.json({status: 201, message:'No data found!'}, {status: 200})
                    
                } catch (error) { // error updating
                    return Response.json({status: 404, message:'No Order found!'+error}, {status: 200})
                }
            }
            // get the list of orders by dealer name
            else if(params.ids[1] == 'U1.1'){
                try {
                    const [rows, fields] = await connection.execute('SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN dealer d ON r.dealerId=d.dealerId WHERE d.accountName LIKE "%'+params.ids[2]+'%" ORDER BY r.createdOn DESC LIMIT 20 OFFSET '+params.ids[3]);
                    const [countRows, countFields] = await connection.execute('SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN dealer d ON r.dealerId=d.dealerId WHERE d.accountName LIKE "%'+params.ids[2]+'%"');
                    connection.release();

                    if(rows.length > 0)
                        return Response.json({status: 200, data: rows, count: countRows[0].count}, {status: 200})
                    else 
                        return Response.json({status: 201, message:'No data found!'}, {status: 200})
                    
                } catch (error) { // error updating
                    return Response.json({status: 404, message:'No Order found!'+error}, {status: 200})
                }
            }
            // get the list of orders by design
            else if (params.ids[1] == "U2") {
                try {
                    const designSearch = `%${params.ids[2]}%`;

                    const [rows] = await connection.execute(
                    `SELECT
                        r.*,

                        p.name,
                        p.productId,
                        p.description,
                        p.size,
                        p.tags,
                        p.media,
                        p.prm,
                        p.std,
                        p.isActive,
                        p.designType,

                        CASE
                        WHEN r.productionQty > 0 THEN (
                            SELECT COUNT(*) + 1
                            FROM orders x
                            WHERE x.design = r.design
                            AND x.stockType = r.stockType
                            AND x.productionQty > 0
                            AND x.isDeleted = 0
                            AND x.status NOT IN ('Cancelled', 'Rejected')
                            AND (
                                COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(o.modifiedOn, o.approvedOn, o.createdOn)
                                    OR (
                                    COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(o.modifiedOn, o.approvedOn, o.createdOn)
                                    AND x.id < o.id
                                    )
                            )
                        )
                        ELSE NULL
                        END AS waitlistSequence,

                        CASE
                        WHEN r.requestedQty > 0 THEN ROUND((r.approvedQty / r.requestedQty) * 100)
                        ELSE 0
                        END AS availabilityPercent

                    FROM orders r

                    LEFT JOIN products p
                        ON r.design = p.design

                    WHERE r.design LIKE ?
                        AND r.isDeleted = 0

                    ORDER BY
                        CASE WHEN r.productionQty > 0 THEN 0 ELSE 1 END,
                        COALESCE(r.modifiedOn, r.approvedOn, r.createdOn) DESC,
                        r.id ASC
                    `,
                    [designSearch]
                    );

                    if (rows.length > 0) {
                    return Response.json(
                        {
                        status: 200,
                        data: rows,
                        },
                        { status: 200 }
                    );
                    }

                    return Response.json(
                    {
                        status: 201,
                        message: "No data found!",
                    },
                    { status: 200 }
                    );
                } catch (error) {
                    return Response.json(
                    {
                        status: 404,
                        message: "No Order found! " + error.message,
                    },
                    { status: 200 }
                    );
                } finally {
                    connection.release();
                }
            }
            else  if(params.ids[1] == 'report'){
                try {

                    var query = '';
                    var queryCount = '';
                    const reportUrl = new URL(request.url);
                    const executiveId = (reportUrl.searchParams.get('executiveId') || '').trim().slice(0, 100);
                    const reportRole = (reportUrl.searchParams.get('role') || '').trim();
                    const basketType = (reportUrl.searchParams.get('basketType') || 'All').trim().toUpperCase();
                    const dealerState = (reportUrl.searchParams.get('dealerState') || 'All').trim().slice(0, 100);
                    const reportSearch = (reportUrl.searchParams.get('search') || '').trim().slice(0, 100);
                    const waitlistOnly = reportUrl.searchParams.get('waitlist') === '1';
                    const designType = basketType === 'ATL' ? 1 : basketType === 'VCL' ? 2 : null;

                    if (executiveId) {
                        if (!['GlobalAdmin', 'SuperAdmin'].includes(reportRole)) {
                            return Response.json({
                                status: 403,
                                success: false,
                                message: 'Executive order browsing is available to administrators only',
                            }, { status: 403 });
                        }

                        const [executiveRows] = await connection.execute(
                            "SELECT id FROM user WHERE id = ? AND role = 'SalesExecutive' LIMIT 1",
                            [executiveId]
                        );

                        if (executiveRows.length === 0) {
                            return Response.json({
                                status: 400,
                                success: false,
                                message: 'A valid Sales Executive is required',
                            }, { status: 200 });
                        }
                    }
                        // params.ids[3] will be date range, lets download the orders modified/created in that date range.


                        // if params.ids[4] value is 'All', then lets have a where condition which we can add in the query to get all the orders irrespective of the production status. If params.ids[4] value is not 'All', then we will filter the orders based on the production status as well.
                        if(params.ids[4] == 'All'){
                            query = `SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, 
                                        CASE
                                        WHEN r.productionQty > 0 THEN (
                                            SELECT COUNT(*) + 1
                                            FROM orders x
                                            WHERE x.design = r.design
                                            AND x.stockType = r.stockType
                                            AND x.productionQty > 0
                                            AND x.isDeleted = 0
                                            AND x.status NOT IN ('Cancelled', 'Rejected')
                                            AND (
                                                COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                    OR (
                                                    COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                    AND x.id < r.id
                                                    )
                                            )
                                        )
                                        ELSE NULL
                                        END AS waitlistSequence,
                                        u.name as orderedBy, u_dealer.name as dealer, u.mobile, u.mapTo from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id LEFT JOIN user u_dealer ON r.dealerId=u_dealer.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?)) ORDER BY r.createdOn DESC`;
                            queryCount = 'SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?))';
                        }
                        else {

                            // lets update the query to add user table as well to get user details based on the createdOn and modifiedOn fields using the provided date range in params.ids[3]
                            query = `SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, 
                                        CASE
                                        WHEN r.productionQty > 0 THEN (
                                            SELECT COUNT(*) + 1
                                            FROM orders x
                                            WHERE x.design = r.design
                                            AND x.stockType = r.stockType
                                            AND x.productionQty > 0
                                            AND x.isDeleted = 0
                                            AND x.status NOT IN ('Cancelled', 'Rejected')
                                            AND (
                                                COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                    OR (
                                                    COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                    AND x.id < r.id
                                                    )
                                            )
                                        )
                                        ELSE NULL
                                        END AS waitlistSequence,
                                        u.name as orderedBy, u_dealer.name as dealer, u.mobile, u.mapTo from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id LEFT JOIN user u_dealer ON r.dealerId=u_dealer.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?)) AND r.isProduction="'+params.ids[4]+'" ORDER BY r.createdOn DESC`;
                            queryCount = 'SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?)) AND r.isProduction="'+params.ids[4]+'"';
                        }

                        // if status is provided then filter by status as well
                        if(params.ids[2] != 'All'){

                            // expiryDate field is used to store the modified timestamp for the order. So we can filter the orders modified after a particular timestamp using this field.
                            // if(params.ids[2] == 'Modified'){
                            //     query = 'SELECT r.*, p.*, u.name as dealer, u.mobile, u.mapTo from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE r.expiryDate > r.createdOn ORDER BY r.createdOn DESC LIMIT 20 OFFSET '+params.ids[3];
                            // }
                            // else

                                if(params.ids[4] == 'All'){
                                    query = `SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, 
                                            CASE
                                                WHEN r.productionQty > 0 THEN (
                                                    SELECT COUNT(*) + 1
                                                    FROM orders x
                                                    WHERE x.design = r.design
                                                    AND x.stockType = r.stockType
                                                    AND x.productionQty > 0
                                                    AND x.isDeleted = 0
                                                    AND x.status NOT IN ('Cancelled', 'Rejected')
                                                    AND (
                                                        COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                            OR (
                                                            COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                            AND x.id < r.id
                                                            )
                                                    )
                                                )
                                                ELSE NULL
                                                END AS waitlistSequence,
                                                u.name as orderedBy, u_dealer.name as dealer, u.mobile, u.mapTo from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id LEFT JOIN user u_dealer ON r.dealerId=u_dealer.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?)) AND r.status='${params.ids[2]}' ORDER BY r.createdOn DESC`;
                                    queryCount = `SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?)) AND r.status='${params.ids[2]}'`;
                                }
                                else {
                                    query = `SELECT r.*, p.name, p.productId, p.description, p.size, p.tags, p.media, p.prm, p.std, p.isActive, p.designType, 
                                    CASE
                                        WHEN r.productionQty > 0 THEN (
                                            SELECT COUNT(*) + 1
                                            FROM orders x
                                            WHERE x.design = r.design
                                            AND x.stockType = r.stockType
                                            AND x.productionQty > 0
                                            AND x.isDeleted = 0
                                            AND x.status NOT IN ('Cancelled', 'Rejected')
                                            AND (
                                                COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) < COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                    OR (
                                                    COALESCE(x.modifiedOn, x.approvedOn, x.createdOn) = COALESCE(r.modifiedOn, r.approvedOn, r.createdOn)
                                                    AND x.id < r.id
                                                    )
                                            )
                                        )
                                        ELSE NULL
                                        END AS waitlistSequence,
                                        u.name as orderedBy, u_dealer.name as dealer, u.mobile, u.mapTo from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id LEFT JOIN user u_dealer ON r.dealerId=u_dealer.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?)) AND r.status='${params.ids[2]}' AND r.isProduction='${params.ids[4]}' ORDER BY r.createdOn DESC`;
                                    queryCount = `SELECT count(*) as count from orders r LEFT JOIN products p ON r.design = p.design LEFT JOIN user u ON r.userId = u.id WHERE ((DATE(r.createdOn) BETWEEN ? AND ?) OR (DATE(r.modifiedOn) BETWEEN ? AND ?)) AND r.status='${params.ids[2]}' AND r.isProduction='${params.ids[4]}'`;
                                }
                        }

                    const reportValues = [params.ids[3].split(',')[0], params.ids[3].split(',')[1], params.ids[3].split(',')[0], params.ids[3].split(',')[1]];
                    if (executiveId) {
                        query = query.replace(' ORDER BY r.createdOn DESC', ' AND r.userId = ? ORDER BY r.createdOn DESC');
                        queryCount += ' AND r.userId = ?';
                        reportValues.push(executiveId);

                        // The Executive tab is scoped to the same eligible data as its cards.
                        query = query.replace(' ORDER BY r.createdOn DESC', ' AND r.isDeleted = 0 ORDER BY r.createdOn DESC');
                        queryCount += ' AND r.isDeleted = 0';
                    }

                    if (designType !== null) {
                        query = query.replace(' ORDER BY r.createdOn DESC', ' AND p.designType = ? ORDER BY r.createdOn DESC');
                        queryCount += ' AND p.designType = ?';
                        reportValues.push(designType);
                    }

                    if (dealerState && dealerState !== 'All') {
                        const statePredicate = 'EXISTS (SELECT 1 FROM dealer d_state WHERE d_state.dealerId = r.dealerId AND d_state.state = ?)';
                        query = query.replace(' ORDER BY r.createdOn DESC', ` AND ${statePredicate} ORDER BY r.createdOn DESC`);
                        queryCount += ` AND ${statePredicate}`;
                        reportValues.push(dealerState);
                    }

                    if (executiveId && waitlistOnly) {
                        query = query.replace(' ORDER BY r.createdOn DESC', ' AND r.productionQty > 0 ORDER BY r.createdOn DESC');
                        queryCount += ' AND r.productionQty > 0';
                    }

                    if (executiveId && reportSearch) {
                        const searchPredicate = `(
                            r.cartId LIKE ?
                            OR r.design LIKE ?
                            OR r.userId LIKE ?
                            OR r.dealerId LIKE ?
                            OR u.name LIKE ?
                            OR EXISTS (
                                SELECT 1 FROM user u_search_dealer
                                WHERE u_search_dealer.id = r.dealerId
                                AND u_search_dealer.name LIKE ?
                            )
                            OR p.name LIKE ?
                            OR r.status LIKE ?
                        )`;
                        query = query.replace(' ORDER BY r.createdOn DESC', ` AND ${searchPredicate} ORDER BY r.createdOn DESC`);
                        queryCount += ` AND ${searchPredicate}`;
                        reportValues.push(...Array(8).fill(`%${reportSearch}%`));
                    }

                    const [rows, fields] = await connection.execute(query, reportValues);
                    const [countRows, countFields] = await connection.execute(queryCount, reportValues);

                    // attach the prm batch allocations for every order in the report:
                    // net quantity currently held per (order, batch) from the ledger
                    if (rows.length > 0) {
                        const orderIds = rows.map((r) => r.id);
                        const placeholders = orderIds.map(() => '?').join(',');

                        const [allocRows] = await connection.query(
                            `
                            SELECT oba.orderId, psb.batchId, SUM(oba.allocatedQty) AS allocatedQty
                            FROM order_batch_allocations oba
                            JOIN product_stock_batches psb ON psb.id = oba.stockBatchId
                            WHERE oba.orderId IN (${placeholders})
                            AND oba.stockType = 'prm'
                            GROUP BY oba.orderId, psb.batchId
                            HAVING allocatedQty > 0
                            ORDER BY oba.orderId ASC, MIN(oba.id) ASC
                            `,
                            orderIds
                        );

                        const allocMap = new Map();
                        for (const alloc of allocRows) {
                            const key = String(alloc.orderId);
                            if (!allocMap.has(key)) allocMap.set(key, []);
                            allocMap.get(key).push({ batchId: alloc.batchId, qty: Number(alloc.allocatedQty || 0) });
                        }

                        rows.forEach((r) => {
                            r.batchAllocations = allocMap.get(String(r.id)) || [];
                        });
                    }

                    connection.release();

                    if(rows.length > 0){
                        return Response.json({status: 200, data: rows, count: countRows[0].count, message:'Updated!'}, {status: 200})
                    }
                    else {
                        return Response.json({status: 201, message:'No data found!'}, {status: 200})
                    }
                
                } catch (error) { // error updating
                    return Response.json({status: 404, message:'No order found!'+error}, {status: 200})
                }
            }
            
            else {
                return Response.json({status: 404, message:'No product found!'}, {status: 200})
            }
        }
        else {
            // wrong secret key
            return Response.json({status: 401, message:'Unauthorized'}, {status: 200})
        }
    }
    catch (err){
        // some error occured
        return Response.json({status: 500, message:'Facing issues. Please try again!'+err.message}, {status: 200})
    }
  }



export async function POST(request, {params}) {

  // get the pool connection to db
  const connection = await pool.getConnection();
    
  try{
      // authorize secret key
      if(await Keyverify(params.ids[0])){

        if (params.ids[1] == 'U4.1') {
                let transactionStarted = false;

                try {
                    const body = await request.json();
                    const { actorId, cartId, designs, createdOn } = body;

                    if (!actorId || !cartId || !Array.isArray(designs) || designs.length === 0) {
                        return Response.json({ status: 400, message: 'A cart and at least one order item are required.' }, { status: 200 });
                    }

                    const [actorRows] = await connection.execute(
                        'SELECT id FROM user WHERE id = ? AND COALESCE(isActive, 1) = 1 LIMIT 1',
                        [actorId]
                    );
                    if (actorRows.length === 0) {
                        return Response.json({ status: 403, message: 'Your account is not allowed to add order items.' }, { status: 200 });
                    }

                    await connection.beginTransaction();
                    transactionStarted = true;

                    const [cartRows] = await connection.execute(
                        `SELECT o.userId, o.dealerId, o.design, o.stockType, o.serialId, p.designType
                         FROM orders o
                         LEFT JOIN products p ON p.design = o.design
                         WHERE o.cartId = ? AND COALESCE(o.isDeleted, 0) = 0
                         FOR UPDATE`,
                        [cartId]
                    );

                    if (cartRows.length === 0) {
                        await connection.rollback();
                        return Response.json({ status: 404, message: 'This basket could not be found.' }, { status: 200 });
                    }

                    const cartOwner = cartRows[0];
                    const cartDesignType = cartRows.find((row) => Number(row.designType) === 1 || Number(row.designType) === 2)?.designType;
                    const existingLineKeys = new Set(
                        cartRows.map((row) => `${row.design}:${String(row.stockType || '').toLowerCase()}`)
                    );
                    const incomingLineKeys = new Set();
                    const itemsToCreate = [];

                    for (const item of designs) {
                        const design = String(item?.design || '').trim();
                        const stockType = String(item?.stockType || '').trim().toLowerCase();
                        const quantity = Number(item?.quantity);

                        if (!design || !['prm', 'std'].includes(stockType) || !Number.isInteger(quantity) || quantity < 1) {
                            throw new Error('Each order item needs a valid design, stock type, and quantity.');
                        }

                        const lineKey = `${design}:${stockType}`;
                        if (existingLineKeys.has(lineKey) || incomingLineKeys.has(lineKey)) {
                            throw new Error(`${design} already has a ${stockType.toUpperCase()} request in this basket.`);
                        }

                        const [productRows] = await connection.execute(
                            'SELECT design, designType, std FROM products WHERE design = ? AND isActive = 1 LIMIT 1',
                            [design]
                        );
                        const product = productRows[0];
                        if (!product) {
                            throw new Error(`${design} is not an active design.`);
                        }
                        if (cartDesignType && Number(product.designType) !== Number(cartDesignType)) {
                            throw new Error(`${design} belongs to a different basket type.`);
                        }
                        if (stockType === 'std' && quantity > Number(product.std || 0)) {
                            throw new Error(`${design} has only ${Number(product.std || 0)} STD stock available.`);
                        }

                        incomingLineKeys.add(lineKey);
                        itemsToCreate.push({ design, stockType, quantity });
                    }

                    let nextSerialId = Math.max(...cartRows.map((row) => Number(row.serialId || 0)), 0) + 1;
                    for (const item of itemsToCreate) {
                        await connection.execute(
                            `INSERT INTO orders
                                (userId, dealerId, design, requestedQty, status, approvedQty, productionQty, stockType, createdOn, approvedOn, modifiedOn, serialId, cartId)
                             VALUES (?, ?, ?, ?, 'Submitted', 0, 0, ?, ?, NULL, NULL, ?, ?)`,
                            [cartOwner.userId, cartOwner.dealerId, item.design, item.quantity, item.stockType, createdOn || new Date(), nextSerialId++, cartId]
                        );
                    }

                    await connection.commit();
                    return Response.json({ status: 200, message: 'Order items added successfully.', data: itemsToCreate.length, cartId }, { status: 200 });
                } catch (error) {
                    if (transactionStarted) await connection.rollback();
                    return Response.json({ status: 400, message: error.message || 'Unable to add order items.' }, { status: 200 });
                } finally {
                    connection.release();
                }
          }
        else if(params.ids[1] == 'U4'){

                try {
                    const body = await request.json();
                    const { userId, designs, createdOn } = body;
                    var isProductionOrder = 0;

                    if (!userId || !Array.isArray(designs) || designs.length === 0) {
                        connection.release();
                        return Response.json({ status: 400, message: 'Invalid request body' }, { status: 200 });
                    }

                    await connection.beginTransaction();

                    let insertedCount = 0;

                    // 1. get the next cart ID for the given dealerId
                    const [rows] = await connection.execute(
                        `SELECT COALESCE(
                            CONCAT(
                                LEFT(MAX(cartId), 1), 
                                LPAD(CAST(SUBSTRING(MAX(cartId), 2) AS UNSIGNED) + 1, 6, '0')
                            ),
                            'O000001'
                        ) AS nextCartId 
                        FROM orders`,[] 
                        // WHERE dealerId = ?`,
                        // [designs[0].dealerId]
                    );

                    // 2. Store the calculated ID in a variable
                    const nextCartId = rows[0].nextCartId;

                    for (const item of designs) {
                        const { cartId, serialId, dealerId, design, quantity, stockType, isProduction } = item;

                        await connection.execute(
                            `INSERT INTO orders (userId, dealerId, design, requestedQty, status, approvedQty, stockType, createdOn, approvedOn, modifiedOn, serialId, cartId) VALUES (?, ?, ?, ?, "Submitted", 0, ?, ?, NULL, NULL, ?, ?)`,
                            [userId, dealerId, design, quantity, stockType, createdOn, serialId, cartId || nextCartId]
                        );
                        insertedCount++;
                    }

                    await connection.commit();

                    const [nrows] = await connection.execute(`SELECT id as gcm_regId FROM user where role='SuperAdmin'`);
                    const [nrows1] = await connection.execute(`SELECT id, relatedTo FROM user where mapTo ='${params.ids[5]}'`);
                    connection.release();

                    var gcmIds = nrows.map(r => r.gcm_regId).filter(Boolean);
                    // nrows1 has 2 columns one is id which we can add to the gcmIds directly the other is relatedTo which will be comma separated string, lets split and add into gcmIds
                    if(nrows1.length > 0){
                        for (let index = 0; index < nrows1.length; index++) {
                            const element = nrows1[index];
                            gcmIds.push(element.id);
                            if(element.relatedTo){
                                const relatedIds = element.relatedTo.split(',');
                                for (let index = 0; index < relatedIds.length; index++) {
                                    const relatedId = relatedIds[index];
                                    gcmIds.push(relatedId);
                                }
                            }
                        }
                    }
                    
                    // send the notification
                    const notificationResult = gcmIds.length > 0 ? await send_notification(`Stock request received`, gcmIds, 'Multiple') : null;


                    // return Response.json({ status: 200, message: 'Success!', data: insertedCount }, { status: 200 });
                    return Response.json({ status: 200, message: 'Success!', data: insertedCount, notification: notificationResult }, { status: 200 });

                } catch (error) {
                    await connection.rollback();
                    connection.release();
                    return Response.json({ status: 404, message: 'Order creation failed! ' + error }, { status: 200 });
                }
          }
          else {
              return Response.json({status: 404, message:'Not found!'}, {status: 200})
          }
      }
      else {
          // wrong secret key
          return Response.json({status: 401, message:'Unauthorized'}, {status: 200})
      }
  }
  catch (err){
      // some error occured
      return Response.json({status: 500, message:'Facing issues. Please try again!'+err}, {status: 200})
  }
}

function groupOrdersByCart(rows) {
  const orderMap = new Map();

  for (const row of rows) {
    const cartId = row.cartId;

    if (!orderMap.has(cartId)) {
      orderMap.set(cartId, {
        cartId,
        dealerId: row.dealerId,
        userId: row.userId,
        createdOn: row.createdOn,

        totalDesigns: 0,
        totalRequestedQty: 0,
        totalApprovedQty: 0,
        totalProductionQty: 0,

        orderStatus: "Submitted",
        items: [],
      });
    }

    const order = orderMap.get(cartId);

    const requestedQty = Number(row.requestedQty || 0);
    const approvedQty = Number(row.approvedQty || 0);
    const productionQty = Number(row.productionQty || 0);

    const availabilityPercent =
      requestedQty > 0 ? Math.round((approvedQty / requestedQty) * 100) : 0;

    if (!order.designCodes) order.designCodes = new Set();
    order.designCodes.add(row.design);
    order.totalRequestedQty += requestedQty;
    order.totalApprovedQty += approvedQty;
    order.totalProductionQty += productionQty;

    order.items.push({
      id: row.id,
      serialId: row.serialId,
      productId: row.productId,
      design: row.design,
      requestedQty,
      approvedQty,
      productionQty,
      stockType: row.stockType,
      isProduction: row.isProduction === 1,
      status: row.status,
      availabilityPercent,
      waitlistPosition: row.waitlistPosition,
      createdOn: row.createdOn,
      approvedOn: row.approvedOn,
      modifiedOn: row.modifiedOn,
      name: row.name,
      description: row.description,
      size: row.size,
      tags: row.tags,
      media: row.media,
      prm: row.prm,
      std: row.std,
      isActive: row.isActive,
      designType: row.designType,
      orderedBy: row.orderedBy,
      dealer: row.dealer,
      mobile: row.mobile,
      mapTo: row.mapTo,
      waitlistPosition: row.waitlistPosition,

    });
  }

  for (const order of orderMap.values()) {
    order.totalDesigns = order.designCodes.size;
    delete order.designCodes;
    order.orderStatus = getBasketStatus(order.items);
  }

  return Array.from(orderMap.values());
}

function getBasketStatus(items) {
  const activeItems = items.filter(
    (item) => !["Cancelled", "Rejected","OutOfStock"].includes(item.status)
  );

  if (activeItems.length === 0) return "Closed";

  const totalRequested = activeItems.reduce(
    (sum, item) => sum + item.requestedQty,
    0
  );

  const totalApproved = activeItems.reduce(
    (sum, item) => sum + item.approvedQty,
    0
  );

  const totalProduction = activeItems.reduce(
    (sum, item) => sum + item.productionQty,
    0
  );

  if (totalApproved === 0 && totalProduction === 0) {
    return "Submitted";
  }

  if (totalApproved === totalRequested && totalProduction === 0) {
    return "Fully Available";
  }

  if (totalApproved > 0 && totalProduction > 0) {
    return "Partially Available";
  }

  if (totalApproved === 0 && totalProduction > 0) {
    return "Waiting for Production";
  }

  return "In Progress";
}

function groupAdminOrders(rows) {
  const map = new Map();

  for (const row of rows) {
    const cartId = row.cartId;

    if (!map.has(cartId)) {
      map.set(cartId, {
        id: row.id,
        cartId,
        userId: row.userId,
        dealerId: row.dealerId,

        orderedBy: row.orderedBy,
        dealer: row.dealer,
        dealerState: row.dealerState,
        mobile: row.mobile,
        mapTo: row.mapTo,

        createdOn: row.createdOn,
        modifiedOn: row.modifiedOn,

        totalDesigns: 0,
        totalRequestedQty: 0,
        totalApprovedQty: 0,
        totalProductionQty: 0,

        submittedItems: 0,
        approvedItems: 0,
        rejectedItems: 0,
        waitlistItems: 0,

        orderStatus: "Submitted",
        items: [],
      });
    }

    const order = map.get(cartId);

    const requestedQty = Number(row.requestedQty || 0);
    const approvedQty = Number(row.approvedQty || 0);
    const productionQty = Number(row.productionQty || 0);

    if (!order.designCodes) order.designCodes = new Set();
    order.designCodes.add(row.design);
    order.totalRequestedQty += requestedQty;
    order.totalApprovedQty += approvedQty;
    order.totalProductionQty += productionQty;

    if (row.status === "Submitted" || row.status === "InReview") order.submittedItems += 1;
    if (row.status === "Approved") order.approvedItems += 1;
    if (row.status === "Rejected") order.rejectedItems += 1;
    if (productionQty > 0) order.waitlistItems += 1;

    if (
      row.modifiedOn &&
      (!order.modifiedOn || new Date(row.modifiedOn) > new Date(order.modifiedOn))
    ) {
      order.modifiedOn = row.modifiedOn;
    }

    order.items.push({
      id: row.id,
      serialId: row.serialId,
      productId: row.productId,

      design: row.design,
      name: row.name,
      description: row.description,
      size: row.size,
      tags: row.tags,
      media: row.media,
      designType: row.designType,
      isActive: row.isActive,

      stockType: row.stockType,

      requestedQty,
      approvedQty,
      productionQty,

      prm: Number(row.prm || 0),
      std: Number(row.std || 0),

                status: row.status,
                notes: row.notes,
                lastActionById: row.lastActionById,
                lastActionByName: row.lastActionByName,
                lastActionType: row.lastActionType,
                lastActionOn: row.lastActionOn,
                waitlistPosition: row.waitlistPosition,
      batchAllocations: row.batchAllocations || [],

      availabilityPercent:
        requestedQty > 0
          ? Math.round((approvedQty / requestedQty) * 100)
          : 0,

      createdOn: row.createdOn,
      approvedOn: row.approvedOn,
      modifiedOn: row.modifiedOn,
    });
  }

  for (const order of map.values()) {
    order.totalDesigns = order.designCodes.size;
    delete order.designCodes;
    const latestItem = order.items.reduce((latest, item) => {
      if (!item.lastActionOn) return latest;
      if (!latest?.lastActionOn || new Date(item.lastActionOn) > new Date(latest.lastActionOn)) return item;
      return latest;
    }, null);

    if (latestItem) {
      order.lastActionById = latestItem.lastActionById;
      order.lastActionByName = latestItem.lastActionByName;
      order.lastActionType = latestItem.lastActionType;
      order.lastActionOn = latestItem.lastActionOn;
    }
    order.orderStatus = getAdminBasketStatus(order);
  }

  return Array.from(map.values());
}

function getAdminBasketStatus(order) {
  const totalItems = Array.isArray(order.items) ? order.items.length : 0;
  const submittedItems = Number(order.submittedItems || 0);
  const rejectedItems = Number(order.rejectedItems || 0);

  const totalRequestedQty = Number(order.totalRequestedQty || 0);
  const totalApprovedQty = Number(order.totalApprovedQty || 0);
  const totalProductionQty = Number(order.totalProductionQty || 0);

  if (totalItems === 0) {
    return "No Items";
  }

  const dispatchedItems = order.items.filter((item) => item.status === 'Dispatched').length;
  if (dispatchedItems === totalItems) return 'Dispatched';
  if (dispatchedItems > 0) return 'Partially Dispatched';

  if(order.status === "SaleOrder"){
    return "Sale Order";
  }

  if (rejectedItems === totalItems) {
    return "Rejected";
  }

  if (submittedItems === totalItems) {
    return "Submitted";
  }

  if (submittedItems > 0) {
    return "Action Required";
  }

  if (totalRequestedQty > 0 && totalApprovedQty <= totalRequestedQty && totalProductionQty === 0) {
    return "Fully Approved";
  }

  if (totalApprovedQty > 0 && totalProductionQty > 0) {
    return "Partially Approved";
  }

  if (totalApprovedQty === 0 && totalProductionQty > 0) {
    return "Production Pending";
  }

  return "In Progress";
}

function getStockColumn(stockType) {
  if (stockType === "prm") return "prm";
  if (stockType === "std") return "std";

  throw new Error("Invalid stockType");
}


/**
 * Lock pending order rows in waitlist order and allocate available stock.
 * Returns the allocations made, total allocated qty, and remaining stock after allocation.
 */
async function allocateStockToWaitlist(connection, design, stockType, remainingStock) {
    const [pendingRows] = await connection.query(
        `
        SELECT
        id,
        cartId,
        dealerId,
        design,
        stockType,
        requestedQty,
        approvedQty,
        productionQty,
        createdOn
        FROM orders
        WHERE design = ?
        AND stockType = ?
        AND productionQty > 0
        AND isDeleted = 0
        AND status NOT IN ('Cancelled', 'Rejected')
        ORDER BY
        COALESCE(modifiedOn, approvedOn, createdOn) ASC,
        id ASC
        FOR UPDATE
        `,
        [design, stockType]
    );

    const allocations = [];
    let totalAllocatedQty = 0;

    for (const order of pendingRows) {
        if (remainingStock <= 0) break;

        const pendingQty = Number(order.productionQty || 0);

        if (pendingQty <= 0) continue;

        const allocateQty = Math.min(remainingStock, pendingQty);

        const newApprovedQty = Number(order.approvedQty || 0) + allocateQty;
        const newProductionQty = pendingQty - allocateQty;

        await connection.query(
            `
            UPDATE orders
            SET
                approvedQty = ?,
                productionQty = ?,
                modifiedOn = NOW()
            WHERE id = ?
            `,
            [newApprovedQty, newProductionQty, order.id]
        );

        remainingStock -= allocateQty;
        totalAllocatedQty += allocateQty;

        allocations.push({
            orderId: order.id,
            cartId: order.cartId,
            dealerId: order.dealerId,
            design: order.design,
            stockType: order.stockType,
            allocatedQty: allocateQty,
            approvedQty: newApprovedQty,
            productionQty: newProductionQty,
        });
    }

    return { allocations, totalAllocatedQty, remainingStock };
}

// ---------------------------------------------------------------------------
// PRM batch helpers — product_stock_batches is the source of truth for prm
// stock; every order-batch movement is recorded in order_batch_allocations.
// ---------------------------------------------------------------------------

/**
 * Lock this design's active prm batch rows in allocation order (oldest first).
 * Returns an in-memory model that drainPrmBatches/persistPrmBatchDrain operate on.
 */
async function lockPrmBatches(connection, design) {
    const [rows] = await connection.query(
        `
        SELECT id, batchId, availableQty
        FROM product_stock_batches
        WHERE design = ?
        AND stockType = 'prm'
        AND status = 'Active'
        AND availableQty > 0
        ORDER BY receivedOn ASC, id ASC
        FOR UPDATE
        `,
        [design]
    );

    return rows.map((b) => ({
        id: b.id,
        batchId: b.batchId,
        availableQty: Number(b.availableQty || 0),
        consumedQty: 0,
    }));
}

function parseBatchSequenceParam(batchSeqParam = '') {
    return batchSeqParam
        .split(',')
        .map((rawEntry) => {
            const [rawId, rawQty] = rawEntry.split(':');
            const id = rawId?.trim();
            const qty = Number(rawQty);
            return {
                id,
                qty: Number.isFinite(qty) && qty > 0 ? qty : null,
            };
        })
        .filter((entry) => entry.id);
}

function getManualBatchAvailableStock(batches, sequenceEntries) {
    return sequenceEntries.reduce((sum, entry) => {
        const id = typeof entry === 'object' ? entry.id : entry;
        const qtyLimit = typeof entry === 'object' ? entry.qty : null;
        const batch = batches.find((b) => String(b.id) === String(id));
        if (!batch) return sum;
        return sum + Math.min(batch.availableQty, qtyLimit || batch.availableQty);
    }, 0);
}

// drain qty from the locked batches (in memory); returns the per-batch
// breakdown of what was taken.
//
// Selection order:
// 1. when sequenceIds is a non-empty array (admin manually picked batches),
//    drain only those batches, in that order. A sequence entry can be either
//    a batch id or { id, qty }; qty caps how much can be taken from that batch.
//    Any qty left over is NOT pulled from other batches — it's left as production.
// 2. otherwise (auto mode), best fit: the smallest batch that can cover the
//    remaining qty on its own; when none can, drain the smallest available
//    batch and repeat (ties go to the oldest batch)
function drainPrmBatches(batches, qty, sequenceIds) {
    let remaining = Number(qty || 0);
    const entries = [];

    const takeFrom = (batch, wanted) => {
        const takeQty = Math.min(batch.availableQty, wanted);
        batch.availableQty -= takeQty;
        batch.consumedQty += takeQty;
        remaining -= takeQty;
        entries.push({ stockBatchId: batch.id, batchId: batch.batchId, qty: takeQty });
    };

    if (Array.isArray(sequenceIds) && sequenceIds.length > 0) {
        for (const entry of sequenceIds) {
            if (remaining <= 0) break;
            const id = typeof entry === 'object' ? entry.id : entry;
            const qtyLimit = typeof entry === 'object' ? entry.qty : null;
            const batch = batches.find((b) => String(b.id) === String(id));
            if (batch && batch.availableQty > 0) takeFrom(batch, Math.min(remaining, qtyLimit || remaining));
        }
        return entries;
    }

    while (remaining > 0) {
        const candidates = batches.filter((b) => b.availableQty > 0);
        if (candidates.length === 0) break;

        const fitting = candidates
            .filter((b) => b.availableQty >= remaining)
            .sort((a, b) => a.availableQty - b.availableQty);
        const pick = fitting[0] || candidates.sort((a, b) => a.availableQty - b.availableQty)[0];

        takeFrom(pick, remaining);
    }

    return entries;
}

// write drained quantities back; fully consumed batches are marked Empty
async function persistPrmBatchDrain(connection, batches, adminId) {
    for (const batch of batches) {
        if (batch.consumedQty > 0) {
            await connection.query(
                `UPDATE product_stock_batches SET availableQty = ?, status = ?, modifiedOn = NOW(), modifiedBy = ? WHERE id = ?`,
                [batch.availableQty, batch.availableQty > 0 ? 'Active' : 'Empty', adminId, batch.id]
            );
        }
    }
}

async function recordBatchLedger(connection, { orderId, design, entries, allocationType, adminId }) {
    for (const entry of entries) {
        await connection.query(
            `
            INSERT INTO order_batch_allocations
                (orderId, stockBatchId, design, stockType, allocatedQty, allocationType, createdBy)
            VALUES (?, ?, ?, 'prm', ?, ?, ?)
            `,
            [orderId, entry.stockBatchId, design, entry.qty, allocationType, adminId]
        );
    }
}

/**
 * Return released prm stock to the batches it was originally allocated from,
 * using the order_batch_allocations ledger (newest batches refunded first).
 * Stock reserved before the batch system has no ledger rows and cannot be
 * attributed to a batch — it is added back to a per-design 'LEGACY' batch so
 * it still returns to batch inventory instead of disappearing.
 */
async function releasePrmToBatches(connection, { orderId, design, qty, adminId }) {
    let remaining = Number(qty || 0);
    const released = [];

    if (remaining <= 0) {
        return { releasedQty: 0, unattributedQty: 0, released };
    }

    const [ledgerRows] = await connection.query(
        `
        SELECT id, stockBatchId, allocatedQty
        FROM order_batch_allocations
        WHERE orderId = ? AND stockType = 'prm'
        ORDER BY id ASC
        `,
        [orderId]
    );

    /**
     * Replay the ledger into open allocation lots: a positive row opens a lot
     * for its batch, a negative row (an earlier refund) consumes the newest
     * open lots first. What survives is the stock the order currently holds,
     * batch by batch, in allocation order.
     */
    const openLots = [];
    for (const ledgerRow of ledgerRows) {
        const rowQty = Number(ledgerRow.allocatedQty || 0);

        if (rowQty > 0) {
            openLots.push({ stockBatchId: ledgerRow.stockBatchId, qty: rowQty });
        }
        else if (rowQty < 0) {
            let refund = -rowQty;
            while (refund > 0 && openLots.length > 0) {
                const lot = openLots[openLots.length - 1];
                const take = Math.min(lot.qty, refund);
                lot.qty -= take;
                refund -= take;
                if (lot.qty === 0) openLots.pop();
            }
        }
    }

    /**
     * Refund the newest open lots first so the release mirrors the batches of
     * the approval being undone — each batch gets back exactly what the most
     * recent allocations took from it, even if older ledger history for the
     * order is inconsistent.
     */
    const refundsByBatch = new Map();
    while (remaining > 0 && openLots.length > 0) {
        const lot = openLots[openLots.length - 1];
        const take = Math.min(lot.qty, remaining);
        lot.qty -= take;
        remaining -= take;
        refundsByBatch.set(lot.stockBatchId, (refundsByBatch.get(lot.stockBatchId) || 0) + take);
        if (lot.qty === 0) openLots.pop();
    }

    for (const [stockBatchId, giveBackQty] of refundsByBatch) {
        await connection.query(
            `UPDATE product_stock_batches SET availableQty = availableQty + ?, status = 'Active', modifiedOn = NOW(), modifiedBy = ? WHERE id = ?`,
            [giveBackQty, adminId, stockBatchId]
        );

        await connection.query(
            `
            INSERT INTO order_batch_allocations
                (orderId, stockBatchId, design, stockType, allocatedQty, allocationType, createdBy)
            VALUES (?, ?, ?, 'prm', ?, 'ManualAdjustment', ?)
            `,
            [orderId, stockBatchId, design, -giveBackQty, adminId]
        );

        released.push({ stockBatchId, qty: giveBackQty });
    }

    /**
     * Stock allocated before the batch ledger existed: park it in the design's
     * 'LEGACY' batch. No ledger row is written for this refund — the order
     * never drew this stock from a batch, and a negative entry would corrupt
     * the order's net holdings for future releases.
     */
    if (remaining > 0) {
        const [productRows] = await connection.query(
            `SELECT productId FROM products WHERE design = ? LIMIT 1`,
            [design]
        );

        await connection.query(
            `
            INSERT INTO product_stock_batches
                (productId, design, batchId, stockType, initialQty, availableQty, status, receivedOn, createdBy)
            VALUES (?, ?, 'LEGACY', 'prm', ?, ?, 'Active', NOW(), ?)
            ON DUPLICATE KEY UPDATE
                initialQty = initialQty + VALUES(initialQty),
                availableQty = availableQty + VALUES(availableQty),
                status = 'Active',
                modifiedOn = NOW(),
                modifiedBy = VALUES(createdBy)
            `,
            [productRows[0]?.productId ?? null, design, remaining, remaining, adminId]
        );

        released.push({ stockBatchId: null, batchId: 'LEGACY', qty: remaining });
        remaining = 0;
    }

    return { releasedQty: Number(qty || 0), unattributedQty: 0, released };
}

/**
 * Allocate remaining prm batch stock to the waitlist. Mirrors
 * allocateStockToWaitlist, but drains the locked batches oldest-first and
 * records every order-batch pair in the ledger.
 */
// excludeOrderId keeps this from immediately re-absorbing leftover batch stock
// back into the order that was just approved in the same transaction — its
// productionQty (e.g. a shortfall left on purpose by a manual batch pick)
// should only be filled by a later, separate action, not this one.
async function allocatePrmWaitlistFromBatches(connection, design, batches, adminId, excludeOrderId) {
    let remainingStock = batches.reduce((sum, b) => sum + b.availableQty, 0);

    const [pendingRows] = await connection.query(
        `
        SELECT
        id,
        cartId,
        dealerId,
        design,
        stockType,
        requestedQty,
        approvedQty,
        productionQty,
        createdOn
        FROM orders
        WHERE design = ?
        AND stockType = 'prm'
        AND productionQty > 0
        AND isDeleted = 0
        AND status NOT IN ('Cancelled', 'Rejected')
        ${excludeOrderId ? 'AND id != ?' : ''}
        ORDER BY
        COALESCE(modifiedOn, approvedOn, createdOn) ASC,
        id ASC
        FOR UPDATE
        `,
        excludeOrderId ? [design, excludeOrderId] : [design]
    );

    const allocations = [];
    let totalAllocatedQty = 0;

    for (const order of pendingRows) {
        if (remainingStock <= 0) break;

        const pendingQty = Number(order.productionQty || 0);

        if (pendingQty <= 0) continue;

        const allocateQty = Math.min(remainingStock, pendingQty);
        const entries = drainPrmBatches(batches, allocateQty);

        const newApprovedQty = Number(order.approvedQty || 0) + allocateQty;
        const newProductionQty = pendingQty - allocateQty;

        await connection.query(
            `
            UPDATE orders
            SET
                approvedQty = ?,
                productionQty = ?,
                modifiedOn = NOW()
            WHERE id = ?
            `,
            [newApprovedQty, newProductionQty, order.id]
        );

        await recordBatchLedger(connection, { orderId: order.id, design, entries, allocationType: 'AutoStockAllocation', adminId });

        remainingStock -= allocateQty;
        totalAllocatedQty += allocateQty;

        allocations.push({
            orderId: order.id,
            cartId: order.cartId,
            dealerId: order.dealerId,
            design: order.design,
            stockType: order.stockType,
            allocatedQty: allocateQty,
            approvedQty: newApprovedQty,
            productionQty: newProductionQty,
            batches: entries.map((e) => ({ batch: e.batchId, qty: e.qty })),
        });
    }

    return { allocations, totalAllocatedQty, remainingStock };
}

function getDesignOrderStatus({
  totalRequestedQty,
  totalApprovedQty,
  totalProductionQty,
  submittedItems,
  rejectedItems,
  totalOrders,
}) {
  if (totalOrders === 0) {
    return "No Orders";
  }

  if (rejectedItems === totalOrders) {
    return "Rejected";
  }

  if (submittedItems > 0) {
    return "Action Required";
  }

  if (totalRequestedQty > 0 && totalApprovedQty <= totalRequestedQty && totalProductionQty === 0) {
    return "Fully Approved";
  }

  if (totalApprovedQty > 0 && totalProductionQty > 0) {
    return "Partially Approved";
  }

  if (totalApprovedQty === 0 && totalProductionQty > 0) {
    return "Production Pending";
  }

  return "In Progress";
}

function getOrderNotes(request) {
  try {
    const value = new URL(request.url).searchParams.get('notes');
    if (value === null) return undefined;

    const notes = value.trim();
    return notes ? notes.slice(0, 2000) : null;
  } catch (_) {
    return undefined;
  }
}

function getPrmAllocationMode(request) {
  try {
    return new URL(request.url).searchParams.get('allocationMode') === 'production'
      ? 'production'
      : 'allocate';
  } catch (_) {
    return 'allocate';
  }
}
