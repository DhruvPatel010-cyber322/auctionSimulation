import express from 'express';
import TournamentUser from '../models/TournamentUser.js';
import SeasonTeam from '../models/SeasonTeam.js';
import { protect } from '../middleware/auth.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE, SeasonContextError } from '../utils/seasonContext.js';
import { TournamentPolicyError } from '../utils/tournamentPolicy.js';
import {
    getRetentionConfig,
    updateRetentionConfig,
    getTeamRetentionState,
    submitFinalRetention,
    computeRetentionConfigVersion,
    lockRetentionAndAllocateRtm,
    awardBonusRtmCards,
    RetentionError
} from '../services/retentionService.js';
import {
    getActiveRtmState,
    submitFormerDecision1,
    submitHighestBidderCounter,
    submitFormerFinalDecision,
    RtmError
} from '../services/rtmService.js';
import { respondWithDomainError } from '../utils/errorResponse.js';

const router = express.Router();

function handleError(res, err, fallback) {
    return respondWithDomainError(res, err, fallback, {
        logLabel: '[RetentionRtm Error]',
        domainErrorClasses: [RetentionError, RtmError, SeasonContextError, TournamentPolicyError]
    });
}

async function resolveTeamCodeForUser(seasonId, user) {
    if (user?.teamCode && (!user.seasonId || String(user.seasonId) === String(seasonId))) {
        return String(user.teamCode).toUpperCase();
    }
    let assignment = await TournamentUser.findOne({ seasonId, user: user?.userId });
    if (!assignment) {
        // Legacy fallback only when membership record predates seasonId backfill
        assignment = await TournamentUser.findOne({
            tournament: seasonId,
            user: user?.userId,
            $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
        });
    }
    return assignment?.teamCode ? String(assignment.teamCode).toUpperCase() : null;
}

// ── Admin Retention Endpoints ─────────────────────────────────────────────────

router.get(['/seasons/:id/retention/config', '/tournaments/:id/retention/config'], protect, async (req, res) => {
    try {
        const data = await getRetentionConfig(req.params.id);
        res.json({ success: true, ...data });
    } catch (err) {
        handleError(res, err, 'Failed to fetch retention configuration');
    }
});

router.put(['/seasons/:id/retention/config', '/tournaments/:id/retention/config'], protect, async (req, res) => {
    try {
        const result = await updateRetentionConfig(
            req.params.id,
            req.body?.retentionConfig || req.body,
            req.user,
            { reason: req.body?.reason }
        );
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to update retention configuration');
    }
});

router.post(['/seasons/:id/retention/lock', '/tournaments/:id/retention/lock'], protect, async (req, res) => {
    try {
        const result = await lockRetentionAndAllocateRtm(req.params.id, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to lock retention');
    }
});

router.post(['/seasons/:id/rtm/bonus', '/tournaments/:id/rtm/bonus'], protect, async (req, res) => {
    try {
        const { teamCode, amount, reason, txId } = req.body;
        const result = await awardBonusRtmCards(
            req.params.id,
            teamCode,
            Number(amount),
            reason,
            req.user,
            txId
        );
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to award bonus RTM cards');
    }
});

router.get(['/seasons/:id/retention/summary', '/tournaments/:id/retention/summary'], protect, async (req, res) => {
    if (req.user?.role !== 'admin') {
        return res.status(403).json({ message: 'Admin access required.' });
    }
    try {
        const ctx = await getSeasonContext(req.params.id);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const seasonNumber = Number(ctx.seasonNumber ?? ctx.season ?? 1);
        if (seasonNumber < 2) {
            return res.status(400).json({ message: 'Retention summary is only available for Season 2+.' });
        }
        const teams = await SeasonTeam.find({ seasonId: ctx.seasonId })
            .select('code name logo totalPurse remainingPurse retentionCost retainedPlayers retentionSubmitted retentionSubmittedAt baseRtmCards unusedRetentionRtmBonus adminBonusRtmCards usedRtmCards remainingRtmCards rtmHistory')
            .populate({
                path: 'retainedPlayers.player',
                populate: SEASON_PLAYER_POPULATE
            })
            .lean();

        const retentionLocked = Boolean(seasonDoc.retentionLocked);
        const seasonPhase = seasonDoc.seasonPhase || 'NOT_STARTED';
        const retentionEndAt = seasonDoc.schedules?.retentionEndAt || null;
        const deadlinePassed = Boolean(retentionEndAt && new Date(retentionEndAt) <= new Date());
        const isPhaseClosed = Boolean(retentionLocked || seasonPhase !== 'RETENTION_STARTED' || deadlinePassed);

        const hydratedTeams = teams.map(t => {
            const retainedPlayers = (t.retainedPlayers || []).map(r => ({
                ...r,
                player: r.player ? hydrateSeasonPlayer(r.player) : null
            }));
            const submitted = Boolean(t.retentionSubmitted);
            const isLegacyPartial = Boolean(!submitted && retainedPlayers.length > 0);
            let retentionStatus = 'NOT_SUBMITTED';
            let retentionStatusLabel = 'Not submitted';

            if (submitted) {
                retentionStatus = 'SUBMITTED';
                retentionStatusLabel = 'Final retention submitted';
            } else if (isPhaseClosed) {
                retentionStatus = 'CLOSED';
                retentionStatusLabel = 'Retention phase closed';
            } else if (isLegacyPartial) {
                retentionStatus = 'LEGACY_PARTIAL';
                retentionStatusLabel = 'Legacy partial draft (unsubmitted)';
            }

            return {
                ...t,
                retainedPlayers,
                retentionSubmitted: submitted,
                retentionSubmittedAt: t.retentionSubmittedAt || null,
                isLegacyPartial,
                retentionStatus,
                retentionStatusLabel
            };
        });

        const submittedCount = hydratedTeams.filter(t => t.retentionSubmitted).length;
        const bonusAuditLog = (seasonDoc.auditLog || [])
            .filter(a => a.operation === 'AWARD_BONUS_RTM_CARDS' || a.operation === 'LOCK_RETENTION_AND_CONVERT_RTM')
            .slice()
            .reverse();

        res.json({
            success: true,
            seasonId: String(ctx.seasonId),
            tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
            seasonPhase,
            retentionLocked,
            isPhaseClosed,
            isPhaseActive: !isPhaseClosed,
            retentionEndAt,
            configVersion: computeRetentionConfigVersion(seasonDoc),
            retentionConversionAppliedAt: seasonDoc.retentionConversionAppliedAt || null,
            retentionConfig: seasonDoc.retentionConfig,
            rtmLockSummaries: seasonDoc.rtmLockSummaries || [],
            summaryStats: {
                submittedCount,
                pendingCount: Math.max(0, hydratedTeams.length - submittedCount),
                totalCount: hydratedTeams.length
            },
            bonusAuditLog,
            teams: hydratedTeams
        });
    } catch (err) {
        handleError(res, err, 'Failed to fetch retention summary');
    }
});

// ── Team Retention Endpoints ──────────────────────────────────────────────────

router.get(['/seasons/:id/retention/my-team', '/tournaments/:id/retention/my-team'], protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'No team assigned in this season.' });
        const data = await getTeamRetentionState(req.params.id, teamCode);
        res.json({ success: true, ...data });
    } catch (err) {
        handleError(res, err, 'Failed to fetch team retention state');
    }
});

router.post(['/seasons/:id/retention/submit', '/tournaments/:id/retention/submit'], protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'No team assigned in this season.' });
        const result = await submitFinalRetention(req.params.id, teamCode, req.body || {}, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to submit final retention');
    }
});

router.post(['/seasons/:id/retention/select', '/tournaments/:id/retention/select'], protect, (_req, res) => {
    return res.status(410).json({
        code: 'RETENTION_FINAL_SUBMISSION_REQUIRED',
        message: 'Per-player retention mutations are retired. Review your draft selection and submit your final retention decision.'
    });
});

router.delete(['/seasons/:id/retention/select/:seasonPlayerId', '/tournaments/:id/retention/select/:seasonPlayerId'], protect, (_req, res) => {
    return res.status(410).json({
        code: 'RETENTION_FINAL_SUBMISSION_REQUIRED',
        message: 'Per-player retention mutations are retired. Review your draft selection and submit your final retention decision.'
    });
});

// ── RTM Bidding Endpoints ─────────────────────────────────────────────────────

router.get(['/seasons/:id/rtm/state', '/tournaments/:id/rtm/state'], protect, async (req, res) => {
    try {
        const rtmState = await getActiveRtmState(req.params.id);
        res.json({ success: true, rtmState });
    } catch (err) {
        handleError(res, err, 'Failed to fetch RTM state');
    }
});

router.post(['/seasons/:id/rtm/former-decision-1', '/tournaments/:id/rtm/former-decision-1'], protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'Team assignment required for RTM decision.' });
        const result = await submitFormerDecision1(req.params.id, teamCode, req.body?.decision, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to submit first RTM decision');
    }
});

router.post(['/seasons/:id/rtm/counter', '/tournaments/:id/rtm/counter'], protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'Team assignment required for counter bid.' });
        const result = await submitHighestBidderCounter(
            req.params.id,
            teamCode,
            req.body?.action,
            req.body?.counterBidAmount,
            req.user
        );
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to submit RTM counter bid');
    }
});

router.post(['/seasons/:id/rtm/former-final-decision', '/tournaments/:id/rtm/former-final-decision'], protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'Team assignment required for final RTM decision.' });
        const result = await submitFormerFinalDecision(req.params.id, teamCode, req.body?.decision, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to submit final RTM decision');
    }
});

export default router;
