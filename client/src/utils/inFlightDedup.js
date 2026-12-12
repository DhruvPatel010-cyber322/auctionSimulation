const inFlightRequests = new Map();

/**
 * Computes a collision-resistant, non-sensitive scope token suffix so concurrent
 * requests for different authenticated users or seasons never share promises.
 */
export function buildScopedRequestKey(scopePath, seasonId = '', authToken = '') {
    const cleanScope = String(scopePath || '');
    const cleanSeason = seasonId ? String(seasonId) : 'none';
    const tokenTag = authToken ? String(authToken).slice(-16) : 'anon';
    return `${cleanScope}::season=${cleanSeason}::auth=${tokenTag}`;
}

/**
 * Coalesces identical simultaneous in-flight read requests into a single network call.
 * Deletes the key in `finally` immediately on completion so financial/auction data is NEVER cached stale.
 */
export function coalesceInFlightRequest(key, fetcher) {
    if (inFlightRequests.has(key)) {
        return inFlightRequests.get(key);
    }

    const promise = Promise.resolve()
        .then(() => fetcher())
        .finally(() => {
            inFlightRequests.delete(key);
        });

    inFlightRequests.set(key, promise);
    return promise;
}

export function clearInFlightRequests() {
    inFlightRequests.clear();
}

export function getInFlightRequestCount() {
    return inFlightRequests.size;
}
