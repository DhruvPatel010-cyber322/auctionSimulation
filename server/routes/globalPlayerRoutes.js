import express from 'express';
import { protect } from '../middleware/auth.js';
import { SeasonContextError } from '../utils/seasonContext.js';
import { TournamentPolicyError } from '../utils/tournamentPolicy.js';
import {
    GlobalPlayerError,
    listGlobalPlayers,
    getGlobalPlayerDetail,
    createGlobalPlayer,
    updateGlobalPlayer,
    setGlobalPlayerStatus,
    deleteGlobalPlayerSafely,
    getSeasonPlayerPool,
    addGlobalPlayersToSeason,
    updateSeasonPlayerSettings,
    removeSeasonPlayerFromPool
} from '../services/globalPlayerService.js';

const router = express.Router();

const requireAdmin = (req, res, next) => {
    if (req.user && req.user.role === 'admin') {
        return next();
    }
    return res.status(403).json({ message: 'Admin access required.' });
};

function handleGlobalPlayerError(res, err, fallback) {
    if (
        err instanceof GlobalPlayerError ||
        err instanceof SeasonContextError ||
        err instanceof TournamentPolicyError
    ) {
        return res.status(err.statusCode).json({
            message: err.message,
            ...(err.details ? err.details : {})
        });
    }
    if (err?.code === 11000) {
        return res.status(409).json({
            message: 'Duplicate global player identity or code already exists.'
        });
    }
    console.error(fallback, err);
    return res.status(500).json({ message: err.message || fallback });
}

// ── Global Player Master Admin Routes ─────────────────────────────────────────

router.get('/admin/global-players', protect, requireAdmin, async (req, res) => {
    try {
        const data = await listGlobalPlayers(req.query || {});
        res.json({ success: true, ...data });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to fetch Global Player Master catalog');
    }
});

router.post('/admin/global-players', protect, requireAdmin, async (req, res) => {
    try {
        const player = await createGlobalPlayer(req.body || {}, req.user);
        res.status(201).json({
            success: true,
            message: `Global player "${player.name}" (${player.globalPlayerId}) created.`,
            player
        });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to create global player');
    }
});

router.get('/admin/global-players/:id', protect, requireAdmin, async (req, res) => {
    try {
        const data = await getGlobalPlayerDetail(req.params.id);
        res.json({ success: true, ...data });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to load global player detail');
    }
});

router.put('/admin/global-players/:id', protect, requireAdmin, async (req, res) => {
    try {
        const player = await updateGlobalPlayer(req.params.id, req.body || {}, req.user);
        res.json({
            success: true,
            message: `Updated global profile for "${player.name}". Historical season data untouched.`,
            player
        });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to update global player');
    }
});

router.patch('/admin/global-players/:id/status', protect, requireAdmin, async (req, res) => {
    try {
        const player = await setGlobalPlayerStatus(
            req.params.id,
            req.body?.status,
            req.user,
            { reason: req.body?.reason }
        );
        res.json({
            success: true,
            message: `Global player "${player.name}" marked ${player.status}.`,
            player
        });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to update global player status');
    }
});

router.delete('/admin/global-players/:id', protect, requireAdmin, async (req, res) => {
    try {
        const result = await deleteGlobalPlayerSafely(req.params.id, req.user);
        res.json({ success: true, ...result });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to delete global player');
    }
});

// ── Season Player Pool Routes ─────────────────────────────────────────────────

router.get('/admin/seasons/:id/players', protect, requireAdmin, async (req, res) => {
    try {
        const data = await getSeasonPlayerPool(req.params.id, req.query || {});
        res.json({ success: true, ...data });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to load season player pool');
    }
});

router.post('/admin/seasons/:id/players', protect, requireAdmin, async (req, res) => {
    try {
        const globalPlayerIds = req.body?.globalPlayerIds || req.body?.playerIds || [];
        const result = await addGlobalPlayersToSeason(
            req.params.id,
            globalPlayerIds,
            req.user,
            { allowInactive: Boolean(req.body?.allowInactive) }
        );
        res.status(201).json({
            success: true,
            message: `Added ${result.addedCount} player(s) to season pool.`,
            ...result
        });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to add players to season pool');
    }
});

router.patch('/admin/seasons/:id/players/:seasonPlayerId', protect, requireAdmin, async (req, res) => {
    try {
        const player = await updateSeasonPlayerSettings(
            req.params.id,
            req.params.seasonPlayerId,
            req.body || {},
            req.user
        );
        res.json({
            success: true,
            message: `Updated season-specific settings for "${player.name || 'player'}".`,
            player
        });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to update season player settings');
    }
});

router.delete('/admin/seasons/:id/players/:seasonPlayerId', protect, requireAdmin, async (req, res) => {
    try {
        const result = await removeSeasonPlayerFromPool(
            req.params.id,
            req.params.seasonPlayerId,
            req.user
        );
        res.json({
            success: true,
            message: `Removed "${result.name || 'player'}" from upcoming season pool.`,
            ...result
        });
    } catch (err) {
        handleGlobalPlayerError(res, err, 'Failed to remove player from season pool');
    }
});

export default router;
