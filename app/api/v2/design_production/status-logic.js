// Pure helpers for marking designs "Stop production" / "In production".

export const EDITOR_ROLES = ['superadmin', 'stockadmin']
export const MAX_DESIGNS = 2000

export const canChangeProduction = (role) => EDITOR_ROLES.includes(String(role || '').toLowerCase())

// Validates { userId, designs: [...], stopped: true|false }.
// Returns { userId, designs, stopped } with designs trimmed and de-duplicated, or { error }.
export function readStatusRequest(body) {
    if (!body || typeof body !== 'object') return { error: 'Invalid request' }
    const { userId, designs, stopped } = body
    if (typeof userId !== 'string' || !userId.trim()) return { error: 'Invalid user' }
    if (typeof stopped !== 'boolean') return { error: 'Choose Stop production or In production' }
    if (!Array.isArray(designs) || designs.length === 0) return { error: 'Select at least one design' }
    const clean = [...new Set(designs
        .filter((design) => typeof design === 'string' || typeof design === 'number')
        .map((design) => String(design).trim())
        .filter((design) => design.length > 0 && design.length <= 100))]
    if (clean.length === 0) return { error: 'Select at least one design' }
    if (clean.length > MAX_DESIGNS) return { error: `Select at most ${MAX_DESIGNS} designs at a time` }
    return { userId: userId.trim(), designs: clean, stopped }
}
