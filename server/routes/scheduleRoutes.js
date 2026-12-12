import express from 'express';
import { protect, adminOnly } from '../middleware/auth.js';
import { SeasonContextError } from '../utils/seasonContext.js';
import { ScheduleImportError } from '../services/scheduleImportHelper.js';
import {
    getPublicRealWorldSchedule,
    getRealWorldSquadsGrouped,
    getSeasonScopedSchedule,
    getAvailableScheduleYears,
    adminPreviewOrImportIplSchedule
} from '../services/scheduleService.js';

const router = express.Router();
const scheduleJsonParser = express.json({ limit: '5mb' });

// GET /api/schedule — public IPL fixtures (optionally scoped by ?year= or ?seasonId=)
router.get('/', async (req, res) => {
    try {
        const formatted = await getPublicRealWorldSchedule({
            year: req.query.year || null,
            seasonId: req.query.seasonId || null
        });
        res.json(formatted);
    } catch (error) {
        if (error instanceof SeasonContextError) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        console.error('Error fetching schedule:', error);
        res.status(500).json({ message: 'Failed to fetch schedule from DB' });
    }
});

// GET /api/schedule/years — distinct IPL schedule years stored in DB
router.get('/years', async (req, res) => {
    try {
        const years = await getAvailableScheduleYears();
        res.json({ success: true, years });
    } catch (error) {
        console.error('Error fetching available schedule years:', error);
        res.status(500).json({ message: 'Failed to fetch available schedule years' });
    }
});

// POST /api/schedule/admin/preview — Admin-only JSON schedule validation & dry-run preview
router.post('/admin/preview', scheduleJsonParser, protect, adminOnly, async (req, res) => {
    try {
        const { jsonPayload, targetYear, seasonId } = req.body || {};
        if (jsonPayload === undefined || jsonPayload === null || jsonPayload === '') {
            return res.status(400).json({ message: 'Schedule JSON payload is required.' });
        }
        const result = await adminPreviewOrImportIplSchedule({
            jsonPayload,
            targetYear,
            seasonId,
            previewOnly: true
        });
        res.json(result);
    } catch (error) {
        if (error instanceof ScheduleImportError || error instanceof SeasonContextError) {
            return res.status(error.statusCode).json({
                message: error.message,
                ...(error.details ? { details: error.details } : {})
            });
        }
        console.error('Schedule preview error:', error);
        res.status(500).json({ message: error.message || 'Failed to validate schedule JSON.' });
    }
});

// POST /api/schedule/admin/import — Admin-only idempotent year-scoped IPL schedule import
router.post('/admin/import', scheduleJsonParser, protect, adminOnly, async (req, res) => {
    try {
        const { jsonPayload, targetYear, seasonId } = req.body || {};
        if (jsonPayload === undefined || jsonPayload === null || jsonPayload === '') {
            return res.status(400).json({ message: 'Schedule JSON payload is required.' });
        }
        const result = await adminPreviewOrImportIplSchedule({
            jsonPayload,
            targetYear,
            seasonId,
            previewOnly: false
        });
        res.json(result);
    } catch (error) {
        if (error instanceof ScheduleImportError || error instanceof SeasonContextError) {
            return res.status(error.statusCode).json({
                message: error.message,
                ...(error.details ? { details: error.details } : {})
            });
        }
        console.error('Schedule import error:', error);
        res.status(500).json({ message: error.message || 'Failed to import schedule JSON.' });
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
