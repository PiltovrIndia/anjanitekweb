// Team order totals for the sales hierarchy (user.mapTo is each person's parent).
//
// carts: rows of { cartId, userId, dealerId } for the orders in scope.
// users: rows of { id, mapTo } for every user.
//
// Returns one row per person who has anyone mapped under them:
//   { executiveId, cartCount, memberCount }
// cartCount counts each distinct cartId once, whether the person placed it,
// it was placed for them as a dealer, or anyone below them placed it or
// received it. memberCount is how many people are mapped below them.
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

    const cartsByPerson = new Map();
    for (const cart of carts) {
        if (cart.cartId == null || cart.cartId === '') continue;
        const cartId = String(cart.cartId);
        const people = new Set();
        for (const owner of [cart.userId, cart.dealerId]) {
            if (owner == null || owner === '') continue;
            for (const person of selfAndAncestors(String(owner))) people.add(person);
        }
        for (const person of people) {
            if (!memberCount.has(person)) continue;
            if (!cartsByPerson.has(person)) cartsByPerson.set(person, new Set());
            cartsByPerson.get(person).add(cartId);
        }
    }

    return [...memberCount.entries()].map(([executiveId, members]) => ({
        executiveId,
        cartCount: cartsByPerson.get(executiveId)?.size || 0,
        memberCount: members,
    }));
}
