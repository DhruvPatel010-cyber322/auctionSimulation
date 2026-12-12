/**
 * livePointsSync.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Background service that polls the external fantasy points API and updates
 * the Player collection (auction_v2 DB) every 5 minutes during a live match.
 *
 * FLOW:
 *   1. On startup → GET /match from external API
 *   2. Check if today (IST) matches the match's start_time date
 *   3. Schedule a setTimeout to fire AT start_time
 *   4. Every 5 minutes: GET /points?match_id=X
 *   5. Normalize player names → match against Player collection
 *   6. Respect isInPlaying11, isCaptain, isViceCaptain flags
 *   7. $set Player.points (override, not accumulate)
 *   8. Auto-stop 4h 30min after start_time
 */

import Player from '../models/Player.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import Season from '../models/Season.js';
import Tournament from '../models/Tournament.js';
import IplSchedule from '../models/IplSchedule.js';
import getFantasyPlayerModel from '../models/FantasyPlayer.js';
import getFantasyMatchModel from '../models/FantasyMatch.js';
import { getLivePointsApiUrl, fetchLivePointsApi, computeSeasonRawPoints } from '../config/livePointsApi.js';
import { findUniqueDbPlayer, normalizeApiName } from '../utils/playerMatcher.js';
import { hydrateSeasonPlayer, SEASON_PLAYER_POPULATE } from '../utils/seasonContext.js';
import {
    parseFlexibleScheduleTimestamp,
    formatDateISTDisplay
} from './scheduleImportHelper.js';
import { resolveSeasonScheduleYear, getFixturesForIplYear } from './scheduleService.js';

const POLL_INTERVAL_MS  = 2 * 60 * 1000; // 2 minutes
const MATCH_DURATION_MS = (5 * 60) * 60 * 1000; // 5h (as requested)

// ── Per-match in-memory job registry (supports double-headers) ───────────────
// Map<string, { matchId, matchName, startTime, isLive, isPollInFlight, lastUpdatedAt, pollTimer, stopTimer, startTimer }>
const matchJobs = new Map();
let isShuttingDown = false;

export const isSyncShuttingDown = () => isShuttingDown;
export const resetSyncShutdownState = () => { isShuttingDown = false; };

export const getSyncState = () => {
    const jobs = Array.from(matchJobs.values());
    const liveJobs = jobs.filter(j => j.isLive);
    const primary = liveJobs[liveJobs.length - 1] || jobs[0] || null;

    return {
        isLive: liveJobs.length > 0,
        matchId: primary ? primary.matchId : null,
        matchName: primary ? primary.matchName : null,
        startTime: primary ? primary.startTime : null,
        lastUpdatedAt: primary ? primary.lastUpdatedAt : null,
        activeMatches: jobs.map(j => ({
            matchId: j.matchId,
            matchName: j.matchName,
            startTime: j.startTime,
            isLive: j.isLive,
            lastUpdatedAt: j.lastUpdatedAt
        }))
    };
};


// ── Core poll tick ────────────────────────────────────────────────────────────

function buildMatchPointsEntry(matchIdNum, apiPlayer) {
    const basePoints = Number(apiPlayer.total) || 0;
    return {
        matchId: matchIdNum,
        total: Number(basePoints.toFixed(2)),
        batting: Number((Number(apiPlayer.bat) || 0).toFixed(2)),
        bowling: Number((Number(apiPlayer.bowl) || 0).toFixed(2)),
        fielding: Number((Number(apiPlayer.field) || 0).toFixed(2)),
        announcement: 0
    };
}

export async function syncApiPlayersForSeason(apiPlayers, matchId, deps = {}) {
    const SeasonModel = deps.Season || Season;
    const MasterPlayerModel = deps.Player || Player;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const matchIdNum = Number(matchId);
    const tag = `[LiveSync:${matchId}]`;

    let updated = 0;
    let ambiguous = 0;
    let notFound = 0;
    const ambiguousPlayers = [];
    const unmatchedPlayers = [];

    // A. Legacy Season 1 (only if active/running, or legacy DB with no default Season 1 doc)
    const s1Season = await SeasonModel.findOne({ isDefaultLegacy: true }).lean();
    const s1Writable = !s1Season || s1Season.status === 'ACTIVE' || s1Season.status === 'RUNNING';

    if (s1Writable) {
        const dbPlayers = await MasterPlayerModel.find({}).lean();
        const s1BulkOps = [];
        const s1FallbackUpdates = [];

        for (const apiPlayer of apiPlayers) {
            const normalizedName = normalizeApiName(apiPlayer.player);
            const auctionMatch = findUniqueDbPlayer(dbPlayers, apiPlayer);

            if (auctionMatch.ambiguous) {
                console.warn(`${tag} [S1] Ambiguous match for "${normalizedName}" — candidates: [${auctionMatch.candidates.join(', ')}] — skipping`);
                ambiguous++;
                ambiguousPlayers.push({ scope: 'S1', name: normalizedName, candidates: auctionMatch.candidates });
                continue;
            }
            const dbPlayer = auctionMatch.player;
            if (!dbPlayer) {
                notFound++;
                unmatchedPlayers.push({ scope: 'S1', name: normalizedName, externalPlayerId: apiPlayer.player_id ?? null });
                continue;
            }

            const updateData = {};
            if (!dbPlayer.playerId && apiPlayer.player_id) {
                updateData.playerId = String(apiPlayer.player_id);
            }

            const updatedPerMatchPoints = [...(dbPlayer.perMatchPoints || [])];
            const matchIdx = updatedPerMatchPoints.findIndex(m => Number(m.matchId) === matchIdNum);
            const entry = buildMatchPointsEntry(matchIdNum, apiPlayer);
            if (matchIdx !== -1) updatedPerMatchPoints[matchIdx] = entry;
            else updatedPerMatchPoints.push(entry);

            updateData.perMatchPoints = updatedPerMatchPoints;
            updateData.points = computeSeasonRawPoints(updatedPerMatchPoints);

            s1BulkOps.push({
                updateOne: {
                    filter: { _id: dbPlayer._id },
                    update: { $set: updateData }
                }
            });
            s1FallbackUpdates.push({ id: dbPlayer._id, updateData });
            updated++;
        }

        if (s1BulkOps.length > 0) {
            if (typeof MasterPlayerModel.bulkWrite === 'function') {
                await MasterPlayerModel.bulkWrite(s1BulkOps, { ordered: false });
            } else {
                for (const op of s1FallbackUpdates) {
                    await MasterPlayerModel.findByIdAndUpdate(op.id, { $set: op.updateData });
                }
            }
        }
    } else {
        console.log(`${tag} [S1] Skipped Season 1 update (status=${s1Season.status})`);
    }

    // B. Isolated Seasons across all parent tournaments (strictly ACTIVE / RUNNING, updating SeasonPlayer only by seasonId)
    const activeIsolatedSeasons = await SeasonModel.find({
        usesLegacyCollections: { $ne: true },
        isDefaultLegacy: { $ne: true },
        status: { $in: ['ACTIVE', 'RUNNING'] }
    }).select('_id seasonNumber status').lean();

    for (const seasonDoc of activeIsolatedSeasons) {
        const rawSeasonPlayers = await SeasonPlayerModel.find({ seasonId: seasonDoc._id })
            .populate(SEASON_PLAYER_POPULATE)
            .lean();
        const matchableSeasonPlayers = rawSeasonPlayers.map(sp => hydrateSeasonPlayer(sp));
        const spBulkOps = [];
        const spFallbackUpdates = [];

        for (const apiPlayer of apiPlayers) {
            const normalizedName = normalizeApiName(apiPlayer.player);
            const matchResult = findUniqueDbPlayer(matchableSeasonPlayers, apiPlayer);

            if (matchResult.ambiguous) {
                console.warn(`${tag} [S${seasonDoc.seasonNumber}:${seasonDoc._id}] Ambiguous match for "${normalizedName}" — skipping`);
                ambiguous++;
                ambiguousPlayers.push({ scope: `S${seasonDoc.seasonNumber}:${seasonDoc._id}`, name: normalizedName, candidates: matchResult.candidates });
                continue;
            }
            const sp = matchResult.player;
            if (!sp) {
                notFound++;
                unmatchedPlayers.push({ scope: `S${seasonDoc.seasonNumber}:${seasonDoc._id}`, name: normalizedName, externalPlayerId: apiPlayer.player_id ?? null });
                continue;
            }

            const updatedPerMatchPoints = [...(sp.perMatchPoints || [])];
            const matchIdx = updatedPerMatchPoints.findIndex(m => Number(m.matchId) === matchIdNum);
            const entry = buildMatchPointsEntry(matchIdNum, apiPlayer);
            if (matchIdx !== -1) updatedPerMatchPoints[matchIdx] = entry;
            else updatedPerMatchPoints.push(entry);

            const spUpdate = {
                perMatchPoints: updatedPerMatchPoints,
                points: computeSeasonRawPoints(updatedPerMatchPoints)
            };
            spBulkOps.push({
                updateOne: {
                    filter: { _id: sp._id },
                    update: { $set: spUpdate }
                }
            });
            spFallbackUpdates.push({ id: sp._id, spUpdate });
            updated++;
        }

        if (spBulkOps.length > 0) {
            if (typeof SeasonPlayerModel.bulkWrite === 'function') {
                await SeasonPlayerModel.bulkWrite(spBulkOps, { ordered: false });
            } else {
                for (const op of spFallbackUpdates) {
                    await SeasonPlayerModel.findByIdAndUpdate(op.id, { $set: op.spUpdate });
                }
            }
        }
    }

    return { updated, ambiguous, notFound, ambiguousPlayers, unmatchedPlayers };
}

async function pollAndUpdate(job) {
    if (isShuttingDown || job.isPollInFlight) return;
    job.isPollInFlight = true;
    const tag = `[LiveSync:${job.matchId}]`;
    try {
        // 1. Fetch points from external API (15s timeout)
        const res = await fetchLivePointsApi(`/points?match_id=${job.matchId}`);
        if (isShuttingDown) return;
        if (!res.ok) {
            console.warn(`${tag} /points responded ${res.status} — skipping tick`);
            return;
        }
        const json = await res.json();
        const apiPlayers = json?.data;
        if (!Array.isArray(apiPlayers) || apiPlayers.length === 0) {
            console.warn(`${tag} No player data returned for match ${job.matchId}`);
            return;
        }

        // 2. Update FANTASY module (dream11 DB — kept independent)
        const FantasyPlayer = await getFantasyPlayerModel();
        const fantasyPlayers = await FantasyPlayer.find({}).lean();
        const fantasyOps = [];
        for (const apiPlayer of apiPlayers) {
            const basePoints = Number(apiPlayer.total) || 0;
            const fantasyMatch = findUniqueDbPlayer(fantasyPlayers, apiPlayer);
            if (fantasyMatch.player) {
                fantasyOps.push({
                    updateOne: {
                        filter: { _id: fantasyMatch.player._id },
                        update: { $set: { points: basePoints } }
                    }
                });
            }
        }
        if (fantasyOps.length > 0) {
            if (typeof FantasyPlayer.bulkWrite === 'function') {
                await FantasyPlayer.bulkWrite(fantasyOps, { ordered: false });
            } else {
                for (const op of fantasyOps) {
                    await FantasyPlayer.findByIdAndUpdate(op.updateOne.filter._id, op.updateOne.update);
                }
            }
        }

        // 3. Update Auction module (Season 1 + active Season 2+ tournaments)
        const { updated, ambiguous, notFound } = await syncApiPlayersForSeason(apiPlayers, job.matchId);

        job.lastUpdatedAt = new Date().toISOString();
        console.log(
            `${tag} Tick | Updated: ${updated} | Ambiguous: ${ambiguous} | Not found: ${notFound} | ${job.lastUpdatedAt}`
        );

    } catch (err) {
        console.error(`${tag} Poll error:`, err.message);
    } finally {
        job.isPollInFlight = false;
    }
}


// ── Scheduler ─────────────────────────────────────────────────────────────────

async function startPolling(job, options = {}) {
    const pollFn = options.pollFn || pollAndUpdate;
    const pollIntervalMs = options.pollIntervalMs || POLL_INTERVAL_MS;
    const matchDurationMs = options.matchDurationMs || MATCH_DURATION_MS;
    const skipDbStatus = Boolean(options.skipDbStatus);

    if (job.pollTimer) {
        console.log(`[LiveSync:${job.matchId}] Polling already active — skipping duplicate start`);
        return;
    }

    console.log(`[LiveSync:${job.matchId}] ▶ Polling started for ${job.matchName} every ${pollIntervalMs / 60000} min`);
    job.isLive = true;
    job.startTimer = null;

    if (!skipDbStatus) {
        try {
            const FantasyMatch = await getFantasyMatchModel();
            await FantasyMatch.findOneAndUpdate(
                { legacyMatchId: String(job.matchId) },
                { $set: { status: 'Live' } }
            );
        } catch (e) {
            console.warn(`[LiveSync:${job.matchId}] Failed to mark match as Live in DB`, e.message);
        }
    }

    // Immediate first fetch
    pollFn(job);

    // Recurring interval scoped to this match job
    job.pollTimer = setInterval(() => pollFn(job), pollIntervalMs);

    // Auto-stop after match window
    const remainingMs = Math.max(
        1000,
        new Date(job.startTime).getTime() + matchDurationMs - Date.now()
    );
    job.stopTimer = setTimeout(() => {
        console.log(`[LiveSync:${job.matchId}] ■ Match window ended — stopping sync`);
        stopPolling(job.matchId, { skipDbStatus });
    }, options.matchDurationMs ? matchDurationMs : remainingMs);
}

async function stopPolling(matchId, options = {}) {
    const job = matchJobs.get(String(matchId));
    if (!job) return;

    job.isLive = false;
    if (job.startTimer) { clearTimeout(job.startTimer);  job.startTimer = null; }
    if (job.pollTimer)  { clearInterval(job.pollTimer);  job.pollTimer  = null; }
    if (job.stopTimer)  { clearTimeout(job.stopTimer);   job.stopTimer  = null; }

    matchJobs.delete(String(matchId));

    if (!options.skipDbStatus) {
        try {
            const FantasyMatch = await getFantasyMatchModel();
            await FantasyMatch.findOneAndUpdate(
                { legacyMatchId: String(matchId) },
                { $set: { status: 'Completed' } }
            );
        } catch (e) {
            console.warn(`[LiveSync:${matchId}] Failed to mark match as Completed in DB`, e.message);
        }
    }
}

export async function stopAllPolling(options = {}) {
    if (options.shuttingDown) {
        isShuttingDown = true;
    }
    const ids = Array.from(matchJobs.keys());
    for (const id of ids) {
        await stopPolling(id, options);
    }
}


// ── Entry point ───────────────────────────────────────────────────────────────

function getTodayISTDateString(now = new Date()) {
    return formatDateISTDisplay(now);
}

export async function scheduleMatchesForDate(schedule, options = {}) {
    if (isShuttingDown) return [];
    const now = options.now || new Date();
    const todayIST = options.todayIST || getTodayISTDateString(now);
    const matchDurationMs = options.matchDurationMs || MATCH_DURATION_MS;

    const todaysMatches = (Array.isArray(schedule) ? schedule : []).filter((m) => {
        const ts = parseFlexibleScheduleTimestamp(m);
        if (ts) {
            return formatDateISTDisplay(ts) === todayIST;
        }
        return m.MatchDate === todayIST;
    });
    if (todaysMatches.length === 0) {
        console.log(`[LiveSync] No matches scheduled for today (${todayIST})`);
        return [];
    }

    console.log(`[LiveSync] Found ${todaysMatches.length} match(es) for today (${todayIST})`);
    const scheduled = [];

    for (const match of todaysMatches) {
        const matchId = String(match.MatchID);
        if (matchJobs.has(matchId)) {
            console.log(`[LiveSync:${matchId}] Match ${match.MatchName} is already tracked — skipping duplicate`);
            continue;
        }

        const matchStart = parseFlexibleScheduleTimestamp(match);
        if (!matchStart) continue;
        const matchEnd   = new Date(matchStart.getTime() + matchDurationMs);

        if (now >= matchStart && now < matchEnd) {
            console.log(`[LiveSync:${matchId}] Match ${match.MatchName} is LIVE — starting independent sync`);
            const job = {
                matchId,
                matchName: match.MatchName,
                startTime: matchStart.toISOString(),
                isLive: false,
                lastUpdatedAt: null,
                pollTimer: null,
                stopTimer: null,
                startTimer: null
            };
            matchJobs.set(matchId, job);
            startPolling(job, options);
            scheduled.push(job);
            continue;
        }

        if (now < matchStart) {
            const msUntilStart = matchStart.getTime() - now.getTime();
            console.log(`[LiveSync:${matchId}] Scheduled ${match.MatchName} to start in ${Math.round(msUntilStart / 60000)} minutes`);
            const job = {
                matchId,
                matchName: match.MatchName,
                startTime: matchStart.toISOString(),
                isLive: false,
                lastUpdatedAt: null,
                pollTimer: null,
                stopTimer: null,
                startTimer: null
            };
            job.startTimer = setTimeout(() => {
                console.log(`[LiveSync:${matchId}] ⏰ Match start time reached for ${match.MatchName} — beginning sync`);
                startPolling(job, options);
            }, msUntilStart);
            matchJobs.set(matchId, job);
            scheduled.push(job);
            continue;
        }

        console.log(`[LiveSync:${matchId}] Match ${match.MatchName} already concluded today`);
    }

    return scheduled;
}

export async function startLivePointsSync(options = {}) {
    if (isShuttingDown) return;
    try {
        if (!options.skipEnvCheck) {
            getLivePointsApiUrl();
        }

        let schedule = Array.isArray(options.schedule) ? options.schedule : null;
        if (!schedule) {
            const SeasonModel = options.Season || Season;
            const IplScheduleModel = options.IplSchedule || IplSchedule;
            const activeSeasons = await SeasonModel.find({
                status: { $in: ['ACTIVE', 'RUNNING'] }
            })
                .select('seasonYear schedules isDefaultLegacy createdAt')
                .lean();

            const targetYears = new Set();
            for (const s of activeSeasons || []) {
                const yr = resolveSeasonScheduleYear(s);
                if (yr !== null) targetYears.add(yr);
            }
            if (targetYears.size === 0) {
                const nowYear = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(options.now || new Date()));
                targetYears.add(nowYear);
            }

            const combined = [];
            const seenKeys = new Set();
            for (const yr of targetYears) {
                const { rawFixtures } = await getFixturesForIplYear(yr, { IplSchedule: IplScheduleModel });
                for (const fx of rawFixtures || []) {
                    const key = `${yr}:${fx.MatchID}`;
                    if (!seenKeys.has(key)) {
                        seenKeys.add(key);
                        combined.push(fx);
                    }
                }
            }
            schedule = combined;
        }

        if (!schedule || schedule.length === 0) {
            console.log('[LiveSync] No IPL schedule fixtures loaded for active season year(s).');
            return;
        }

        await scheduleMatchesForDate(schedule, options);

    } catch (err) {
        console.error('[LiveSync] Init failed:', err.message);
    }
}

/**
 * Manual override triggered by Admin
 */
export async function manualTriggerSync() {
    console.log('[LiveSync] Manual trigger received. Stopping all active/scheduled jobs and re-scanning schedule...');
    await stopAllPolling();
    await startLivePointsSync();
    const state = getSyncState();
    return { success: true, isLive: state.isLive, matchName: state.matchName, activeMatches: state.activeMatches };
}
