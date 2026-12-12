import express from 'express';
import { protect } from '../middleware/auth.js';
import { SeasonContextError } from '../utils/seasonContext.js';
import {
    getPublicRealWorldSchedule,
    getRealWorldSquadsGrouped,
    getSeasonScopedSchedule
} from '../services/scheduleService.js';

const router = express.Router();

// GET /api/schedule — shared public real-world cricket fixtures
router.get('/', async (req, res) => {
    try {
        const formatted = await getPublicRealWorldSchedule();
        res.json(formatted);
    } catch (error) {
        console.error('Error fetching schedule:', error);
        res.status(500).json({ message: 'Failed to fetch schedule from DB' });
    }
});

// GET /api/schedule/season/:seasonId — authenticated tournament & season-scoped schedule workspace payload
router.get('/season/:seasonId', protect, async (req, res) => {
    try {
        const payload = await getSeasonScopedSchedule(req.params.seasonId, req.user);
        res.json(payload);
    } catch (error) {
        if (error instanceof SeasonContextError) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        console.error('Error fetching season-scoped schedule:', error);
        res.status(500).json({ message: 'Failed to fetch season schedule from DB' });
    }
});

// GET /api/schedule/squads — real-world cricket squads grouped by orgIPLTeam26 (never fantasy soldToTeam)
router.get('/squads', async (req, res) => {
    try {
        const grouped = await getRealWorldSquadsGrouped();
        res.json(grouped);
    } catch (error) {
        console.error('Error fetching real IPL squads:', error);
        res.status(500).json({ message: 'Failed to fetch squads from DB' });
    }
});

// GET /api/schedule/season/:seasonId/squads — authenticated season-pool real-world squads grouped by orgIPLTeam26
router.get('/season/:seasonId/squads', protect, async (req, res) => {
    try {
        const grouped = await getRealWorldSquadsGrouped({ seasonId: req.params.seasonId });
        res.json(grouped);
    } catch (error) {
        if (error instanceof SeasonContextError) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        console.error('Error fetching season real squads:', error);
        res.status(500).json({ message: 'Failed to fetch season squads from DB' });
    }
});

export default router;
