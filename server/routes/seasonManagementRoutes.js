import express from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import TournamentUser from '../models/TournamentUser.js';
import User from '../models/User.js';
import { TEAMS } from '../data/teams.js';
import { protect } from '../middleware/auth.js';
import { SeasonContextError } from '../utils/seasonContext.js';
import {
    TOURNAMENT_STATUSES,
    SEASON_PHASES,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';
import {
    createParentTournament,
    createSeasonUnderTournament,
    SeasonSeederError
} from '../services/seasonSeeder.js';
import {
    SeasonManagementError,
    isUserAuthorizedForSeason,
    getAdminParentTournamentsOverview,
    getAdminParentTournamentDetail,
    updateParentTournamentMetadata,
    getAdminSeasonDetail,
    updateSeasonMetadata,
    transitionSeasonPhase,
    addSeasonAnnouncement,
    validateClosureReadiness,
    endSeasonWorkflow,
    getAdminActivityLogs,
    getAdminSystemSettingsStatus,
    getAuthorizedParentTournamentsForUser,
    getAuthorizedSeasonsUnderTournamentForUser,
    getSeasonEntryStatusForUser,
    recordSeasonEndedPromptAction,
    restoreSeasonSessionForUser
} from '../services/seasonManagementService.js';
import {
    SeasonResetError,
    updateSeasonTestDesignation,
    getSeasonResetPreview,
    executeSeasonReset
} from '../services/seasonResetService.js';
import {
    PlayerReplacementError,
    listEligibleReplacementPlayers,
    previewPlayerReplacement,
    executePlayerReplacement,
    listTeamReplacements,
    listSeasonReplacements,
    activateDuePendingReplacements,
    cancelPendingReplacement
} from '../services/playerReplacementService.js';
import { buildAuctionPayload } from '../services/auctionSetService.js';
import SeasonTeam from '../models/SeasonTeam.js';
import { getSeasonContext } from '../utils/seasonContext.js';
import { detectAutomaticIplMatchStatus, resolveStoredSeasonPhase } from '../services/seasonMatchStatusService.js';
import { respondWithDomainError, sendErrorResponse } from '../utils/errorResponse.js';

const router = express.Router();

const requireAdmin = (req, res, next) => {
    if (req.user && req.user.role === 'admin') {
        return next();
    }
    return sendErrorResponse(res, {
        statusCode: 403,
        code: 'ADMIN_ACCESS_REQUIRED',
        message: 'Admin access required.'
    });
};

function handleSeasonError(res, err, fallbackMessage) {
    return respondWithDomainError(res, err, fallbackMessage, {
        logLabel: '[SeasonManagement Error]',
        domainErrorClasses: [
            SeasonManagementError,
            SeasonResetError,
            PlayerReplacementError,
            SeasonContextError,
            TournamentPolicyError,
            SeasonSeederError
        ]
    });
}

function emitSeasonScopedEvent(req, seasonId, eventName, payload) {
    if (!req.io || !seasonId) return;
    req.io.to(`season:${seasonId}`).emit(eventName, payload);
}

// ── Admin Parent Tournament Management Routes ─────────────────────────────────

router.get(['/admin/parent-tournaments', '/admin/tournaments'], protect, requireAdmin, async (req, res) => {
    try {
        const includeMatchStatus = req.query.includeMatchStatus !== 'false';
        const data = await getAdminParentTournamentsOverview({ includeMatchStatus });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch admin tournaments overview');
    }
});

router.post('/admin/parent-tournaments', protect, requireAdmin, async (req, res) => {
    try {
        const tournament = await createParentTournament(req.body, req.user.userId);
        res.status(201).json({
            success: true,
            message: `Tournament "${tournament.name}" created successfully.`,
            tournament
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to create parent tournament');
    }
});

router.get('/admin/parent-tournaments/:id', protect, requireAdmin, async (req, res) => {
    try {
        const includeMatchStatus = req.query.includeMatchStatus !== 'false';
        const data = await getAdminParentTournamentDetail(req.params.id, { includeMatchStatus });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch parent tournament details');
    }
});

router.put('/admin/parent-tournaments/:id', protect, requireAdmin, async (req, res) => {
    try {
        const tournament = await updateParentTournamentMetadata(req.params.id, req.body, req.user);
        res.json({ success: true, message: 'Parent tournament updated successfully.', tournament });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to update parent tournament');
    }
});

router.post('/admin/parent-tournaments/:id/seasons', protect, requireAdmin, async (req, res) => {
    try {
        const season = await createSeasonUnderTournament(req.params.id, req.body, req.user.userId);
        const parentTournament = await Tournament.findById(req.params.id).lean();
        res.status(201).json({
            success: true,
            message: `Season ${season.seasonNumber} (${season.seasonName || `Season ${season.seasonNumber}`}) created under "${parentTournament?.name || 'Tournament'}".`,
            season,
            tournament: season,
            parentTournament
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to create child season');
    }
});

// ── Admin Child Season Management Routes ──────────────────────────────────────

router.get('/admin/seasons/:id', protect, requireAdmin, async (req, res) => {
    try {
        const includeMatchStatus = req.query.includeMatchStatus !== 'false';
        const data = await getAdminSeasonDetail(req.params.id, { includeMatchStatus });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch season details');
    }
});

// Legacy smart route: resolves Child Season if id is a Season, otherwise falls back to Parent Tournament
router.get('/admin/tournaments/:id', protect, requireAdmin, async (req, res) => {
    try {
        const includeMatchStatus = req.query.includeMatchStatus !== 'false';
        const seasonDoc = await Season.findById(req.params.id).select('_id').lean();
        if (seasonDoc) {
            const data = await getAdminSeasonDetail(req.params.id, { includeMatchStatus });
            return res.json({ success: true, ...data });
        }
        const data = await getAdminParentTournamentDetail(req.params.id, { includeMatchStatus });
        return res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch details');
    }
});

router.put('/admin/seasons/:id', protect, requireAdmin, async (req, res) => {
    try {
        const seasonDoc = await updateSeasonMetadata(req.params.id, req.body, req.user);
        emitSeasonScopedEvent(req, seasonDoc._id, 'season:updated', {
            seasonId: String(seasonDoc._id),
            tournamentId: String(seasonDoc.tournamentId),
            seasonNumber: seasonDoc.seasonNumber,
            seasonName: seasonDoc.seasonName,
            seasonYear: seasonDoc.seasonYear,
            schedules: seasonDoc.schedules
        });
        res.json({
            success: true,
            message: 'Season updated successfully.',
            season: seasonDoc,
            tournament: seasonDoc
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to update season metadata');
    }
});

router.put('/admin/tournaments/:id', protect, requireAdmin, async (req, res) => {
    try {
        const isSeason = await Season.findById(req.params.id).select('_id').lean();
        if (isSeason) {
            const seasonDoc = await updateSeasonMetadata(req.params.id, req.body, req.user);
            emitSeasonScopedEvent(req, seasonDoc._id, 'season:updated', {
                seasonId: String(seasonDoc._id),
                tournamentId: String(seasonDoc.tournamentId),
                seasonNumber: seasonDoc.seasonNumber,
                seasonName: seasonDoc.seasonName,
                seasonYear: seasonDoc.seasonYear,
                schedules: seasonDoc.schedules
            });
            return res.json({ success: true, message: 'Season updated successfully.', season: seasonDoc, tournament: seasonDoc });
        }
        const tournament = await updateParentTournamentMetadata(req.params.id, req.body, req.user);
        return res.json({ success: true, message: 'Tournament updated successfully.', tournament });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to update metadata');
    }
});

router.put(['/admin/seasons/:id/phase', '/admin/tournaments/:id/phase'], protect, requireAdmin, async (req, res) => {
    try {
        const { seasonPhase, reason } = req.body || {};
        if (!seasonPhase) {
            return res.status(400).json({ message: 'seasonPhase is required.' });
        }

        const result = await transitionSeasonPhase(req.params.id, seasonPhase, req.user, { reason });
        const s = result.season;

        if (!result.unchanged) {
            emitSeasonScopedEvent(req, s._id, 'season:phase_changed', {
                seasonId: String(s._id),
                tournamentId: s.tournamentId ? String(s.tournamentId) : null,
                seasonNumber: Number(s.seasonNumber || 1),
                season: Number(s.seasonNumber || 1),
                seasonName: s.seasonName || null,
                fromPhase: result.fromPhase,
                toPhase: result.toPhase,
                fromStatus: result.fromStatus,
                toStatus: result.toStatus,
                updatedAt: s.phaseUpdatedAt
            });

            if (result.toPhase === SEASON_PHASES.SEASON_ENDED) {
                emitSeasonScopedEvent(req, s._id, 'season:ended', {
                    seasonId: String(s._id),
                    tournamentId: s.tournamentId ? String(s.tournamentId) : null,
                    seasonName: s.seasonName || null,
                    seasonNumber: Number(s.seasonNumber || 1),
                    season: Number(s.seasonNumber || 1),
                    endedAt: s.endedAt
                });
            }
        }

        res.json({
            success: true,
            message: `Season phase updated to ${result.toPhase} (${result.toStatus}).`,
            season: s,
            tournament: s,
            fromPhase: result.fromPhase,
            toPhase: result.toPhase,
            fromStatus: result.fromStatus,
            toStatus: result.toStatus
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to change season phase');
    }
});

router.post(['/admin/seasons/:id/announcements', '/admin/tournaments/:id/announcements'], protect, requireAdmin, async (req, res) => {
    try {
        const { message } = req.body || {};
        const result = await addSeasonAnnouncement(req.params.id, message, req.user);
        emitSeasonScopedEvent(req, result.season._id, 'season:announcement', {
            seasonId: String(result.season._id),
            tournamentId: result.season.tournamentId ? String(result.season.tournamentId) : null,
            announcement: result.announcement
        });
        res.status(201).json({ success: true, ...result });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to post announcement');
    }
});

router.get(['/admin/seasons/:id/closure-readiness', '/admin/tournaments/:id/closure-readiness'], protect, requireAdmin, async (req, res) => {
    try {
        const seasonDoc = await Season.findById(req.params.id).lean();
        if (!seasonDoc) {
            return res.status(404).json({ message: 'Season not found.' });
        }
        const readiness = await validateClosureReadiness(seasonDoc);
        res.json({ success: true, ...readiness });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to check closure readiness');
    }
});

router.post(['/admin/seasons/:id/end-season', '/admin/tournaments/:id/end-season'], protect, requireAdmin, async (req, res) => {
    try {
        const { reason } = req.body || {};
        const result = await endSeasonWorkflow(req.params.id, req.user, { reason });
        const s = result.season;

        emitSeasonScopedEvent(req, s._id, 'season:phase_changed', {
            seasonId: String(s._id),
            tournamentId: s.tournamentId ? String(s.tournamentId) : null,
            seasonNumber: Number(s.seasonNumber || 1),
            season: Number(s.seasonNumber || 1),
            seasonName: s.seasonName || null,
            fromPhase: result.fromPhase,
            toPhase: result.toPhase,
            fromStatus: result.fromStatus,
            toStatus: result.toStatus,
            updatedAt: s.phaseUpdatedAt
        });

        emitSeasonScopedEvent(req, s._id, 'season:ended', {
            seasonId: String(s._id),
            tournamentId: s.tournamentId ? String(s.tournamentId) : null,
            seasonName: s.seasonName || null,
            seasonNumber: Number(s.seasonNumber || 1),
            season: Number(s.seasonNumber || 1),
            endedAt: s.endedAt
        });

        res.json({
            success: true,
            message: `${s.seasonName || `Season ${s.seasonNumber || 1}`} ended and closed safely. All historical data preserved.`,
            ...result
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to end season');
    }
});

// ── Admin Test-Season Designation & Safe Reset Routes ─────────────────────────

router.put('/admin/seasons/:id/test-mode', protect, requireAdmin, async (req, res) => {
    try {
        const { enabled, confirmSeasonName, reason } = req.body || {};
        const result = await updateSeasonTestDesignation(req.params.id, enabled, req.user, {
            confirmSeasonName,
            reason
        });
        res.json({
            success: true,
            message: result.isTestSeason
                ? 'Season explicitly designated as a resettable TEST season.'
                : 'TEST season designation removed. Reset is now locked.',
            isTestSeason: result.isTestSeason,
            season: result.season
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to update test-season designation');
    }
});

router.get('/admin/seasons/:id/reset-preview', protect, requireAdmin, async (req, res) => {
    try {
        const preview = await getSeasonResetPreview(req.params.id, req.user);
        res.json({ success: true, ...preview });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to load season reset preview');
    }
});

router.post('/admin/seasons/:id/reset', protect, requireAdmin, async (req, res) => {
    try {
        const { confirmSeasonName, explicitConfirm, reason } = req.body || {};
        const result = await executeSeasonReset(req.params.id, req.user, {
            confirmSeasonName,
            explicitConfirm,
            reason
        });
        const s = result.season;

        const resetPayload = {
            seasonId: String(s._id),
            tournamentId: s.tournamentId ? String(s.tournamentId) : null,
            seasonNumber: Number(s.seasonNumber || 1),
            seasonName: s.seasonName || `Season ${s.seasonNumber || 1}`,
            resetGeneration: result.resetGeneration,
            resetAt: result.resetAt,
            seasonPhase: s.seasonPhase,
            status: s.status,
            serverTime: Date.now()
        };

        emitSeasonScopedEvent(req, s._id, 'season:reset', resetPayload);
        emitSeasonScopedEvent(req, s._id, 'season:phase_changed', {
            ...resetPayload,
            toPhase: s.seasonPhase,
            toStatus: s.status
        });
        emitSeasonScopedEvent(req, s._id, 'trading:status', {
            seasonId: String(s._id),
            tournamentId: s.tournamentId ? String(s.tournamentId) : null,
            isTradingOpen: false
        });

        try {
            const ctx = await getSeasonContext(s._id);
            const teams = await SeasonTeam.find({ seasonId: s._id }).lean();
            const freshAuctionPayload = await buildAuctionPayload(result.auctionState, teams, ctx);
            emitSeasonScopedEvent(req, s._id, 'auction:sync', freshAuctionPayload);
        } catch {
            // Clients still clear state and request sync upon receiving season:reset
        }

        res.json({
            success: true,
            message: `${s.seasonName || `Season ${s.seasonNumber || 1}`} reset to initial playable state (Reset #${result.resetGeneration}).`,
            resetGeneration: result.resetGeneration,
            affectedCounts: result.affectedCounts,
            resetAt: result.resetAt,
            season: s
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to reset season');
    }
});

router.get(['/admin/seasons/:id/match-status', '/admin/tournaments/:id/match-status'], protect, requireAdmin, async (req, res) => {
    try {
        const seasonDoc = await Season.findById(req.params.id).lean();
        if (!seasonDoc) {
            return res.status(404).json({ message: 'Season not found.' });
        }
        const matchStatus = await detectAutomaticIplMatchStatus(seasonDoc);
        res.json({ success: true, matchStatus });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to detect automatic IPL match status');
    }
});

router.get('/admin/activity-logs', protect, requireAdmin, async (req, res) => {
    try {
        const data = await getAdminActivityLogs(req.query || {});
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch admin activity logs');
    }
});

router.get('/admin/system-settings', protect, requireAdmin, async (req, res) => {
    try {
        const settings = await getAdminSystemSettingsStatus();
        res.json({ success: true, settings });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch system configuration status');
    }
});

// ── User Hierarchical Selection & First-Time Season Ended Popup Routes ────────

router.get('/user/tournaments', protect, async (req, res) => {
    try {
        const skipMatchApi = req.query.skipMatchApi === 'true';
        const data = await getAuthorizedParentTournamentsForUser(req.user, { skipMatchApi });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch authorized tournaments');
    }
});

router.get('/user/tournaments/:id/seasons', protect, async (req, res) => {
    try {
        const skipMatchApi = req.query.skipMatchApi === 'true';
        const data = await getAuthorizedSeasonsUnderTournamentForUser(req.params.id, req.user, { skipMatchApi });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch authorized seasons for tournament');
    }
});

router.get('/seasons', protect, async (req, res) => {
    try {
        const skipMatchApi = req.query.skipMatchApi === 'true';
        const parentId = req.query.tournamentId || null;
        if (parentId) {
            const data = await getAuthorizedSeasonsUnderTournamentForUser(parentId, req.user, { skipMatchApi });
            return res.json({ success: true, ...data });
        }
        const data = await getAuthorizedParentTournamentsForUser(req.user, { skipMatchApi });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch authorized tournaments and seasons');
    }
});

router.get('/seasons/:id/entry-status', protect, async (req, res) => {
    try {
        const skipMatchApi = req.query.skipMatchApi === 'true';
        const data = await getSeasonEntryStatusForUser(req.params.id, req.user, { skipMatchApi });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch season entry status');
    }
});

router.post('/seasons/:id/ended-prompt', protect, async (req, res) => {
    try {
        const action = req.body?.action || req.body?.selectedAction;
        const result = await recordSeasonEndedPromptAction(req.params.id, action, req.user);
        res.json(result);
    } catch (err) {
        handleSeasonError(res, err, 'Failed to process Season Ended choice');
    }
});

/**
 * Issues a read-only historical session JWT when an authorized user views a CLOSED/ARCHIVED season.
 */
router.post('/seasons/:id/enter-historical', protect, async (req, res) => {
    try {
        const seasonDoc = await Season.findById(req.params.id).lean();
        if (!seasonDoc) {
            return res.status(404).json({ message: 'Season not found.' });
        }

        const parentTournament = seasonDoc.tournamentId
            ? await Tournament.findById(seasonDoc.tournamentId).lean()
            : null;

        const userId = req.user.userId || null;
        let membership = null;
        if (userId) {
            membership = await TournamentUser.findOne({ seasonId: seasonDoc._id, user: userId }).lean();
            if (!membership) {
                membership = await TournamentUser.findOne({
                    tournament: seasonDoc._id,
                    user: userId,
                    $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
                }).lean();
            }
        }

        if (!isUserAuthorizedForSeason(seasonDoc, parentTournament, req.user, membership)) {
            return res.status(403).json({ message: 'You are not authorized to access this historical season.' });
        }

        const phase = resolveStoredSeasonPhase(seasonDoc);
        const isClosed =
            seasonDoc.status === TOURNAMENT_STATUSES.CLOSED ||
            seasonDoc.status === TOURNAMENT_STATUSES.ARCHIVED ||
            phase === SEASON_PHASES.SEASON_ENDED;

        if (!isClosed) {
            return res.status(409).json({ message: 'This season has not ended yet; use normal season entry.' });
        }

        const assignedCode = membership?.teamCode ? String(membership.teamCode).toUpperCase() : null;
        const role = req.user.role === 'admin' ? 'admin' : (assignedCode ? 'team' : 'spectator');
        const teamCode = req.user.role === 'admin' ? (assignedCode || 'admin') : (assignedCode || 'spectator');
        const sessionId = crypto.randomUUID();
        const userDoc = userId ? await User.findById(userId).select('username firebaseUid').lean() : null;
        const parentId = parentTournament?._id || seasonDoc.tournamentId || null;
        const seasonNumber = Number(seasonDoc.seasonNumber ?? seasonDoc.season ?? 1);

        const token = jwt.sign(
            {
                userId,
                role,
                teamCode,
                tournamentId: parentId,
                seasonId: seasonDoc._id,
                seasonNumber,
                sessionId,
                firebaseUid: userDoc?.firebaseUid || null,
                readOnly: true
            },
            process.env.JWT_SECRET,
            { expiresIn: '24h' }
        );

        const teamConfig = assignedCode ? (TEAMS.find(t => t.id === assignedCode.toLowerCase()) || {}) : {};
        res.json({
            success: true,
            isReadOnly: true,
            token,
            team: {
                ...teamConfig,
                code: teamCode,
                name: teamConfig.name || (role === 'spectator' ? 'Spectator (History)' : 'Historical Viewer'),
                role,
                tournamentId: parentId,
                seasonId: seasonDoc._id,
                seasonNumber,
                seasonName: seasonDoc.seasonName || `Season ${seasonNumber}`,
                parentTournamentName: parentTournament?.name || null,
                username: userDoc?.username || null,
                readOnly: true
            }
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to open historical season view');
    }
});

/**
 * Validates a client-supplied seasonId hint (or sole active assigned season when omitted)
 * strictly against backend membership and authorization records, returning a fresh season-scoped JWT.
 * Never grants access from cached frontend claims or selects an unrelated season.
 */
router.post('/seasons/restore-session', protect, async (req, res) => {
    try {
        const hintSeasonId = req.body?.seasonId || null;
        const result = await restoreSeasonSessionForUser(req.user, hintSeasonId);
        return res.json(result);
    } catch (err) {
        if (err instanceof SeasonManagementError) {
            return res.status(err.statusCode).json({
                success: false,
                code: err.code || 'SEASON_RESTORE_FAILED',
                message: err.message,
                ...(err.details && typeof err.details === 'object' ? err.details : {})
            });
        }
        return handleSeasonError(res, err, 'Failed to restore season session.');
    }
});

// ── Admin Player Replacement Routes (Phase 14.7) ──────────────────────────────

router.get('/admin/seasons/:id/teams/:teamCode/replacement-candidates', protect, requireAdmin, async (req, res) => {
    try {
        const data = await listEligibleReplacementPlayers(req.params.id, {
            search: req.query.search,
            role: req.query.role,
            origin: req.query.origin
        });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to load eligible replacement candidates.');
    }
});

router.post('/admin/seasons/:id/teams/:teamCode/replacements/preview', protect, requireAdmin, async (req, res) => {
    try {
        const data = await previewPlayerReplacement(
            req.params.id,
            req.params.teamCode,
            req.body || {},
            req.user
        );
        res.json({ success: true, preview: data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to preview player replacement.');
    }
});

router.post('/admin/seasons/:id/teams/:teamCode/replacements', protect, requireAdmin, async (req, res) => {
    try {
        const data = await executePlayerReplacement(
            req.params.id,
            req.params.teamCode,
            req.body || {},
            req.user,
            { io: req.io || null }
        );
        const statusCode = data.idempotentReplay ? 200 : data.replacement?.status === 'PENDING' ? 202 : 201;
        res.status(statusCode).json({
            ...data,
            message: data.idempotentReplay
                ? 'Replacement request was already processed.'
                : data.replacement?.status === 'PENDING'
                    ? `Replacement scheduled for Week ${data.replacement.effectiveWeek}.`
                    : `${data.replacement?.outgoingPlayerName} replaced by ${data.replacement?.incomingPlayerName}.`
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to execute player replacement.');
    }
});

router.get('/admin/seasons/:id/replacements', protect, requireAdmin, async (req, res) => {
    try {
        const data = await listSeasonReplacements(req.params.id, {
            teamCode: req.query.teamCode,
            status: req.query.status
        });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to load season replacement history.');
    }
});

router.post('/admin/seasons/:id/replacements/activate-pending', protect, requireAdmin, async (req, res) => {
    try {
        const ctx = await getSeasonContext(req.params.id);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        if (seasonDoc?.isPlayingXILocked || seasonDoc?.weekStartTime) {
            return res.status(409).json({
                success: false,
                code: 'WEEK_LOCKED',
                message: 'Cannot manually activate next-week replacements while the current week is locked or active.'
            });
        }
        const data = await activateDuePendingReplacements(req.params.id, {
            targetWeek: req.body?.targetWeek ?? Number(seasonDoc?.currentWeek || 1),
            io: req.io || null
        });
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to activate pending replacements.');
    }
});

router.post('/admin/seasons/:id/replacements/:replacementId/cancel', protect, requireAdmin, async (req, res) => {
    try {
        const data = await cancelPendingReplacement(
            req.params.id,
            req.params.replacementId,
            req.user,
            req.body?.reason || '',
            { io: req.io || null }
        );
        res.json({
            ...data,
            message: 'Pending player replacement cancelled and incoming player reservation released.'
        });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to cancel pending replacement.');
    }
});

router.get('/seasons/:id/teams/:teamCode/replacements', protect, async (req, res) => {
    try {
        const ctx = await getSeasonContext(req.params.id);
        const isAdmin = req.user?.role === 'admin';
        let authorized = isAdmin;
        if (!authorized) {
            const membership = await TournamentUser.findOne({
                userId: req.user.userId,
                seasonId: ctx.seasonId
            }).lean();
            authorized = isUserAuthorizedForSeason(
                ctx.seasonDoc || ctx.tournament,
                ctx.parentTournament || null,
                req.user,
                membership
            );
        }
        if (!authorized) {
            return sendErrorResponse(res, {
                statusCode: 403,
                code: 'SEASON_ACCESS_DENIED',
                message: 'You are not authorized to view replacements for this season.'
            });
        }
        const data = await listTeamReplacements(req.params.id, req.params.teamCode);
        res.json({ success: true, ...data });
    } catch (err) {
        handleSeasonError(res, err, 'Failed to fetch team replacement history.');
    }
});

export default router;
