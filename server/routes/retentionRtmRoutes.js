import express from 'express';
import TournamentUser from '../models/TournamentUser.js';
import SeasonTeam from '../models/SeasonTeam.js';
import { protect } from '../middleware/auth.js';
import { getSeasonContext, hydrateSeasonPlayer, SeasonContextError } from '../utils/seasonContext.js';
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

async function resolveTeamCodeForUser(tournamentId, user) {
    if (user?.teamCode) return String(user.teamCode).toUpperCase();
    const assignment = await TournamentUser.findOne({ tournament: tournamentId, user: user?.userId });
    return assignment?.teamCode ? String(assignment.teamCode).toUpperCase() : null;
}

// ── Admin Retention Endpoints ─────────────────────────────────────────────────

router.get('/tournaments/:id/retention/config', protect, async (req, res) => {
    try {
        const data = await getRetentionConfig(req.params.id);
        res.json({ success: true, ...data });
    } catch (err) {
        handleError(res, err, 'Failed to fetch retention configuration');
    }
});

router.put('/tournaments/:id/retention/config', protect, async (req, res) => {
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

router.post('/tournaments/:id/retention/lock', protect, async (req, res) => {
    try {
        const result = await lockRetentionAndAllocateRtm(req.params.id, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to lock retention');
    }
});

router.post('/tournaments/:id/rtm/bonus', protect, async (req, res) => {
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

router.get('/tournaments/:id/retention/summary', protect, async (req, res) => {
    if (req.user?.role !== 'admin') {
        return res.status(403).json({ message: 'Admin access required.' });
    }
    try {
        const ctx = await getSeasonContext(req.params.id);
        if (ctx.isSeasonOne) {
            return res.status(400).json({ message: 'Retention summary is only available for Season 2+.' });
        }
        const teams = await SeasonTeam.find({ tournamentId: ctx.tournament._id })
            .select('code name logo totalPurse remainingPurse retentionCost retainedPlayers baseRtmCards unusedRetentionRtmBonus adminBonusRtmCards usedRtmCards remainingRtmCards rtmHistory')
            .populate({
                path: 'retainedPlayers.player',
                populate: { path: 'masterPlayerId' }
            })
            .lean();

        const hydratedTeams = teams.map(t => ({
            ...t,
            retainedPlayers: (t.retainedPlayers || []).map(r => ({
                ...r,
                player: r.player ? hydrateSeasonPlayer(r.player) : null
            }))
        }));

        const bonusAuditLog = (ctx.tournament.auditLog || [])
            .filter(a => a.operation === 'AWARD_BONUS_RTM_CARDS' || a.operation === 'LOCK_RETENTION_AND_CONVERT_RTM')
            .slice()
            .reverse();

        res.json({
            success: true,
            retentionLocked: Boolean(ctx.tournament.retentionLocked),
            retentionConversionAppliedAt: ctx.tournament.retentionConversionAppliedAt || null,
            retentionConfig: ctx.tournament.retentionConfig,
            rtmLockSummaries: ctx.tournament.rtmLockSummaries || [],
            bonusAuditLog,
            teams: hydratedTeams
        });
    } catch (err) {
        handleError(res, err, 'Failed to fetch retention summary');
    }
});

// ── Team Retention Endpoints ──────────────────────────────────────────────────

router.get('/tournaments/:id/retention/my-team', protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'No team assigned in this tournament.' });
        const data = await getTeamRetentionState(req.params.id, teamCode);
        res.json({ success: true, ...data });
    } catch (err) {
        handleError(res, err, 'Failed to fetch team retention state');
    }
});

router.post('/tournaments/:id/retention/select', protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'No team assigned in this tournament.' });
        const { seasonPlayerId } = req.body;
        if (!seasonPlayerId) return res.status(400).json({ message: 'seasonPlayerId is required.' });
        const result = await selectRetentionPlayer(req.params.id, teamCode, seasonPlayerId, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to select player for retention');
    }
});

router.delete('/tournaments/:id/retention/select/:seasonPlayerId', protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'No team assigned in this tournament.' });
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

router.get('/tournaments/:id/rtm/state', protect, async (req, res) => {
    try {
        const rtmState = await getActiveRtmState(req.params.id);
        res.json({ success: true, rtmState });
    } catch (err) {
        handleError(res, err, 'Failed to fetch RTM state');
    }
});

router.post('/tournaments/:id/rtm/former-decision-1', protect, async (req, res) => {
    try {
        const teamCode = await resolveTeamCodeForUser(req.params.id, req.user);
        if (!teamCode) return res.status(403).json({ message: 'Team assignment required for RTM decision.' });
        const result = await submitFormerDecision1(req.params.id, teamCode, req.body?.decision, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleError(res, err, 'Failed to submit first RTM decision');
    }
});

router.post('/tournaments/:id/rtm/counter', protect, async (req, res) => {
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

router.post('/tournaments/:id/rtm/former-final-decision', protect, async (req, res) => {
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
