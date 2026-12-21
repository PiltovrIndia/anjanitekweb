// Team order totals for the sales hierarchy (user.mapTo is each person's parent).
//
// carts: one row per distinct (cartId, userId, dealerId) in scope, with
//   totalRequestedQty, totalApprovedQty and totalProductionQty.
// users: rows of { id, mapTo } for every user.
//
// Returns one row per person who has anyone mapped under them:
//   { executiveId, cartCount, <the three quantity totals>, memberCount }
// cartCount counts each distinct cartId once, whether the person placed it,
// it was placed for them as a dealer, or anyone below them placed it or
// received it. Quantities follow the same rule. memberCount is how many people are mapped below them.
const QUANTITIES = ['totalRequestedQty', 'totalApprovedQty', 'totalProductionQty'];

export function teamOrderSummary(carts, users) {
    const parentOf = new Map();
    for (const user of users) {
        const id = user.id == null ? '' : String(user.id);
        const parent = user.mapTo == null ? '' : String(user.mapTo).trim();
        if (id && parent && parent !== '-' && parent !== id) parentOf.set(id, parent);
    }

    // Self plus everyone above, stopping at a cycle or after a sane depth.
    const lineage = new Map();
    const selfAndAncestors = (start) => {
        if (lineage.has(start)) return lineage.get(start);
        const chain = [];
        const seen = new Set();
        let current = start;
        while (current && !seen.has(current) && chain.length < 50) {
            seen.add(current);
            chain.push(current);
            current = parentOf.get(current);
        }
        lineage.set(start, chain);
        return chain;
    };

    const memberCount = new Map();
    for (const id of parentOf.keys()) {
        for (const ancestor of selfAndAncestors(id).slice(1)) {
            memberCount.set(ancestor, (memberCount.get(ancestor) || 0) + 1);
        }
    }

    const totals = new Map();
    for (const person of memberCount.keys()) {
        totals.set(person, {
            carts: new Set(), totalRequestedQty: 0, totalApprovedQty: 0, totalProductionQty: 0,
        });
    }
    for (const cart of carts) {
        const people = new Set();
        for (const owner of [cart.userId, cart.dealerId]) {
            if (owner == null || owner === '') continue;
            for (const person of selfAndAncestors(String(owner))) people.add(person);
        }
        for (const person of people) {
            const total = totals.get(person);
            if (!total) continue;
            // COUNT(DISTINCT cartId) ignores NULL, so do the same here.
            if (cart.cartId != null) total.carts.add(String(cart.cartId));
            for (const key of QUANTITIES) total[key] += Number(cart[key] || 0);
        }
    }

    return [...totals.entries()].map(([executiveId, { carts: ids, ...quantities }]) => ({
        executiveId,
        cartCount: ids.size,
        ...quantities,
        memberCount: memberCount.get(executiveId),
    }));
}
