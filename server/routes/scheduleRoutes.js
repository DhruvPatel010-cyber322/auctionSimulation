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
import { respondWithDomainError, sendErrorResponse } from '../utils/errorResponse.js';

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
        return respondWithDomainError(res, error, 'Failed to fetch schedule from DB.', {
            logLabel: '[ScheduleFetch Error]',
            domainErrorClasses: [SeasonContextError]
        });
    }
});

// GET /api/schedule/years — distinct IPL schedule years stored in DB
router.get('/years', async (req, res) => {
    try {
        const years = await getAvailableScheduleYears();
        res.json({ success: true, years });
    } catch (error) {
        return respondWithDomainError(res, error, 'Failed to fetch available schedule years.', {
            logLabel: '[ScheduleYears Error]'
        });
    }
});

// POST /api/schedule/admin/preview — Admin-only JSON schedule validation & dry-run preview
router.post('/admin/preview', scheduleJsonParser, protect, adminOnly, async (req, res) => {
    try {
        const { jsonPayload, targetYear, seasonId } = req.body || {};
        if (jsonPayload === undefined || jsonPayload === null || jsonPayload === '') {
            return sendErrorResponse(res, {
                statusCode: 400,
                code: 'SCHEDULE_PAYLOAD_REQUIRED',
                message: 'Schedule JSON payload is required.',
                fieldErrors: { jsonPayload: 'Select a valid IPL schedule JSON file.' }
            });
        }
        const result = await adminPreviewOrImportIplSchedule({
            jsonPayload,
            targetYear,
            seasonId,
            previewOnly: true
        });
        res.json(result);
    } catch (error) {
        return respondWithDomainError(res, error, 'Failed to validate schedule JSON.', {
            logLabel: '[SchedulePreview Error]',
            domainErrorClasses: [ScheduleImportError, SeasonContextError]
        });
    }
});

// POST /api/schedule/admin/import — Admin-only idempotent year-scoped IPL schedule import
router.post('/admin/import', scheduleJsonParser, protect, adminOnly, async (req, res) => {
    try {
        const { jsonPayload, targetYear, seasonId } = req.body || {};
        if (jsonPayload === undefined || jsonPayload === null || jsonPayload === '') {
            return sendErrorResponse(res, {
                statusCode: 400,
                code: 'SCHEDULE_PAYLOAD_REQUIRED',
                message: 'Schedule JSON payload is required.',
                fieldErrors: { jsonPayload: 'Select a valid IPL schedule JSON file.' }
            });
        }
        const result = await adminPreviewOrImportIplSchedule({
            jsonPayload,
            targetYear,
            seasonId,
            previewOnly: false
        });
        res.json(result);
    } catch (error) {
        return respondWithDomainError(res, error, 'Failed to import schedule JSON.', {
            logLabel: '[ScheduleImport Error]',
            domainErrorClasses: [ScheduleImportError, SeasonContextError]
        });
    }
});

// GET /api/schedule/season/:seasonId — authenticated tournament & season-scoped schedule workspace payload
router.get('/season/:seasonId', protect, async (req, res) => {
    try {
        const payload = await getSeasonScopedSchedule(req.params.seasonId, req.user);
        res.json(payload);
    } catch (error) {
        return respondWithDomainError(res, error, 'Failed to fetch season schedule from DB.', {
            logLabel: '[SeasonSchedule Error]',
            domainErrorClasses: [SeasonContextError]
        });
    }
});

// GET /api/schedule/squads — real-world cricket squads grouped by orgIPLTeam26 (never fantasy soldToTeam)
router.get('/squads', async (req, res) => {
    try {
        const grouped = await getRealWorldSquadsGrouped();
        res.json(grouped);
    } catch (error) {
        return respondWithDomainError(res, error, 'Failed to fetch squads from DB.', {
            logLabel: '[RealSquads Error]'
        });
    }
});

// GET /api/schedule/season/:seasonId/squads — authenticated season-pool real-world squads grouped by orgIPLTeam26
router.get('/season/:seasonId/squads', protect, async (req, res) => {
    try {
        const grouped = await getRealWorldSquadsGrouped({ seasonId: req.params.seasonId });
        res.json(grouped);
    } catch (error) {
        return respondWithDomainError(res, error, 'Failed to fetch season squads from DB.', {
            logLabel: '[SeasonRealSquads Error]',
            domainErrorClasses: [SeasonContextError]
        });
    }
});

export default router;
