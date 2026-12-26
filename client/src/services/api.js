
import axios from 'axios';

import { API_BASE_URL } from '../config';
import { clearStoredAuthSession } from '../utils/jwt';
import { sanitizeInternalReturnPath } from '../utils/seasonSession';
import {
    buildScopedRequestKey,
    coalesceInFlightRequest,
    clearInFlightRequests
} from '../utils/inFlightDedup';

console.log('[API] Connecting to:', API_BASE_URL);

const api = axios.create({
    baseURL: API_BASE_URL,
    timeout: 45000,
    headers: {
        'Content-Type': 'application/json'
    }
});

// Add a request interceptor to attach token without clobbering explicit caller headers (e.g. Firebase ID tokens)
api.interceptors.request.use(
    (config) => {
        const hasExplicitAuth = Boolean(config.headers?.Authorization || config.headers?.authorization);
        if (!hasExplicitAuth) {
            const token = localStorage.getItem('token');
            if (token) {
                config.headers.Authorization = `Bearer ${token}`;
            }
        }
        return config;
    },
    (error) => {
        return Promise.reject(error);
    }
);

// Add a response interceptor to handle expired or invalidated sessions cleanly
api.interceptors.response.use(
    (response) => response,
    (error) => {
        const status = error.response?.status;
        const data = error.response?.data || {};
        const requestUrl = String(error.config?.url || '');
        const isAuthCredentialEndpoint =
            requestUrl.includes('/login') ||
            requestUrl.includes('/set-password');

        const isSessionExpiredError =
            Boolean(data.forceLogout) ||
            data.code === 'TOKEN_EXPIRED' ||
            data.code === 'INVALID_TOKEN' ||
            (status === 401 && !isAuthCredentialEndpoint && typeof data.message === 'string' && data.message.startsWith('Not authorized'));

        if (isSessionExpiredError) {
            clearInFlightRequests();
            clearStoredAuthSession();
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('auth:session-expired', { detail: { message: data.message } }));
                const path = window.location.pathname || '';
                if (!path.startsWith('/email-login') && !path.startsWith('/login')) {
                    const currentDest = `${path}${window.location.search || ''}${window.location.hash || ''}`;
                    const safeReturn = sanitizeInternalReturnPath(currentDest, { fallback: '', role: 'admin' });
                    const targetUrl = safeReturn
                        ? `/email-login?reason=session_expired&returnTo=${encodeURIComponent(safeReturn)}`
                        : '/email-login?reason=session_expired';
                    window.location.href = targetUrl;
                }
            }
        }
        return Promise.reject(error);
    }
);

export const login = async (teamCode, password, firebaseToken) => {
    // Explicitly send teamCode to match strict backend requirement
    const response = await api.post('/api/auth/login', { teamCode, password, firebaseToken });
    return response.data;
};

export const logout = async (teamId) => {
    const response = await api.post('/api/logout', { teamId });
    return response.data;
};

export const getTeams = async (seasonId = null) => {
    const token = typeof window !== 'undefined' ? window.localStorage?.getItem('token') : '';
    const key = buildScopedRequestKey('/api/teams', seasonId, token);
    return coalesceInFlightRequest(key, async () => {
        const config = seasonId ? { params: { seasonId } } : undefined;
        const response = await api.get('/api/teams', config);
        return response.data;
    });
};

export const getPlayers = async (filters = {}, seasonId = null) => {
    const merged = { ...(filters || {}) };
    if (seasonId && !merged.seasonId) {
        merged.seasonId = seasonId;
    }
    const params = new URLSearchParams(merged);
    const qs = params.toString();
    const url = qs ? `/api/players?${qs}` : '/api/players';
    const token = typeof window !== 'undefined' ? window.localStorage?.getItem('token') : '';
    const key = buildScopedRequestKey(url, seasonId || merged.seasonId, token);
    return coalesceInFlightRequest(key, async () => {
        const response = await api.get(url);
        return response.data;
    });
};

export const startAuction = async (seasonId = null) => {
    const response = await api.post('/api/auction/start', seasonId ? { seasonId } : {});
    return response.data;
};

export const startSetAuction = async (setNumber = null, seasonId = null, timingOptions = {}) => {
    const payload = {};
    if (setNumber !== null && setNumber !== undefined && setNumber !== '') payload.setNumber = Number(setNumber);
    if (seasonId) payload.seasonId = seasonId;
    if (timingOptions?.bidDurationSeconds !== undefined && timingOptions?.bidDurationSeconds !== '') {
        payload.bidDurationSeconds = Number(timingOptions.bidDurationSeconds);
    }
    if (timingOptions?.transitionDurationSeconds !== undefined && timingOptions?.transitionDurationSeconds !== '') {
        payload.transitionDurationSeconds = Number(timingOptions.transitionDurationSeconds);
    }
    if (timingOptions?.rtmDurationSeconds !== undefined && timingOptions?.rtmDurationSeconds !== '') {
        payload.rtmDurationSeconds = Number(timingOptions.rtmDurationSeconds);
    }
    const response = await api.post('/api/auction/set/start', payload);
    return response.data;
};

export const setAuctionMode = async (mode, seasonId = null) => {
    const payload = { mode };
    if (seasonId) payload.seasonId = seasonId;
    const response = await api.post('/api/auction/mode', payload);
    return response.data;
};

export const stopAutoSetAuction = async (seasonId = null) => {
    const response = await api.post('/api/auction/set/stop', seasonId ? { seasonId } : {});
    return response.data;
};

export const nextPlayer = async (seasonId = null) => {
    const response = await api.post('/api/auction/next', seasonId ? { seasonId } : {});
    return response.data;
};

export const placeBid = async (amount, options = {}) => {
    // Rely on Authorization header for team identification; forward expectedPlayerId/expectedRoundVersion/seasonId safely
    const payload = { amount };
    if (options?.expectedPlayerId) payload.expectedPlayerId = options.expectedPlayerId;
    if (options?.expectedRoundVersion !== undefined && options?.expectedRoundVersion !== null) {
        payload.expectedRoundVersion = options.expectedRoundVersion;
    }
    if (options?.seasonId) payload.seasonId = options.seasonId;
    const response = await api.post('/api/auction/bid', payload);
    return response.data;
};

export const endTurn = async (winner = null, amount = 0, seasonId = null) => {
    const payload = { winner, amount };
    if (seasonId) payload.seasonId = seasonId;
    const response = await api.post('/api/auction/end', payload);
    return response.data;
};

export const controlTimer = async (action, seasonId = null) => {
    // action: 'pause', 'resume', 'reset'
    const params = { action };
    if (seasonId) params.seasonId = seasonId;
    const response = await api.post('/api/auction/timer', seasonId ? { seasonId } : {}, { params });
    return response.data;
};

export const requeuePlayer = async (playerId, seasonId = null) => {
    try {
        const payload = { playerId };
        if (seasonId) payload.seasonId = seasonId;
        const response = await api.post('/api/auction/requeue', payload);
        return response.data;
    } catch (error) {
        console.error("Error requeueing player:", error);
        throw error;
    }
};

export const getAuctionStatus = async (seasonId = null) => {
    const config = seasonId ? { params: { seasonId } } : undefined;
    const response = await api.get('/api/auction/status', config);
    return response.data;
};

// --- ADMIN API ---
export const toggleTradingWindow = async (seasonId = null) => {
    const response = await api.post('/api/trades/toggle', seasonId ? { seasonId } : {});
    return response.data;
};

export const getSeasonTeamsAndUsers = async (seasonId) => {
    if (!seasonId) throw new Error('seasonId is required to load season teams and participants.');
    const response = await api.get(`/api/v2/auth/seasons/${seasonId}/teams`);
    return response.data;
};

export const assignSeasonTeam = async (seasonId, userId, teamCode, extra = {}) => {
    if (!seasonId) throw new Error('seasonId is required to assign a team.');
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/assign-team`, {
        userId,
        teamCode,
        ...extra
    });
    return response.data;
};

export const unassignSeasonTeam = async (seasonId, { assignmentId = null, userId = null, reason = '' } = {}) => {
    if (!seasonId) throw new Error('seasonId is required to unassign a team.');
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/unassign-team`, {
        assignmentId,
        userId,
        reason
    });
    return response.data;
};

export const lockSeasonPlayingXI = async (seasonId, isPlayingXILocked, extra = {}) => {
    if (!seasonId) throw new Error('seasonId is required to lock Playing XI.');
    const response = await api.put(`/api/v2/auth/seasons/${seasonId}/lock-playing-xi`, {
        isPlayingXILocked,
        ...extra
    });
    return response.data;
};

export const lockSeasonCaptaincy = async (seasonId, isCaptaincyLocked, extra = {}) => {
    if (!seasonId) throw new Error('seasonId is required to lock Captaincy.');
    const response = await api.put(`/api/v2/auth/seasons/${seasonId}/lock-captaincy`, {
        isCaptaincyLocked,
        ...extra
    });
    return response.data;
};

export const clearAllSeasonPlayingXI = async (seasonId, extra = {}) => {
    if (!seasonId) throw new Error('seasonId is required to clear Playing XI.');
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/clear-all-playing11`, extra);
    return response.data;
};

// --- TRADE API ---
export const createTradeProposal = async (tradeData) => {
    const response = await api.post('/api/trades/proposal', tradeData);
    return response.data;
};

export const getTradeProposals = async (teamId, params = {}) => {
    const response = await api.get(`/api/trades/proposals/${teamId}`, { params });
    return response.data;
};

export const getCompletedTrades = async (params = {}) => {
    const response = await api.get('/api/trades/completed', { params });
    return response.data;
};

export const respondTradeProposal = async (proposalId, status, expectedVersion = null) => {
    const payload = { status };
    if (expectedVersion != null) payload.expectedVersion = expectedVersion;
    const response = await api.put(`/api/trades/proposal/${proposalId}`, payload);
    return response.data;
};

export const counterTradeProposal = async (proposalId, payload) => {
    const response = await api.post(`/api/trades/proposal/${proposalId}/counter`, payload);
    return response.data;
};

export const cancelTradeProposal = async (proposalId, reason = '') => {
    const response = await api.post(`/api/trades/proposal/${proposalId}/cancel`, { reason });
    return response.data;
};

export const getAdminTrades = async (params = {}) => {
    const response = await api.get('/api/trades/admin/list', { params });
    return response.data;
};

export const adminCancelTradeProposal = async (proposalId, { seasonId = null, reason }) => {
    const response = await api.post(`/api/trades/admin/proposal/${proposalId}/cancel`, {
        ...(seasonId ? { seasonId } : {}),
        reason
    });
    return response.data;
};

export const getProfileStatus = async () => {
    const response = await api.get('/api/v2/auth/profile-status');
    return response.data;
};

// --- SCHEDULE API ---
export const getSchedule = async (params = {}) => {
    const query = {};
    if (params?.year) query.year = params.year;
    if (params?.seasonId) query.seasonId = params.seasonId;
    const response = await api.get('/api/schedule', Object.keys(query).length > 0 ? { params: query } : undefined);
    return response.data;
};

export const getScheduleYears = async () => {
    const response = await api.get('/api/schedule/years');
    return response.data;
};

export const previewAdminIplSchedule = async ({ jsonPayload, targetYear = null, seasonId = null }) => {
    const response = await api.post('/api/schedule/admin/preview', { jsonPayload, targetYear, seasonId });
    return response.data;
};

export const importAdminIplSchedule = async ({ jsonPayload, targetYear = null, seasonId = null }) => {
    const response = await api.post('/api/schedule/admin/import', { jsonPayload, targetYear, seasonId });
    return response.data;
};

export const getSeasonSchedule = async (seasonId) => {
    const response = await api.get(`/api/schedule/season/${seasonId}`);
    return response.data;
};

export const getSquads = async (seasonId = null) => {
    const url = seasonId ? `/api/schedule/season/${seasonId}/squads` : '/api/schedule/squads';
    const response = await api.get(url);
    return response.data;
};

// --- ADMIN WEEK MANAGEMENT ---
export const adminStartWeek = async (seasonId) => {
    if (!seasonId) throw new Error('seasonId is required to start a week.');
    const response = await api.post('/api/admin/start-week', { seasonId, tournamentId: seasonId });
    return response.data;
};

export const adminFinalizeWeek = async (seasonId, options = {}) => {
    if (!seasonId) throw new Error('seasonId is required to finalize a week.');
    const payload = { seasonId, tournamentId: seasonId };
    if (options.skipAudit === true) payload.skipAudit = true;
    if (options.reason) payload.reason = options.reason;
    const response = await api.post('/api/admin/finalize-week', payload);
    return response.data;
};

export const getSeasonPointsTable = async (seasonId) => {
    if (!seasonId) throw new Error('seasonId is required to load the points table.');
    const response = await api.get(`/api/v2/auth/seasons/${seasonId}/points-table`);
    return response.data;
};

// --- SEASON 2+ RETENTION & RTM API ---
export const getRetentionConfig = async (seasonId) => {
    const response = await api.get(`/api/v2/auth/seasons/${seasonId}/retention/config`);
    return response.data;
};

export const updateRetentionConfig = async (seasonId, payload) => {
    const response = await api.put(`/api/v2/auth/seasons/${seasonId}/retention/config`, payload);
    return response.data;
};

export const lockRetention = async (seasonId) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/retention/lock`);
    return response.data;
};

export const awardBonusRtm = async (seasonId, payload) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/rtm/bonus`, payload);
    return response.data;
};

export const getRetentionSummary = async (seasonId) => {
    const response = await api.get(`/api/v2/auth/seasons/${seasonId}/retention/summary`);
    return response.data;
};

export const getMyTeamRetention = async (seasonId) => {
    const response = await api.get(`/api/v2/auth/seasons/${seasonId}/retention/my-team`);
    return response.data;
};

export const submitFinalRetention = async (seasonId, payload) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/retention/submit`, payload);
    return response.data;
};

export const selectRetentionPlayer = async (seasonId, seasonPlayerId) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/retention/select`, { seasonPlayerId });
    return response.data;
};

export const removeRetentionPlayer = async (seasonId, seasonPlayerId) => {
    const response = await api.delete(`/api/v2/auth/seasons/${seasonId}/retention/select/${seasonPlayerId}`);
    return response.data;
};

export const getRtmState = async (seasonId) => {
    const response = await api.get(`/api/v2/auth/seasons/${seasonId}/rtm/state`);
    return response.data;
};

export const submitRtmFormerDecision1 = async (seasonId, decision) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/rtm/former-decision-1`, { decision });
    return response.data;
};

export const submitRtmCounter = async (seasonId, action, counterBidAmount = null) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/rtm/counter`, { action, counterBidAmount });
    return response.data;
};

export const submitRtmFormerFinalDecision = async (seasonId, decision) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/rtm/former-final-decision`, { decision });
    return response.data;
};

// --- ADMIN PARENT TOURNAMENT & CHILD SEASON MANAGEMENT API ---
export const getAdminParentTournamentsOverview = async (includeMatchStatus = true) => {
    const token = typeof window !== 'undefined' ? window.localStorage?.getItem('token') : '';
    const url = `/api/v2/auth/admin/parent-tournaments?includeMatchStatus=${includeMatchStatus}`;
    return coalesceInFlightRequest(buildScopedRequestKey(url, 'admin', token), async () => {
        const response = await api.get(url);
        return response.data;
    });
};

export const getAdminTournamentsOverview = getAdminParentTournamentsOverview;

export const createAdminParentTournament = async (payload) => {
    const response = await api.post('/api/v2/auth/admin/parent-tournaments', payload);
    return response.data;
};

export const getAdminParentTournamentDetail = async (parentTournamentId, includeMatchStatus = true) => {
    const response = await api.get(`/api/v2/auth/admin/parent-tournaments/${parentTournamentId}?includeMatchStatus=${includeMatchStatus}`);
    return response.data;
};

export const updateAdminParentTournament = async (parentTournamentId, payload) => {
    const response = await api.put(`/api/v2/auth/admin/parent-tournaments/${parentTournamentId}`, payload);
    return response.data;
};

export const createAdminChildSeason = async (parentTournamentId, payload) => {
    const response = await api.post(`/api/v2/auth/admin/parent-tournaments/${parentTournamentId}/seasons`, payload);
    return response.data;
};

export const getAdminSeasonDetail = async (seasonId, includeMatchStatus = true) => {
    const response = await api.get(`/api/v2/auth/admin/seasons/${seasonId}?includeMatchStatus=${includeMatchStatus}`);
    return response.data;
};

export const getAdminTournamentDetail = getAdminSeasonDetail;

export const updateAdminSeasonMetadata = async (seasonId, payload) => {
    const response = await api.put(`/api/v2/auth/admin/seasons/${seasonId}`, payload);
    return response.data;
};

export const updateAdminTournamentMetadata = updateAdminSeasonMetadata;

export const updateAdminSeasonPhase = async (seasonId, seasonPhase, reason = '') => {
    const response = await api.put(`/api/v2/auth/admin/seasons/${seasonId}/phase`, { seasonPhase, reason });
    return response.data;
};

export const postAdminSeasonAnnouncement = async (seasonId, message) => {
    const response = await api.post(`/api/v2/auth/admin/seasons/${seasonId}/announcements`, { message });
    return response.data;
};

export const getAdminClosureReadiness = async (seasonId) => {
    const response = await api.get(`/api/v2/auth/admin/seasons/${seasonId}/closure-readiness`);
    return response.data;
};

export const endAdminSeason = async (seasonId, reason = '') => {
    const response = await api.post(`/api/v2/auth/admin/seasons/${seasonId}/end-season`, { reason });
    return response.data;
};

export const getAdminMatchStatus = async (seasonId) => {
    const response = await api.get(`/api/v2/auth/admin/seasons/${seasonId}/match-status`);
    return response.data;
};

export const deleteAdminSeason = async (seasonId) => {
    const response = await api.delete(`/api/v2/auth/seasons/${seasonId}`);
    return response.data;
};

export const getAdminActivityLogs = async (filters = {}) => {
    const cleanParams = Object.fromEntries(
        Object.entries(filters).filter(([, v]) => v !== undefined && v !== null && v !== '')
    );
    const response = await api.get('/api/v2/auth/admin/activity-logs', { params: cleanParams });
    return response.data;
};

export const getAdminSystemSettings = async () => {
    const response = await api.get('/api/v2/auth/admin/system-settings');
    return response.data;
};

// --- FANTASY & LIVE MATCH SYNC ADMIN TOOLS ---
export const getFantasyMatches = async () => {
    const response = await api.get('/api/fantasy/matches');
    return response.data;
};

export const getFantasyLiveStatus = async () => {
    const response = await api.get('/api/fantasy/live-status');
    return response.data;
};

export const triggerFantasyManualSync = async () => {
    const response = await api.post('/api/fantasy/admin/sync/manual');
    return response.data;
};

export const triggerFantasyMatchSync = async (matchId, seasonId = null) => {
    const response = await api.post(`/api/fantasy/admin/sync-manual-match/${matchId}`, seasonId ? { seasonId } : {});
    return response.data;
};

export const triggerFantasySumPoints = async (seasonId = null) => {
    const response = await api.post('/api/fantasy/admin/sum-per-match-points', seasonId ? { seasonId } : {});
    return response.data;
};

// --- GLOBAL PLAYER MASTER & SEASON PLAYER POOL API ---
export const getGlobalPlayers = async (filters = {}) => {
    const cleanParams = Object.fromEntries(
        Object.entries(filters).filter(([, v]) => v !== undefined && v !== null && v !== '')
    );
    const response = await api.get('/api/v2/auth/admin/global-players', { params: cleanParams });
    return response.data;
};

export const getGlobalPlayerDetail = async (id) => {
    const response = await api.get(`/api/v2/auth/admin/global-players/${id}`);
    return response.data;
};

export const createGlobalPlayer = async (payload) => {
    const response = await api.post('/api/v2/auth/admin/global-players', payload);
    return response.data;
};

export const updateGlobalPlayer = async (id, payload) => {
    const response = await api.put(`/api/v2/auth/admin/global-players/${id}`, payload);
    return response.data;
};

export const updateGlobalPlayerStatus = async (id, status, reason = '') => {
    const response = await api.patch(`/api/v2/auth/admin/global-players/${id}/status`, { status, reason });
    return response.data;
};

export const getSeasonPlayerPool = async (seasonId, filters = {}) => {
    const cleanParams = Object.fromEntries(
        Object.entries(filters).filter(([, v]) => v !== undefined && v !== null && v !== '')
    );
    const response = await api.get(`/api/v2/auth/admin/seasons/${seasonId}/players`, { params: cleanParams });
    return response.data;
};

export const addGlobalPlayersToSeasonPool = async (seasonId, globalPlayerIds, options = {}) => {
    const response = await api.post(`/api/v2/auth/admin/seasons/${seasonId}/players`, {
        globalPlayerIds,
        allowInactive: Boolean(options.allowInactive)
    });
    return response.data;
};

export const updateSeasonPlayerSettings = async (seasonId, seasonPlayerId, payload) => {
    const response = await api.patch(`/api/v2/auth/admin/seasons/${seasonId}/players/${seasonPlayerId}`, payload);
    return response.data;
};

export const removeSeasonPlayerFromPool = async (seasonId, seasonPlayerId) => {
    const response = await api.delete(`/api/v2/auth/admin/seasons/${seasonId}/players/${seasonPlayerId}`);
    return response.data;
};

// --- USER HIERARCHICAL TOURNAMENT -> SEASON DISCOVERY & ENDED POPUP API ---
export const getUserParentTournaments = async (skipMatchApi = false) => {
    const response = await api.get(`/api/v2/auth/user/tournaments?skipMatchApi=${skipMatchApi}`);
    return response.data;
};

export const getUserTournamentSeasons = async (parentTournamentId, skipMatchApi = false) => {
    const response = await api.get(`/api/v2/auth/user/tournaments/${parentTournamentId}/seasons?skipMatchApi=${skipMatchApi}`);
    return response.data;
};

export const getUserSeasons = async (skipMatchApi = false) => {
    const response = await api.get(`/api/v2/auth/seasons?skipMatchApi=${skipMatchApi}`);
    return response.data;
};

export const getSeasonEntryStatus = async (seasonId, skipMatchApi = false) => {
    const token = typeof window !== 'undefined' ? window.localStorage?.getItem('token') : '';
    const url = `/api/v2/auth/seasons/${seasonId}/entry-status?skipMatchApi=${skipMatchApi}`;
    return coalesceInFlightRequest(buildScopedRequestKey(url, seasonId, token), async () => {
        const response = await api.get(url);
        return response.data;
    });
};

export const submitSeasonEndedAction = async (seasonId, action) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/ended-prompt`, { action });
    return response.data;
};

export const enterHistoricalSeason = async (seasonId) => {
    const response = await api.post(`/api/v2/auth/seasons/${seasonId}/enter-historical`);
    return response.data;
};

export const restoreSeasonSessionApi = async (seasonId = null) => {
    const token = typeof window !== 'undefined' ? window.localStorage?.getItem('token') : '';
    const key = buildScopedRequestKey('/api/v2/auth/seasons/restore-session', seasonId || 'auto', token);
    return coalesceInFlightRequest(key, async () => {
        const response = await api.post('/api/v2/auth/seasons/restore-session', seasonId ? { seasonId } : {});
        return response.data;
    });
};

// --- ADMIN TEST-SEASON DESIGNATION & SAFE RESET API ---
export const setAdminSeasonTestMode = async (seasonId, { enabled, confirmSeasonName = '', reason = '' }) => {
    const response = await api.put(`/api/v2/auth/admin/seasons/${seasonId}/test-mode`, {
        enabled: Boolean(enabled),
        confirmSeasonName,
        reason
    });
    return response.data;
};

export const getAdminSeasonResetPreview = async (seasonId) => {
    const response = await api.get(`/api/v2/auth/admin/seasons/${seasonId}/reset-preview`);
    return response.data;
};

export const resetAdminSeason = async (seasonId, { confirmSeasonName, explicitConfirm, reason = '' }) => {
    const response = await api.post(`/api/v2/auth/admin/seasons/${seasonId}/reset`, {
        confirmSeasonName,
        explicitConfirm: Boolean(explicitConfirm),
        reason
    });
    return response.data;
};

// Player Replacement APIs (Phase 14.7)
export const getReplacementCandidates = async (seasonId, teamCode, filters = {}) => {
    const params = {};
    if (filters.search) params.search = filters.search;
    if (filters.role && filters.role !== 'ALL') params.role = filters.role;
    if (filters.origin && filters.origin !== 'ALL') params.origin = filters.origin;
    const response = await api.get(
        `/api/v2/auth/admin/seasons/${seasonId}/teams/${teamCode}/replacement-candidates`,
        { params }
    );
    return response.data;
};

export const previewPlayerReplacement = async (seasonId, teamCode, payload) => {
    const response = await api.post(
        `/api/v2/auth/admin/seasons/${seasonId}/teams/${teamCode}/replacements/preview`,
        payload
    );
    return response.data;
};

export const executePlayerReplacement = async (seasonId, teamCode, payload) => {
    const response = await api.post(
        `/api/v2/auth/admin/seasons/${seasonId}/teams/${teamCode}/replacements`,
        payload
    );
    return response.data;
};

export const getSeasonReplacements = async (seasonId, filters = {}) => {
    const params = {};
    if (filters.teamCode) params.teamCode = filters.teamCode;
    if (filters.status) params.status = filters.status;
    const response = await api.get(
        `/api/v2/auth/admin/seasons/${seasonId}/replacements`,
        { params }
    );
    return response.data;
};

export const getTeamReplacements = async (seasonId, teamCode) => {
    const response = await api.get(
        `/api/v2/auth/seasons/${seasonId}/teams/${teamCode}/replacements`
    );
    return response.data;
};

export const activatePendingReplacements = async (seasonId, targetWeek = null) => {
    const response = await api.post(
        `/api/v2/auth/admin/seasons/${seasonId}/replacements/activate-pending`,
        targetWeek != null ? { targetWeek } : {}
    );
    return response.data;
};

export const cancelPendingReplacement = async (seasonId, replacementId, reason = '') => {
    const response = await api.post(
        `/api/v2/auth/admin/seasons/${seasonId}/replacements/${replacementId}/cancel`,
        { reason }
    );
    return response.data;
};

export default api;
