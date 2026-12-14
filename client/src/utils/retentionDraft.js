/**
 * Pure draft retention helpers: scoped storage keys, provisional pricing,
 * overseas & purse validation, and RTM card projections.
 */

export function buildRetentionDraftKey({ userId, seasonId, teamCode, configVersion }) {
    if (!seasonId || !teamCode) return null;
    const u = userId ? String(userId) : 'anon';
    const v = configVersion ? String(configVersion) : 'v0';
    return `retention_draft:${u}:${String(seasonId)}:${String(teamCode).toUpperCase()}:${v}`;
}

export function loadScopedRetentionDraft(storageKey, eligiblePlayers = [], maxRetentions = 0) {
    if (!storageKey || typeof window === 'undefined' || !window.localStorage) return [];
    try {
        const raw = window.localStorage.getItem(storageKey);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const validSet = new Set(eligiblePlayers.map((p) => String(p._id)));
        const unique = [];
        for (const id of parsed) {
            const s = String(id || '');
            if (s && validSet.has(s) && !unique.includes(s)) {
                unique.push(s);
            }
            if (maxRetentions > 0 && unique.length >= maxRetentions) break;
        }
        return unique;
    } catch {
        return [];
    }
}

export function saveScopedRetentionDraft(storageKey, ids) {
    if (!storageKey || typeof window === 'undefined' || !window.localStorage) return;
    try {
        if (!Array.isArray(ids) || ids.length === 0) {
            window.localStorage.removeItem(storageKey);
            return;
        }
        window.localStorage.setItem(storageKey, JSON.stringify(ids));
    } catch {
        // Ignore storage quota / private mode failures
    }
}

export function clearScopedRetentionDraft(storageKey) {
    if (!storageKey || typeof window === 'undefined' || !window.localStorage) return;
    try {
        window.localStorage.removeItem(storageKey);
    } catch {
        // Ignore
    }
}

export function computeDraftSlotPrice(retentionConfig, order, playerDoc) {
    if (!retentionConfig || !retentionConfig.pricingMode) {
        return { price: null, error: 'Retention pricing is not configured.' };
    }
    if (retentionConfig.pricingMode === 'PREDEFINED_SLOTS') {
        const raw = retentionConfig.predefinedSlotPrices?.[order - 1];
        const parsed = Number(raw);
        if (!Number.isFinite(parsed) || parsed <= 0) {
            return { price: null, error: `Missing slot ${order} price.` };
        }
        return { price: parsed, error: null };
    }
    if (retentionConfig.pricingMode === 'PREVIOUS_PRICE') {
        const prev = Number(playerDoc?.formerSoldPrice);
        if (!Number.isFinite(prev) || prev <= 0) {
            return { price: null, error: 'Missing previous season purchase price.' };
        }
        return { price: prev, error: null };
    }
    return { price: null, error: `Unsupported pricing mode: ${retentionConfig.pricingMode}` };
}

export function calculateProvisionalRetentionSummary({
    draftIds = [],
    eligiblePlayers = [],
    retentionConfig = {},
    totalPurse = 120,
    maxOverseas = 8,
    rtmBreakdown = {}
}) {
    const byId = new Map(eligiblePlayers.map((p) => [String(p._id), p]));
    const maxRetentions = Number(retentionConfig?.maxRetentions || 0);
    const items = [];
    let totalCost = 0;
    let overseasCount = 0;
    let hasPriceError = false;

    const selectedSet = new Set();
    draftIds.forEach((id, idx) => {
        const sid = String(id);
        const player = byId.get(sid);
        if (!player) return;
        selectedSet.add(sid);
        const order = idx + 1;
        const { price, error } = computeDraftSlotPrice(retentionConfig, order, player);
        if (error || price == null) {
            hasPriceError = true;
        } else {
            totalCost += price;
        }
        if (player.isOverseas) overseasCount += 1;
        items.push({
            order,
            player,
            price,
            priceError: error
        });
    });

    totalCost = Number(totalCost.toFixed(2));
    const initialPurse = Number(totalPurse || 120);
    const remainingPurse = Number((initialPurse - totalCost).toFixed(2));
    const releasedPlayers = eligiblePlayers.filter((p) => !selectedSet.has(String(p._id)));

    const selectedCount = items.length;
    const unusedSlots = Math.max(0, maxRetentions - selectedCount);
    const baseRtm = Number(rtmBreakdown?.baseRtm ?? retentionConfig?.baseRtmCards ?? 0);
    const bonusRtm = Number(rtmBreakdown?.bonusRtm ?? 0);
    const usedRtm = Number(rtmBreakdown?.usedRtm ?? 0);
    const expectedAvailableRtm = Math.max(0, baseRtm + unusedSlots + bonusRtm - usedRtm);

    const exceedsMax = selectedCount > maxRetentions;
    const exceedsOverseas = overseasCount > Number(maxOverseas ?? 8);
    const exceedsPurse = totalCost > initialPurse;

    return {
        items,
        releasedPlayers,
        selectedCount,
        maxRetentions,
        remainingSlots: Math.max(0, maxRetentions - selectedCount),
        totalCost,
        totalPurse: initialPurse,
        remainingPurse,
        overseasCount,
        hasPriceError,
        exceedsMax,
        exceedsOverseas,
        exceedsPurse,
        isValid: !hasPriceError && !exceedsMax && !exceedsOverseas && !exceedsPurse,
        rtmProjection: {
            baseRtm,
            unusedSlots,
            bonusRtm,
            usedRtm,
            expectedAvailableRtm
        }
    };
}
