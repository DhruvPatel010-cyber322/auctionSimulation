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
    selectRetentionPlayer,
    removeRetentionPlayer,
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

const router = express.Router();

function handleError(res, err, fallback) {
    if (
        err instanceof RetentionError ||
        err instanceof RtmError ||
        err instanceof SeasonContextError ||
        err instanceof TournamentPolicyError
    ) {
        return res.status(err.statusCode).json({ message: err.message });
    }
    console.error(fallback, err);
    return res.status(500).json({ message: err.message || fallback });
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
            .select('code name logo totalPurse remainingPurse retentionCost retainedPlayers baseRtmCards unusedRetentionRtmBonus adminBonusRtmCards usedRtmCards remainingRtmCards rtmHistory')
            .populate({
                path: 'retainedPlayers.player',
                populate: SEASON_PLAYER_POPULATE
            })
            .lean();

        const hydratedTeams = teams.map(t => ({
            ...t,
            retainedPlayers: (t.retainedPlayers || []).map(r => ({
                ...r,
                player: r.player ? hydrateSeasonPlayer(r.player) : null
            }))
        }));

        const bonusAuditLog = (seasonDoc.auditLog || [])
            .filter(a => a.operation === 'AWARD_BONUS_RTM_CARDS' || a.operation === 'LOCK_RETENTION_AND_CONVERT_RTM')
            .slice()
            .reverse();

        res.json({
            success: true,
            seasonId: String(ctx.seasonId),
            tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
            retentionLocked: Boolean(seasonDoc.retentionLocked),
            retentionConversionAppliedAt: seasonDoc.retentionConversionAppliedAt || null,
            retentionConfig: seasonDoc.retentionConfig,
            rtmLockSummaries: seasonDoc.rtmLockSummaries || [],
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

router.post(['/seasons/:id/retention/select', '/tournaments/:id/retention/select'], protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'No team assigned in this season.' });
        const { seasonPlayerId } = req.body;
        if (!seasonPlayerId) return res.status(400).json({ message: 'seasonPlayerId is required.' });
        const result = await selectRetentionPlayer(req.params.id, teamCode, seasonPlayerId, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to select player for retention');
    }
});

router.delete(['/seasons/:id/retention/select/:seasonPlayerId', '/tournaments/:id/retention/select/:seasonPlayerId'], protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'No team assigned in this season.' });
        const result = await removeRetentionPlayer(
            req.params.id,
            teamCode,
            req.params.seasonPlayerId,
            req.user
        );
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to remove player from retention');
    }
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
