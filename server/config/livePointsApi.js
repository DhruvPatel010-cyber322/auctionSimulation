const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Reads and validates LIVE_POINTS_API_URL from environment variables.
 * Never logs or exposes the full environment or secrets.
 */
export function getLivePointsApiUrl() {
    const rawUrl = process.env.LIVE_POINTS_API_URL;
    if (!rawUrl || !rawUrl.trim()) {
        throw new Error('LIVE_POINTS_API_URL is not configured in server/.env');
    }

    const normalized = rawUrl.trim().replace(/\/+$/, '');
    let parsed;
    try {
        parsed = new URL(normalized);
    } catch {
        throw new Error('LIVE_POINTS_API_URL is not a valid URL');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('LIVE_POINTS_API_URL must use http or https protocol');
    }

    return normalized;
}

/**
 * Performs a GET request against the configured IPL live-points API with a 15s timeout.
 */
export async function fetchLivePointsApi(endpointPath, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const baseUrl = getLivePointsApiUrl();
    const path = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    return fetch(`${baseUrl}${path}`, {
        signal: AbortSignal.timeout(timeoutMs)
    });
}

/**
 * Aggregates raw perMatchPoints into season-total RAW Player.points.
 * Never applies captain or vice-captain multipliers.
 */
export function computeSeasonRawPoints(perMatchPoints = []) {
    const sums = perMatchPoints.reduce(
        (acc, mp) => {
            acc.total += Number(mp.total) || 0;
            acc.batting += Number(mp.batting) || 0;
            acc.bowling += Number(mp.bowling) || 0;
            acc.fielding += Number(mp.fielding) || 0;
            return acc;
        },
        { total: 0, batting: 0, bowling: 0, fielding: 0 }
    );

    return {
        total: Number(sums.total.toFixed(2)),
        batting: Number(sums.batting.toFixed(2)),
        bowling: Number(sums.bowling.toFixed(2)),
        fielding: Number(sums.fielding.toFixed(2)),
        announcement: 0
    };
}
