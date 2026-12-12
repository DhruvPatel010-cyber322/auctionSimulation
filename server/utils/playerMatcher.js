/**
 * Shared player matching utility for live-points sync and weekly audit.
 * Priority:
 *   1. Exact playerId match
 *   2. Exact normalized name match
 *   3. Unambiguous normalized token match (no unrestricted substring matching)
 */

/** Strip role/status suffixes the API appends to player names */
export function normalizeApiName(raw) {
    if (!raw) return '';
    return String(raw)
        .replace(/\s*\((c|wk|ip|rp|impact\s*player)\)\s*/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeCompact(name) {
    return normalizeApiName(name)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
}

function tokenize(name) {
    return normalizeApiName(name)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
}

function isTokenMatch(dbName, apiName) {
    const dbTokens = tokenize(dbName);
    const apiTokens = tokenize(apiName);
    if (dbTokens.length === 0 || apiTokens.length === 0) return false;

    // 1. Same tokens in any order (handles "Kohli Virat" vs "Virat Kohli")
    if (dbTokens.length === apiTokens.length) {
        const sortedDb = [...dbTokens].sort().join(' ');
        const sortedApi = [...apiTokens].sort().join(' ');
        if (sortedDb === sortedApi) return true;
    }

    // 2. Multi-token match with exact surname and matching first token or initial
    //    e.g., "R Ashwin" vs "Ravichandran Ashwin", "V Kohli" vs "Virat Kohli"
    if (dbTokens.length >= 2 && apiTokens.length >= 2) {
        const dbLast = dbTokens[dbTokens.length - 1];
        const apiLast = apiTokens[apiTokens.length - 1];
        if (dbLast === apiLast) {
            const dbFirst = dbTokens[0];
            const apiFirst = apiTokens[0];
            if (dbFirst === apiFirst) return true;
            if (apiFirst.length === 1 && dbFirst.startsWith(apiFirst)) return true;
            if (dbFirst.length === 1 && apiFirst.startsWith(dbFirst)) return true;
        }
    }

    // 3. Collapsed initials + surname (e.g., "K L Rahul" vs "KL Rahul", "M S Dhoni" vs "MS Dhoni")
    if (dbTokens.length >= 2 && apiTokens.length >= 2) {
        const dbLast = dbTokens[dbTokens.length - 1];
        const apiLast = apiTokens[apiTokens.length - 1];
        if (dbLast === apiLast) {
            const dbInit = dbTokens.slice(0, -1).map(t => t[0]).join('');
            const apiInit = apiTokens.slice(0, -1).map(t => t[0]).join('');
            const dbPrefix = dbTokens.slice(0, -1).join('');
            const apiPrefix = apiTokens.slice(0, -1).join('');
            if (dbInit === apiPrefix || apiInit === dbPrefix) return true;
        }
    }

    return false;
}

/**
 * Finds a unique matching DB player for an API player record.
 * Priority:
 *   1. Exact stable global_player_id (globalPlayerCode / globalPlayerId) or external player_id
 *   2. Exact normalized name match
 *   3. Unambiguous normalized token match
 * Returns { player, matchType, ambiguous, candidates }.
 */
export function findUniqueDbPlayer(dbPlayers, apiPlayer) {
    const apiGlobalCode = apiPlayer?.global_player_id != null && apiPlayer.global_player_id !== ''
        ? String(apiPlayer.global_player_id).trim()
        : null;
    const apiId = apiPlayer?.player_id != null && apiPlayer.player_id !== ''
        ? String(apiPlayer.player_id).trim()
        : null;
    const rawName = apiPlayer?.player ?? apiPlayer?.name ?? '';
    const normalizedName = normalizeApiName(rawName);

    // 1A. Exact stable Global Player identity match if provided
    if (apiGlobalCode) {
        const gpMatches = dbPlayers.filter(
            (p) =>
                (p.globalPlayerCode && String(p.globalPlayerCode).trim().toUpperCase() === apiGlobalCode.toUpperCase()) ||
                (p.globalPlayerId && String(p.globalPlayerId).trim() === apiGlobalCode)
        );
        if (gpMatches.length === 1) {
            return { player: gpMatches[0], matchType: 'globalPlayerId', ambiguous: false, candidates: [] };
        }
        if (gpMatches.length > 1) {
            return {
                player: null,
                matchType: 'globalPlayerId',
                ambiguous: true,
                candidates: gpMatches.map((m) => m.name)
            };
        }
    }

    // 1B. Exact external playerId match
    if (apiId) {
        const idMatches = dbPlayers.filter(
            p => p.playerId != null && String(p.playerId).trim() === apiId
        );
        if (idMatches.length === 1) {
            return { player: idMatches[0], matchType: 'playerId', ambiguous: false, candidates: [] };
        }
        if (idMatches.length > 1) {
            return {
                player: null,
                matchType: 'playerId',
                ambiguous: true,
                candidates: idMatches.map(m => m.name)
            };
        }
    }

    if (!normalizedName) {
        return { player: null, matchType: 'none', ambiguous: false, candidates: [] };
    }

    // 2. Exact normalized name match
    const targetCompact = normalizeCompact(normalizedName);
    const exactMatches = dbPlayers.filter(p => normalizeCompact(p.name) === targetCompact);
    if (exactMatches.length === 1) {
        return { player: exactMatches[0], matchType: 'exactName', ambiguous: false, candidates: [] };
    }
    if (exactMatches.length > 1) {
        return {
            player: null,
            matchType: 'exactName',
            ambiguous: true,
            candidates: exactMatches.map(m => m.name)
        };
    }

    // 3. Unambiguous normalized token match
    const tokenMatches = dbPlayers.filter(p => isTokenMatch(p.name, normalizedName));
    if (tokenMatches.length === 1) {
        return { player: tokenMatches[0], matchType: 'token', ambiguous: false, candidates: [] };
    }
    if (tokenMatches.length > 1) {
        return {
            player: null,
            matchType: 'token',
            ambiguous: true,
            candidates: tokenMatches.map(m => m.name)
        };
    }

    return { player: null, matchType: 'none', ambiguous: false, candidates: [] };
}
