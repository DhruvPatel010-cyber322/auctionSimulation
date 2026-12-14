import { hydrateSeasonPlayer, SEASON_PLAYER_POPULATE } from './seasonContext.js';

export class AcquisitionError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'AcquisitionError';
        this.statusCode = statusCode;
    }
}

export function roundCurrency(value) {
    return Math.round(Number(value) * 10000) / 10000;
}

export function normalizeTeamCode(value) {
    return String(value || '').trim().toUpperCase();
}

/**
 * Checks whether a country string indicates an overseas player.
 * Treats India / IND (case-insensitive) as domestic.
 */
export function isCountryOverseas(country) {
    const normalized = String(country || '').trim().toLowerCase();
    return normalized !== 'india' && normalized !== 'ind';
}

/**
 * Resolves authoritative auction & acquisition configuration from child Season,
 * parent Tournament fallback, optional live state fallback, and approved defaults.
 * Preserves explicit null for optional minSquadSize / maxPurseCeiling (never converts null to 0).
 */
export function resolveAcquisitionConfig(ctx, state = null) {
    const seasonCfg = ctx?.seasonDoc?.auctionConfig || {};
    const parentCfg = ctx?.parentTournament?.config || {};

    const setOverrideBid = state?.setState?.active && state?.setState?.bidDurationSeconds != null
        ? state.setState.bidDurationSeconds
        : null;
    const rawMaxSquad = seasonCfg.maxSquadSize ?? parentCfg.maxSquadSize ?? 25;
    const rawMaxOverseas = seasonCfg.maxOverseas ?? parentCfg.maxOverseas ?? 8;
    const rawDefaultPurse = seasonCfg.defaultPurse ?? parentCfg.defaultPurse ?? 120;
    const rawBidDuration = setOverrideBid ?? seasonCfg.bidDuration ?? parentCfg.bidDuration ?? state?.bidDuration ?? 30;

    const maxSquadSize = Number(rawMaxSquad);
    const maxOverseas = Number(rawMaxOverseas);
    const defaultPurse = Number(rawDefaultPurse);
    const bidDuration = Number(rawBidDuration);

    let minSquadSize = null;
    if (seasonCfg.minSquadSize !== null && seasonCfg.minSquadSize !== undefined) {
        const parsed = Number(seasonCfg.minSquadSize);
        if (Number.isFinite(parsed) && parsed >= 0) minSquadSize = parsed;
    } else if (parentCfg.minSquadSize !== null && parentCfg.minSquadSize !== undefined) {
        const parsed = Number(parentCfg.minSquadSize);
        if (Number.isFinite(parsed) && parsed >= 0) minSquadSize = parsed;
    }

    let maxPurseCeiling = null;
    if (seasonCfg.maxPurseCeiling !== null && seasonCfg.maxPurseCeiling !== undefined) {
        const parsed = Number(seasonCfg.maxPurseCeiling);
        if (Number.isFinite(parsed) && parsed >= 0) maxPurseCeiling = parsed;
    } else if (parentCfg.maxPurseCeiling !== null && parentCfg.maxPurseCeiling !== undefined) {
        const parsed = Number(parentCfg.maxPurseCeiling);
        if (Number.isFinite(parsed) && parsed >= 0) maxPurseCeiling = parsed;
    }

    return {
        maxSquadSize: Number.isFinite(maxSquadSize) && maxSquadSize > 0 ? maxSquadSize : 25,
        maxOverseas: Number.isFinite(maxOverseas) && maxOverseas >= 0 ? maxOverseas : 8,
        defaultPurse: Number.isFinite(defaultPurse) && defaultPurse > 0 ? defaultPurse : 120,
        bidDuration: Number.isFinite(bidDuration) && bidDuration > 0 ? bidDuration : 30,
        minSquadSize,
        maxPurseCeiling
    };
}

/**
 * Resolves the inter-player transition countdown in seconds (independent of bidDuration).
 * Default: 5 seconds. Preserves explicit 0 when configured.
 */
export function resolveTransitionDurationSeconds(ctx, state = null) {
    const seasonCfg = ctx?.seasonDoc?.auctionConfig || {};
    const parentCfg = ctx?.parentTournament?.config || {};
    const setOverrideTrans = state?.setState?.active && state?.setState?.transitionDurationSeconds !== null && state?.setState?.transitionDurationSeconds !== undefined
        ? state.setState.transitionDurationSeconds
        : null;
    const raw =
        setOverrideTrans ??
        seasonCfg.transitionDuration ??
        parentCfg.transitionDuration ??
        state?.transitionDurationSeconds ??
        5;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 5;
}

/**
 * Resolves the RTM decision stage countdown duration in seconds.
 * Priority: active set override -> state fallback -> season config -> parent config -> default 30s.
 */
export function resolveRtmDecisionDurationSeconds(ctx, state = null) {
    const seasonCfg = ctx?.seasonDoc?.auctionConfig || {};
    const parentCfg = ctx?.parentTournament?.config || {};
    const setOverrideRtm = state?.setState?.active && state?.setState?.rtmDurationSeconds != null
        ? state.setState.rtmDurationSeconds
        : null;
    const raw =
        setOverrideRtm ??
        state?.rtmDurationSeconds ??
        seasonCfg.rtmDecisionDuration ??
        parentCfg.rtmDecisionDuration ??
        30;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

/**
 * Validates and resolves per-set configurable auction timings before starting a set.
 */
export function validateSetTimingInput(input = {}, fallback = {}) {
    const rawBid = input.bidDurationSeconds !== undefined && input.bidDurationSeconds !== null && input.bidDurationSeconds !== ''
        ? input.bidDurationSeconds
        : (fallback.bidDurationSeconds ?? 30);
    const rawTrans = input.transitionDurationSeconds !== undefined && input.transitionDurationSeconds !== null && input.transitionDurationSeconds !== ''
        ? input.transitionDurationSeconds
        : (fallback.transitionDurationSeconds ?? 5);
    const rawRtm = input.rtmDurationSeconds !== undefined && input.rtmDurationSeconds !== null && input.rtmDurationSeconds !== ''
        ? input.rtmDurationSeconds
        : (fallback.rtmDurationSeconds ?? 30);

    const bidDurationSeconds = Number(rawBid);
    const transitionDurationSeconds = Number(rawTrans);
    const rtmDurationSeconds = Number(rawRtm);

    if (!Number.isInteger(bidDurationSeconds) || bidDurationSeconds < 5 || bidDurationSeconds > 300) {
        throw new AcquisitionError('Bid duration per set must be a whole number between 5 and 300 seconds.', 400);
    }
    if (!Number.isInteger(transitionDurationSeconds) || transitionDurationSeconds < 0 || transitionDurationSeconds > 120) {
        throw new AcquisitionError('Next-player transition delay must be a whole number between 0 and 120 seconds.', 400);
    }
    if (!Number.isInteger(rtmDurationSeconds) || rtmDurationSeconds < 5 || rtmDurationSeconds > 300) {
        throw new AcquisitionError('RTM decision duration per stage must be a whole number between 5 and 300 seconds.', 400);
    }

    return {
        bidDurationSeconds,
        transitionDurationSeconds,
        rtmDurationSeconds
    };
}

/**
 * Resolves authoritative overseas classification for legacy Season 1 Player or Season 2+ SeasonPlayer.
 * Rejects unresolved identities or missing metadata rather than silently classifying as domestic.
 */
export function resolveAuthoritativePlayerOverseas(ctx, rawDoc, hydrated = null) {
    const isSeasonOne = Boolean(ctx?.isSeasonOne);

    if (!isSeasonOne) {
        const gp = rawDoc?.globalPlayerId && typeof rawDoc.globalPlayerId === 'object' && rawDoc.globalPlayerId.name
            ? rawDoc.globalPlayerId
            : null;
        const mp = rawDoc?.masterPlayerId && typeof rawDoc.masterPlayerId === 'object' && rawDoc.masterPlayerId.name
            ? rawDoc.masterPlayerId
            : null;
        const profile = gp || mp;

        if (profile) {
            if (typeof profile.isOverseas === 'boolean') return profile.isOverseas;
            if (profile.country && String(profile.country).trim()) {
                return isCountryOverseas(profile.country);
            }
            throw new AcquisitionError(
                `Missing overseas metadata for player ${profile.name || String(rawDoc?._id)}.`,
                409
            );
        }

        // Unpopulated identity reference (e.g. broken or deleted GlobalPlayer/master reference)
        if (rawDoc?.globalPlayerId || rawDoc?.masterPlayerId) {
            throw new AcquisitionError(
                `Unresolved player identity metadata for player ${String(rawDoc?._id)}; cannot classify overseas status safely.`,
                409
            );
        }

        // Already-hydrated or flat fixture object without a nested reference
        if (typeof hydrated?.isOverseas === 'boolean') return hydrated.isOverseas;
        if (typeof rawDoc?.isOverseas === 'boolean') return rawDoc.isOverseas;
        if (hydrated?.country && String(hydrated.country).trim()) return isCountryOverseas(hydrated.country);
        if (rawDoc?.country && String(rawDoc.country).trim()) return isCountryOverseas(rawDoc.country);

        throw new AcquisitionError(
            `Unresolved player identity metadata for player ${String(rawDoc?._id)}; cannot classify overseas status safely.`,
            409
        );
    }

    // Legacy Season 1: Player document holds direct profile fields (and optional globalPlayerId)
    const gp = rawDoc?.globalPlayerId && typeof rawDoc.globalPlayerId === 'object' && rawDoc.globalPlayerId.name
        ? rawDoc.globalPlayerId
        : null;
    if (gp) {
        if (typeof gp.isOverseas === 'boolean') return gp.isOverseas;
        if (gp.country && String(gp.country).trim()) return isCountryOverseas(gp.country);
    }

    if (typeof hydrated?.isOverseas === 'boolean') return hydrated.isOverseas;
    if (typeof rawDoc?.isOverseas === 'boolean') return rawDoc.isOverseas;
    if (hydrated?.country && String(hydrated.country).trim()) return isCountryOverseas(hydrated.country);
    if (rawDoc?.country && String(rawDoc.country).trim()) return isCountryOverseas(rawDoc.country);

    throw new AcquisitionError(
        `Missing overseas metadata for player ${hydrated?.name || rawDoc?.name || String(rawDoc?._id)}.`,
        409
    );
}

/**
 * Computes authoritative squadSize & overseasCount directly from owned SOLD/RETAINED player records.
 */
export async function resolveAuthoritativeTeamCounts(ctx, PlayerModel, teamDoc, session = null) {
    const teamCode = normalizeTeamCode(teamDoc?.code);
    if (!PlayerModel || typeof PlayerModel.find !== 'function') {
        return {
            squadSize: Number(teamDoc?.squadSize || 0),
            overseasCount: Number(teamDoc?.overseasCount || 0),
            ownedIds: Array.isArray(teamDoc?.playersBought) ? teamDoc.playersBought : []
        };
    }

    let query = PlayerModel.find({
        ...(ctx?.scopeFilter || {}),
        soldToTeam: teamCode,
        status: { $in: ['SOLD', 'RETAINED'] }
    });
    if (query && typeof query.select === 'function') {
        query = query.select('soldToTeam status country isOverseas name globalPlayerId masterPlayerId');
    }
    if (session && query && typeof query.session === 'function') {
        query = query.session(session);
    }
    if (!ctx?.isSeasonOne && query && typeof query.populate === 'function') {
        query = query.populate(
            SEASON_PLAYER_POPULATE.map((p) => ({
                ...p,
                options: { ...(p.options || {}), session: null }
            }))
        );
    }
    if (query && typeof query.lean === 'function') {
        query = query.lean();
    }

    const ownedDocs = await query;
    let overseasCount = 0;

    for (const rawDoc of ownedDocs) {
        const hydrated = ctx?.isSeasonOne ? rawDoc : hydrateSeasonPlayer(rawDoc);
        if (resolveAuthoritativePlayerOverseas(ctx, rawDoc, hydrated)) {
            overseasCount += 1;
        }
    }

    return {
        squadSize: ownedDocs.length,
        overseasCount,
        ownedIds: ownedDocs.map((d) => d._id)
    };
}

/**
 * Validates and normalizes parent Tournament / child Season auction configuration fields.
 * Preserves explicit `0` for transitionDuration and `null` for optional minSquadSize/maxPurseCeiling.
 */
export function validateAuctionConfigFields(input = {}, existing = {}, { requireExplicit = false } = {}) {
    if (input !== null && input !== undefined && typeof input !== 'object') {
        throw new AcquisitionError('Configuration must be an object.', 400);
    }
    const src = input || {};
    const prev = existing || {};

    const pickNumeric = (key, fallbackVal) => {
        if (Object.prototype.hasOwnProperty.call(src, key)) return src[key];
        if (!requireExplicit && prev[key] !== undefined && prev[key] !== null) return prev[key];
        return fallbackVal;
    };

    const rawPurse = pickNumeric('defaultPurse', 120);
    const defaultPurse = Number(rawPurse);
    if (rawPurse === '' || rawPurse === null || !Number.isFinite(defaultPurse) || defaultPurse <= 0) {
        throw new AcquisitionError('Initial purse must be a positive number greater than 0.', 400);
    }

    const rawMaxSquad = pickNumeric('maxSquadSize', 25);
    const maxSquadSize = Number(rawMaxSquad);
    if (rawMaxSquad === '' || rawMaxSquad === null || !Number.isInteger(maxSquadSize) || maxSquadSize < 1) {
        throw new AcquisitionError('Maximum squad size must be an integer >= 1.', 400);
    }

    const rawMaxOverseas = pickNumeric('maxOverseas', 8);
    const maxOverseas = Number(rawMaxOverseas);
    if (rawMaxOverseas === '' || rawMaxOverseas === null || !Number.isInteger(maxOverseas) || maxOverseas < 0) {
        throw new AcquisitionError('Maximum overseas players must be an integer >= 0.', 400);
    }
    if (maxOverseas > maxSquadSize) {
        throw new AcquisitionError('Maximum overseas players cannot exceed maximum squad size.', 400);
    }

    const rawBidDuration = pickNumeric('bidDuration', 30);
    const bidDuration = Number(rawBidDuration);
    if (rawBidDuration === '' || rawBidDuration === null || !Number.isInteger(bidDuration) || bidDuration < 1) {
        throw new AcquisitionError('Bid duration must be an integer >= 1 second.', 400);
    }

    const rawTransition = pickNumeric('transitionDuration', 5);
    const transitionDuration = Number(rawTransition);
    if (
        rawTransition === '' ||
        rawTransition === null ||
        !Number.isInteger(transitionDuration) ||
        transitionDuration < 0
    ) {
        throw new AcquisitionError('Automatic transition delay must be an integer >= 0 seconds.', 400);
    }

    let minSquadSize = null;
    const rawMinSquad = Object.prototype.hasOwnProperty.call(src, 'minSquadSize')
        ? src.minSquadSize
        : prev.minSquadSize ?? null;
    if (rawMinSquad !== null && rawMinSquad !== undefined && rawMinSquad !== '') {
        const parsedMin = Number(rawMinSquad);
        if (!Number.isInteger(parsedMin) || parsedMin < 0) {
            throw new AcquisitionError('Minimum squad size must be a non-negative integer when provided.', 400);
        }
        if (parsedMin > maxSquadSize) {
            throw new AcquisitionError('Minimum squad size cannot exceed maximum squad size.', 400);
        }
        minSquadSize = parsedMin;
    }

    let maxPurseCeiling = null;
    const rawCeiling = Object.prototype.hasOwnProperty.call(src, 'maxPurseCeiling')
        ? src.maxPurseCeiling
        : prev.maxPurseCeiling ?? null;
    if (rawCeiling !== null && rawCeiling !== undefined && rawCeiling !== '') {
        const parsedCeiling = Number(rawCeiling);
        if (!Number.isFinite(parsedCeiling) || parsedCeiling < 0) {
            throw new AcquisitionError('Maximum purse ceiling must be a non-negative number when provided.', 400);
        }
        maxPurseCeiling = parsedCeiling;
    }

    return {
        defaultPurse: roundCurrency(defaultPurse),
        maxSquadSize,
        maxOverseas,
        bidDuration,
        transitionDuration,
        minSquadSize,
        maxPurseCeiling
    };
}
