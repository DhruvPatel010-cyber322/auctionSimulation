import express from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import { loginRateLimiter, authActionRateLimiter } from '../middleware/rateLimiters.js';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import TournamentUser from '../models/TournamentUser.js';
import Player from '../models/Player.js';
import Team from '../models/Team.js'; // Singleton Team Model
import { TEAMS, resolveTeamLogo } from '../data/teams.js'; // Static configs
import { firebaseAuth } from '../middleware/firebaseAuth.js';
import { protect } from '../middleware/auth.js';
import { getTeamScoringSummary } from '../controllers/teamController.js';
import * as teamController from '../controllers/teamController.js';
import AuctionState from '../models/AuctionState.js';
import {
    createParentTournament,
    createSeasonUnderTournament,
    deleteSeasonSafely,
    createSeasonTwoPlusTournament,
    deleteSeasonTournamentSafely,
    SeasonSeederError
} from '../services/seasonSeeder.js';
import { assertTournamentWritable, TOURNAMENT_OPERATIONS, TournamentPolicyError } from '../utils/tournamentPolicy.js';
import {
    PlayingXiError,
    savePlayingXiSelection
} from '../services/playingXiService.js';
import { AcquisitionError } from '../utils/acquisitionConfig.js';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE, SeasonContextError } from '../utils/seasonContext.js';
import retentionRtmRoutes from './retentionRtmRoutes.js';
import seasonManagementRoutes from './seasonManagementRoutes.js';
import globalPlayerRoutes from './globalPlayerRoutes.js';
import { respondWithDomainError, sendErrorResponse } from '../utils/errorResponse.js';

export function createAuthRouter({
    loginLimiter = loginRateLimiter,
    actionLimiter = authActionRateLimiter,
    firebaseAuthMiddleware = firebaseAuth
} = {}) {
const router = express.Router();

// Local Admin Middleware for routes in this file
const adminOnly = (req, res, next) => {
    if (req.user && req.user.role === 'admin') {
        next();
    } else {
        res.status(403).json({ message: 'Admin access required' });
    }
};

// 1. Firebase Login / Exchange Token
// Client sends Firebase Token in Header via middleware
// Returns Mongo User details
router.post('/login', loginLimiter, firebaseAuthMiddleware, (req, res) => {
    // Generate token equivalent to /login-local so frontend has a unified token schema
    const token = jwt.sign({
        userId: req.user._id,
        role: req.user.role,
        teamCode: req.user.teamCode || null,
        tournamentId: null,
        seasonId: null,
        sessionId: null
    }, process.env.JWT_SECRET, { expiresIn: '24h' });

    res.json({
        success: true,
        user: {
            _id: req.user._id,
            name: req.user.name,
            email: req.user.email,
            username: req.user.username,
            role: req.user.role,
            firebaseUid: req.user.firebaseUid
        },
        token
    });
});

// 1.5 Set Username
router.post('/set-username', actionLimiter, protect, async (req, res) => {
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    if (!rawUsername || rawUsername.length < 3 || rawUsername.length > 30 || !/^[a-zA-Z0-9_.]+$/.test(rawUsername)) {
        return sendErrorResponse(res, {
            statusCode: 400,
            code: 'INVALID_USERNAME',
            message: 'Username must be 3–30 characters (letters, numbers, underscores, or periods).',
            fieldErrors: {
                username: 'Use 3–30 characters with letters, numbers, underscores, or periods.'
            }
        });
    }

    try {
        const normalizedUsername = rawUsername.toLowerCase();
        // Check uniqueness
        const existing = await User.findOne({ username: normalizedUsername });
        if (existing) {
            return sendErrorResponse(res, {
                statusCode: 409,
                code: 'USERNAME_TAKEN',
                message: 'Username already taken',
                fieldErrors: { username: 'This username is already taken.' }
            });
        }

        const user = await User.findById(req.user.userId);
        if (!user) return sendErrorResponse(res, { statusCode: 404, code: 'USER_NOT_FOUND', message: 'User not found' });

        user.username = normalizedUsername;
        await user.save();

        res.json({ success: true, username: user.username });
    } catch (err) {
        if (err.code === 11000) {
            return sendErrorResponse(res, {
                statusCode: 409,
                code: 'USERNAME_TAKEN',
                message: 'Username already taken',
                fieldErrors: { username: 'This username is already taken.' }
            });
        }
        return respondWithDomainError(res, err, 'Failed to set username.', { logLabel: '[SetUsername Error]' });
    }
});

// 1.6 Set Password (also handles change password — verifies currentPassword if user already has one)
router.post('/set-password', actionLimiter, protect, async (req, res) => {
    const { password, currentPassword } = req.body || {};
    if (!password || typeof password !== 'string' || password.length < 6) {
        return sendErrorResponse(res, {
            statusCode: 400,
            code: 'INVALID_PASSWORD',
            message: 'Password must be at least 6 characters',
            fieldErrors: { password: 'Password must be at least 6 characters.' }
        });
    }

    try {
        const userId = req.user.userId;
        const dbUser = await User.findById(userId).select('+password');
        if (!dbUser) return sendErrorResponse(res, { statusCode: 404, code: 'USER_NOT_FOUND', message: 'User not found' });

        // If user already has a password, require currentPassword to verify identity
        if (dbUser.password) {
            if (!currentPassword) {
                return sendErrorResponse(res, {
                    statusCode: 400,
                    code: 'CURRENT_PASSWORD_REQUIRED',
                    message: 'Current password is required to change your password.',
                    fieldErrors: { currentPassword: 'Enter your current password.' }
                });
            }
            const isValid = await bcrypt.compare(currentPassword, dbUser.password);
            if (!isValid) {
                return sendErrorResponse(res, {
                    statusCode: 401,
                    code: 'INVALID_CURRENT_PASSWORD',
                    message: 'Current password is incorrect.',
                    fieldErrors: { currentPassword: 'Current password is incorrect.' }
                });
            }
        }

        const salt = await bcrypt.genSalt(10);
        dbUser.password = await bcrypt.hash(password, salt);
        await dbUser.save();

        res.json({ success: true, message: 'Password updated successfully' });
    } catch (err) {
        return respondWithDomainError(res, err, 'Failed to set password.', { logLabel: '[SetPassword Error]' });
    }
});

// 1.65 Profile Status — tells the client whether the user has a password set
router.get('/profile-status', protect, async (req, res) => {
    try {
        const userId = req.user.userId;
        const dbUser = await User.findById(userId).select('+password');
        if (!dbUser) return res.status(404).json({ message: 'User not found' });

        res.json({
            _id: dbUser._id,
            hasPassword: !!dbUser.password,
            username: dbUser.username || null,
            email: dbUser.email || null,
            name: dbUser.name || null,
            role: dbUser.role || 'user'
        });
    } catch (err) {
        res.status(500).json({ message: 'Failed to fetch profile status' });
    }
});

// 1.7 Local Login (Username/Password)
router.post('/login-local', loginLimiter, async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
        // Keep generic to avoid hinting which field is missing
        return res.status(400).json({ message: 'Username and password are required' });
    }

    try {
        const user = await User.findOne({
            $or: [{ username: username.toLowerCase() }, { email: username.toLowerCase() }]
        }).select('+password');

        if (!user || !user.password) {
            // Generic message to avoid revealing account state
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        const token = jwt.sign({
            userId: user._id,
            role: user.role,
            teamCode: user.teamCode || null,
            tournamentId: null,
            seasonId: null,
            sessionId: null
        }, process.env.JWT_SECRET, { expiresIn: '24h' });

        res.json({
            success: true,
            user: {
                _id: user._id,
                name: user.name,
                email: user.email,
                username: user.username,
                role: user.role,
                firebaseUid: user.firebaseUid
            },
            token
        });
    } catch (err) {
        console.error('Local Login Error:', err);
        res.status(500).json({ message: 'Server error during local login' });
    }
});

// 2. List Active Child Seasons (or Parent Tournaments with Seasons)
router.get('/tournaments', protect, async (req, res) => {
    try {
        const seasons = await Season.find({ status: { $in: ['OPEN', 'ACTIVE', 'RUNNING'] } })
            .populate('tournamentId', 'name slug logo status')
            .sort({ seasonNumber: 1, createdAt: 1 })
            .lean();

        const assignments = await TournamentUser.find({ user: req.user.userId }).lean();
        const assignedBySeason = new Map();
        for (const a of assignments) {
            const key = a.seasonId ? a.seasonId.toString() : a.tournament?.toString();
            if (key) assignedBySeason.set(key, a.teamCode);
        }

        const enrichedSeasons = seasons.map(s => {
            const teamCode = assignedBySeason.get(s._id.toString());
            const parent = s.tournamentId && typeof s.tournamentId === 'object' ? s.tournamentId : null;
            return {
                ...s,
                seasonId: s._id,
                tournamentId: parent?._id || s.tournamentId || null,
                parentTournamentName: parent?.name || null,
                name: parent?.name ? `${parent.name} — ${s.seasonName || `Season ${s.seasonNumber || 1}`}` : (s.seasonName || `Season ${s.seasonNumber || 1}`),
                season: s.seasonNumber ?? s.season ?? 1,
                isJoined: assignedBySeason.has(s._id.toString()) && teamCode !== null && teamCode !== undefined,
                assignedTeamCode: teamCode || null
            };
        });

        res.json(enrichedSeasons);
    } catch (err) {
        res.status(500).json({ message: 'Error fetching seasons' });
    }
});

// 2.2 Delete Child Season (Scoped safe deletion; Legacy Season 1 / CLOSED / ARCHIVED blocked)
router.delete(['/seasons/:id', '/tournaments/:id'], protect, async (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Access Denied: Only admins can delete seasons.' });
    }

    try {
        const result = await deleteSeasonSafely(req.params.id, req.user);
        console.log(`[System] Season ${result.seasonNumber} (${result.deletedSeasonId}) deleted safely (scoped).`);
        res.json({
            success: true,
            message: 'Season deleted safely without affecting sibling seasons or parent tournament.',
            ...result
        });
    } catch (err) {
        if (err instanceof TournamentPolicyError || err instanceof SeasonSeederError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error('Delete Season Error:', err);
        res.status(500).json({ message: 'Failed to delete season' });
    }
});

// 2.5 Create Parent Tournament
router.post('/parent-tournaments/create', protect, async (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Access Denied: Only admins can create tournaments.' });
    }
    try {
        const tournament = await createParentTournament(req.body, req.user.userId);
        return res.status(201).json({
            success: true,
            message: `Parent tournament "${tournament.name}" created successfully.`,
            tournament
        });
    } catch (err) {
        if (err instanceof SeasonSeederError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error('Create Parent Tournament Error:', err);
        return res.status(500).json({ message: 'Failed to create parent tournament' });
    }
});

// 2.6 Create Child Season inside a Parent Tournament
router.post('/parent-tournaments/:id/seasons/create', protect, async (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Access Denied: Only admins can create seasons.' });
    }
    try {
        const seasonDoc = await createSeasonUnderTournament(req.params.id, req.body, req.user.userId);
        return res.status(201).json({
            success: true,
            message: `Season ${seasonDoc.seasonNumber} created and seeded successfully.`,
            season: seasonDoc,
            tournament: seasonDoc
        });
    } catch (err) {
        if (err instanceof SeasonSeederError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error('Create Child Season Error:', err);
        return res.status(500).json({ message: 'Failed to create season' });
    }
});

// 2.7 Legacy-compatible Create Route (creates Parent if isParentOnly, Child Season if parentTournamentId passed, or Parent+Child)
router.post('/create-tournament', protect, async (req, res) => {
    const {
        name,
        seasonName,
        seasonYear,
        description,
        schedules,
        accessCode,
        selectionMode,
        season,
        seasonNumber,
        parentTournamentId,
        previousSeasonId,
        previousTournamentId,
        retentionConfig,
        auctionConfig,
        isParentOnly
    } = req.body;

    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Access Denied: Only admins can create tournaments.' });
    }

    try {
        if (isParentOnly) {
            const tournament = await createParentTournament(req.body, req.user.userId);
            return res.status(201).json({ success: true, tournament });
        }

        if (parentTournamentId) {
            const seasonDoc = await createSeasonUnderTournament(
                parentTournamentId,
                {
                    seasonNumber: seasonNumber ?? season ?? 1,
                    seasonName,
                    seasonYear,
                    description,
                    schedules,
                    accessCode,
                    selectionMode,
                    previousSeasonId: previousSeasonId || previousTournamentId,
                    retentionConfig,
                    auctionConfig
                },
                req.user.userId
            );
            return res.status(201).json({ success: true, season: seasonDoc, tournament: seasonDoc });
        }

        if (!name) {
            return res.status(400).json({ message: 'Name is required' });
        }

        const seasonDoc = await createSeasonTwoPlusTournament(
            {
                name,
                seasonNumber: seasonNumber ?? season ?? 1,
                seasonName,
                seasonYear,
                description,
                schedules,
                accessCode,
                selectionMode,
                previousSeasonId: previousSeasonId || previousTournamentId,
                retentionConfig,
                auctionConfig
            },
            req.user.userId
        );
        res.status(201).json({ success: true, season: seasonDoc, tournament: seasonDoc });
    } catch (err) {
        if (err instanceof SeasonSeederError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error(err);
        res.status(500).json({ message: 'Failed to create tournament/season' });
    }
});

// Helper: find season membership supporting migrated and legacy flat records
async function findUserSeasonAssignment(seasonId, userId) {
    let assignment = await TournamentUser.findOne({ seasonId, user: userId });
    if (!assignment) {
        assignment = await TournamentUser.findOne({
            tournament: seasonId,
            user: userId,
            $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
        });
    }
    return assignment;
}

// 3. Join Season (Check Access Code)
router.post(['/seasons/:id/join', '/tournaments/:id/join'], protect, async (req, res) => {
    const { accessCode } = req.body;
    try {
        const ctx = await getSeasonContext(req.params.id);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const parentTournamentId = ctx.parentTournamentId || seasonDoc.tournamentId || seasonDoc._id;
        const userId = req.user.userId;

        const existingAssignment = await findUserSeasonAssignment(ctx.seasonId, userId);

        const isClosedOrArchived =
            seasonDoc.status === 'CLOSED' ||
            seasonDoc.status === 'ARCHIVED' ||
            seasonDoc.seasonPhase === 'SEASON_ENDED';

        if (!existingAssignment) {
            assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.TEAM_ASSIGNMENT, {
                userRole: req.user?.role,
                adminId: req.user?.userId
            });

            if (seasonDoc.accessCode !== accessCode) {
                return res.status(403).json({ message: 'Invalid Access Code' });
            }

            await TournamentUser.create({
                tournament: parentTournamentId,
                seasonId: ctx.seasonId,
                user: userId,
                teamCode: null
            });
        } else if (!existingAssignment.seasonId) {
            existingAssignment.seasonId = ctx.seasonId;
            existingAssignment.tournament = parentTournamentId;
            await existingAssignment.save();
        }

        if (existingAssignment && existingAssignment.teamCode) {
            const teamCode = existingAssignment.teamCode;
            const dbTeam = await ctx.models.Team.findOne({ ...ctx.scopeFilter, code: teamCode.toUpperCase() });

            if (dbTeam) {
                let sessionId = dbTeam.activeSessionId || crypto.randomUUID();
                if (!isClosedOrArchived && !dbTeam.activeSessionId) {
                    dbTeam.activeSessionId = sessionId;
                    dbTeam.isLoggedIn = true;
                    dbTeam.lastLoginAt = new Date();
                    await dbTeam.save();
                }

                const userRole = req.user.role === 'admin' ? 'admin' : 'team';
                const token = jwt.sign({
                    teamCode: dbTeam.code,
                    role: userRole,
                    tournamentId: parentTournamentId,
                    seasonId: ctx.seasonId,
                    seasonNumber: ctx.seasonNumber,
                    userId: userId,
                    sessionId: sessionId,
                    readOnly: isClosedOrArchived
                }, process.env.JWT_SECRET, { expiresIn: '24h' });

                const teamConfig = TEAMS.find(t => t.id === dbTeam.code.toLowerCase()) || {};
                const userDoc = await User.findById(userId);

                return res.json({
                    success: true,
                    message: isClosedOrArchived ? 'Read-Only Historical Access Granted' : 'Access Granted (Auto-Login)',
                    autoLogin: !isClosedOrArchived,
                    isReadOnly: isClosedOrArchived,
                    token,
                    team: {
                        ...teamConfig,
                        remainingPurse: dbTeam.remainingPurse,
                        squadSize: dbTeam.squadSize,
                        overseasCount: dbTeam.overseasCount,
                        role: userRole,
                        code: dbTeam.code,
                        tournamentId: parentTournamentId,
                        seasonId: ctx.seasonId,
                        seasonNumber: ctx.seasonNumber,
                        seasonName: seasonDoc.seasonName || `Season ${ctx.seasonNumber}`,
                        parentTournamentName: ctx.parentTournament?.name || null,
                        logo: resolveTeamLogo(dbTeam.code, dbTeam.logo),
                        readOnly: isClosedOrArchived,
                        username: userDoc ? userDoc.username : null
                    }
                });
            }
        }

        res.json({ success: true, message: 'Access Granted', isReadOnly: isClosedOrArchived });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error(err);
        res.status(500).json({ message: 'Error joining season' });
    }
});

// 3.5 Admin Assign Team
router.post(['/seasons/:id/assign-team', '/tournaments/:id/assign-team'], protect, async (req, res) => {
    const { userId, teamCode } = req.body;
    const targetSeasonId = req.params.id;

    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Only admins can assign teams' });
    }

    if (!userId || !teamCode) {
        return res.status(400).json({ message: 'userId and teamCode are required.' });
    }

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const parentTournamentId = ctx.parentTournamentId || seasonDoc.tournamentId || ctx.seasonId;

        assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.TEAM_ASSIGNMENT, {
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: req.body?.adminOverride,
            reason: req.body?.reason
        });

        const normalizedCode = String(teamCode).trim().toUpperCase();
        const teamExists = await ctx.models.Team.findOne({ ...ctx.scopeFilter, code: normalizedCode }).select('_id code').lean();
        if (!teamExists) {
            return res.status(404).json({ message: `Team ${normalizedCode} does not exist in this season.` });
        }

        const existingAssignment = await findUserSeasonAssignment(ctx.seasonId, userId);
        if (existingAssignment) {
            existingAssignment.teamCode = normalizedCode;
            existingAssignment.tournament = parentTournamentId;
            existingAssignment.seasonId = ctx.seasonId;
            await existingAssignment.save();
        } else {
            await TournamentUser.create({
                tournament: parentTournamentId,
                seasonId: ctx.seasonId,
                user: userId,
                teamCode: normalizedCode
            });
        }

        if (req.io) {
            req.io.to(ctx.roomName).emit('tournament:team_assigned', {
                seasonId: String(ctx.seasonId),
                tournamentId: parentTournamentId ? String(parentTournamentId) : null,
                userId: String(userId),
                teamCode: normalizedCode
            });
        }

        res.json({ success: true, message: 'Team Assigned Successfully' });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error(err);
        if (err.code === 11000) {
            return res.status(409).json({ message: 'Team is already taken' });
        }
        res.status(500).json({ message: 'Failed to assign team' });
    }
});

// 3.8 Admin Create Tournament / Season (Backward compatible + hierarchical aware)
router.post('/tournaments/create', protect, async (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Only admins can create tournaments' });
    }

    const {
        name,
        seasonName,
        seasonYear,
        description,
        schedules,
        season,
        seasonNumber,
        parentTournamentId,
        previousSeasonId,
        previousTournamentId,
        retentionConfig,
        auctionConfig,
        selectionMode,
        accessCode,
        isParentOnly
    } = req.body;

    try {
        if (isParentOnly) {
            if (!name) return res.status(400).json({ message: 'Tournament name is required' });
            const parent = await createParentTournament(req.body, req.user.userId);
            return res.status(201).json({
                success: true,
                message: `Parent tournament "${parent.name}" created successfully`,
                tournament: parent
            });
        }

        const resolvedAccessCode = accessCode || Math.random().toString(36).substring(2, 8).toUpperCase();

        if (parentTournamentId) {
            const seasonDoc = await createSeasonUnderTournament(
                parentTournamentId,
                {
                    seasonNumber: seasonNumber ?? season ?? 1,
                    seasonName,
                    seasonYear,
                    description,
                    schedules,
                    accessCode: resolvedAccessCode,
                    selectionMode,
                    previousSeasonId: previousSeasonId || previousTournamentId,
                    retentionConfig,
                    auctionConfig
                },
                req.user.userId
            );
            return res.status(201).json({
                success: true,
                message: `Season ${seasonDoc.seasonNumber} created and seeded successfully`,
                season: seasonDoc,
                tournament: seasonDoc
            });
        }

        if (!name) return res.status(400).json({ message: 'Tournament name is required' });

        const seasonDoc = await createSeasonTwoPlusTournament(
            {
                name,
                seasonNumber: seasonNumber ?? season ?? 1,
                seasonName,
                seasonYear,
                description,
                schedules,
                accessCode: resolvedAccessCode,
                selectionMode,
                previousSeasonId: previousSeasonId || previousTournamentId,
                retentionConfig,
                auctionConfig
            },
            req.user.userId
        );
        return res.status(201).json({
            success: true,
            message: `Season ${seasonDoc.seasonNumber} tournament created and seeded successfully`,
            season: seasonDoc,
            tournament: seasonDoc
        });
    } catch (err) {
        if (err instanceof SeasonSeederError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error(err);
        res.status(500).json({ message: 'Failed to create tournament' });
    }
});

// 3.9 Admin Toggle Playing XI Lock
router.put(['/seasons/:id/lock-playing-xi', '/tournaments/:id/lock-playing-xi'], protect, async (req, res) => {
    const targetSeasonId = req.params.id;
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Only admins can toggle the Playing XI lock' });
    }

    const { isPlayingXILocked, adminOverride, reason } = req.body;

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.PLAYING_XI, {
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: Boolean(adminOverride),
            reason
        });

        const updatedSeason = await Season.findByIdAndUpdate(
            ctx.seasonId,
            { isPlayingXILocked },
            { new: true }
        );

        res.json({ success: true, message: `Playing XI is now ${isPlayingXILocked ? 'Locked' : 'Unlocked'}`, isPlayingXILocked: updatedSeason.isPlayingXILocked });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error(err);
        res.status(500).json({ message: 'Failed to toggle lock status' });
    }
});

// 3.10 Admin Toggle Captaincy Lock
router.put(['/seasons/:id/lock-captaincy', '/tournaments/:id/lock-captaincy'], protect, async (req, res) => {
    const targetSeasonId = req.params.id;
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Only admins can toggle the Captaincy lock' });
    }

    const { isCaptaincyLocked, adminOverride, reason } = req.body;

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.PLAYING_XI, {
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: Boolean(adminOverride),
            reason
        });

        const updatedSeason = await Season.findByIdAndUpdate(
            ctx.seasonId,
            { isCaptaincyLocked },
            { new: true }
        );

        res.json({ success: true, message: `Captaincy Selection is now ${isCaptaincyLocked ? 'Locked' : 'Unlocked'}`, isCaptaincyLocked: updatedSeason.isCaptaincyLocked });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error(err);
        res.status(500).json({ message: 'Failed to toggle captaincy lock status' });
    }
});

// 3.11 Admin Clear All Playing 11
router.post(['/seasons/:id/clear-all-playing11', '/tournaments/:id/clear-all-playing11'], protect, async (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ message: 'Only admins can clear all playing 11' });
    }

    try {
        const ctx = await getSeasonContext(req.params.id);
        assertTournamentWritable(ctx.seasonDoc || ctx.tournament, TOURNAMENT_OPERATIONS.PLAYING_XI, {
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: req.body?.adminOverride,
            reason: req.body?.reason
        });

        await ctx.models.Team.updateMany(ctx.scopeFilter, { $set: { playing11: [], captain: null, viceCaptain: null } });
        await ctx.models.Player.updateMany(
            ctx.scopeFilter,
            { $set: { isInPlaying11: false, isCaptain: false, isViceCaptain: false } }
        );

        res.json({ success: true, message: 'Cleared Playing XI for all teams successfully' });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("Clear All Playing XI Error:", err);
        res.status(500).json({ message: 'Failed to clear playing XI for all teams' });
    }
});

// 4. Get Teams Availability for a Season
router.get(['/seasons/:id/teams', '/tournaments/:id/teams'], protect, async (req, res) => {
    console.log(`[API] Fetching teams for season: ${req.params.id}`);
    try {
        const ctx = await getSeasonContext(req.params.id);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const seasonId = ctx.seasonId;
        const parentTournamentId = ctx.parentTournamentId || seasonDoc.tournamentId || null;

        const seasonFilter = {
            $or: [
                { seasonId },
                { tournament: seasonId, $or: [{ seasonId: { $exists: false } }, { seasonId: null }] }
            ]
        };

        const [takenAssignments, dbTeams, userAssignment] = await Promise.all([
            TournamentUser.find({
                ...seasonFilter,
                teamCode: { $ne: null }
            }).populate('user', 'username name').lean(),
            ctx.models.Team.find(ctx.scopeFilter).lean(),
            findUserSeasonAssignment(seasonId, req.user.userId)
        ]);

        const takenTeamMap = new Map();
        const takenTeamCodes = new Set();
        for (const a of takenAssignments) {
            const normCode = String(a.teamCode || '').trim().toUpperCase();
            if (!normCode) continue;
            takenTeamCodes.add(normCode);
            const ownerLabel = a.user?.username || a.user?.name || null;
            if (ownerLabel) {
                takenTeamMap.set(normCode, ownerLabel);
            }
        }
        const dbTeamsMap = new Map(dbTeams.map(t => [String(t.code || '').trim().toUpperCase(), t]));
        const knownCodes = new Set();

        const teamsWithStatus = TEAMS.map(team => {
            const upperCode = team.id.toUpperCase();
            knownCodes.add(upperCode);
            const dbTeam = dbTeamsMap.get(upperCode);
            return {
                ...team,
                code: upperCode,
                isTaken: takenTeamCodes.has(upperCode),
                ownerUsername: takenTeamMap.get(upperCode) || null,
                isMyTeam: String(userAssignment?.teamCode || '').trim().toUpperCase() === upperCode,
                logo: resolveTeamLogo(upperCode, dbTeam?.logo || team.logo),
                budget: dbTeam?.remainingPurse ?? team.budget,
                remainingPurse: dbTeam?.remainingPurse ?? null,
                squadSize: dbTeam?.squadSize ?? 0,
                overseasCount: dbTeam?.overseasCount ?? 0,
                totalSpent: dbTeam?.totalSpent ?? 0
            };
        });

        for (const dbTeam of dbTeams) {
            const upperCode = String(dbTeam.code || '').trim().toUpperCase();
            if (!upperCode || knownCodes.has(upperCode)) continue;
            teamsWithStatus.push({
                id: upperCode.toLowerCase(),
                code: upperCode,
                name: dbTeam.name || upperCode,
                primaryColor: '#1e293b',
                secondaryColor: '#0f172a',
                textColor: '#ffffff',
                isTaken: takenTeamCodes.has(upperCode),
                ownerUsername: takenTeamMap.get(upperCode) || null,
                isMyTeam: String(userAssignment?.teamCode || '').trim().toUpperCase() === upperCode,
                logo: resolveTeamLogo(upperCode, dbTeam.logo),
                budget: dbTeam.remainingPurse ?? 120,
                remainingPurse: dbTeam.remainingPurse ?? null,
                squadSize: dbTeam.squadSize ?? 0,
                overseasCount: dbTeam.overseasCount ?? 0,
                totalSpent: dbTeam.totalSpent ?? 0
            });
        }

        // If Admin, also return list of all joined users in this season (excluding sensitive credentials/tokens)
        let joinedUsers = [];
        if (req.user.role === 'admin') {
            const allParticipants = await TournamentUser.find(seasonFilter)
                .populate('user', 'name username email role createdAt')
                .lean();
            joinedUsers = allParticipants
                .filter(p => p.user)
                .map(p => ({
                    assignmentId: p._id,
                    userId: p.user._id,
                    name: p.user.name || p.user.username || 'User',
                    username: p.user.username || null,
                    email: p.user.email || null,
                    role: p.user.role || 'user',
                    userCreatedAt: p.user.createdAt || null,
                    joinedAt: p.createdAt || null,
                    updatedAt: p.updatedAt || null,
                    teamCode: p.teamCode || null
                }));
        }

        res.json({
            teams: teamsWithStatus,
            seasonId: String(seasonId),
            tournamentId: parentTournamentId ? String(parentTournamentId) : null,
            seasonNumber: ctx.seasonNumber,
            seasonName: seasonDoc.seasonName || `Season ${ctx.seasonNumber}`,
            parentTournamentName: ctx.parentTournament?.name || null,
            selectionMode: seasonDoc?.selectionMode || 'USER_CHOICE',
            joinedUsers,
            startDashboard: !!(userAssignment && userAssignment.teamCode),
            myTeamCode: userAssignment?.teamCode,
            isAdmin: req.user.role === 'admin'
        });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("[API] Error fetching season teams:", err);
        res.status(500).json({ message: 'Error fetching season teams' });
    }
});

// 5. Select Team (Scoped strictly by seasonId)
router.post(['/seasons/:id/select-team', '/tournaments/:id/select-team'], protect, async (req, res) => {
    const { teamCode } = req.body;
    const targetSeasonId = req.params.id;
    const userId = req.user.userId;

    if (!teamCode) return res.status(400).json({ message: 'Team Code Required' });

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const parentTournamentId = ctx.parentTournamentId || seasonDoc.tournamentId || ctx.seasonId;
        const upperCode = String(teamCode).trim().toUpperCase();

        const myExistingAssignment = await findUserSeasonAssignment(ctx.seasonId, userId);
        const existingMyCode = String(myExistingAssignment?.teamCode || '').trim().toUpperCase();
        const isReturningToOwnTeam = Boolean(existingMyCode && existingMyCode === upperCode);

        if (!isReturningToOwnTeam) {
            assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.TEAM_ASSIGNMENT, {
                userRole: req.user?.role,
                adminId: req.user?.userId,
                adminOverride: req.body?.adminOverride,
                reason: req.body?.reason
            });
        }

        // Check Selection Mode
        if (seasonDoc.selectionMode === 'ADMIN_ASSIGN' && req.user.role !== 'admin') {
            if (!existingMyCode) {
                return res.status(403).json({ message: 'Team selection is locked. Please wait for Admin assignment.' });
            }
            if (existingMyCode !== upperCode) {
                return res.status(403).json({ message: 'You are assigned to a different team.' });
            }
        }

        // A. Check if Team is Taken in THIS Season
        const existingAssignment = await TournamentUser.findOne({
            $or: [
                { seasonId: ctx.seasonId, teamCode: upperCode },
                { tournament: ctx.seasonId, teamCode: upperCode, $or: [{ seasonId: { $exists: false } }, { seasonId: null }] }
            ]
        });

        if (existingAssignment) {
            if (existingAssignment.user.toString() === userId.toString()) {
                if (!existingAssignment.seasonId) {
                    existingAssignment.seasonId = ctx.seasonId;
                    existingAssignment.tournament = parentTournamentId;
                    await existingAssignment.save();
                }
            } else {
                return res.status(409).json({ message: `Team ${upperCode} is already taken by another user in this season.` });
            }
        } else {
            // B. Check if User already has a different team in THIS Season
            if (myExistingAssignment && myExistingAssignment.teamCode !== null) {
                return res.status(400).json({ message: 'You have already selected a team in this season.' });
            }

            // C. Create or update Assignment
            await TournamentUser.findOneAndUpdate(
                { seasonId: ctx.seasonId, user: userId },
                {
                    $set: {
                        teamCode: upperCode,
                        tournament: parentTournamentId,
                        seasonId: ctx.seasonId
                    }
                },
                { upsert: true, new: true, setDefaultsOnInsert: true }
            );
        }

        // 1. Fetch Scoped Team (Team for legacy IPL Season 1, SeasonTeam for isolated Seasons)
        const dbTeam = await ctx.models.Team.findOne({ ...ctx.scopeFilter, code: upperCode });
        if (!dbTeam) return res.status(500).json({ message: 'System Error: Team config missing.' });

        const sessionId = crypto.randomUUID();
        dbTeam.activeSessionId = sessionId;
        dbTeam.isLoggedIn = true;
        dbTeam.lastLoginAt = new Date();
        await dbTeam.save();

        const userRole = req.user.role === 'admin' ? 'admin' : 'team';
        const userDoc = await User.findById(userId);

        const token = jwt.sign({
            teamCode: dbTeam.code,
            role: userRole,
            tournamentId: parentTournamentId,
            seasonId: ctx.seasonId,
            seasonNumber: ctx.seasonNumber,
            userId: userId,
            sessionId: sessionId,
            firebaseUid: userDoc?.firebaseUid || null
        }, process.env.JWT_SECRET, { expiresIn: '24h' });

        const teamConfig = TEAMS.find(t => t.id === dbTeam.code.toLowerCase()) || {};

        // Emit Real-time Event strictly scoped to this season room
        if (req.io) {
            req.io.to(ctx.roomName).emit('tournament:team_taken', {
                seasonId: String(ctx.seasonId),
                tournamentId: parentTournamentId ? String(parentTournamentId) : null,
                teamCode: dbTeam.code,
                ownerUsername: userDoc ? userDoc.username : null,
                userId: userId
            });
        }

        res.json({
            success: true,
            token,
            team: {
                ...teamConfig,
                remainingPurse: dbTeam.remainingPurse,
                squadSize: dbTeam.squadSize,
                overseasCount: dbTeam.overseasCount,
                role: userRole,
                code: dbTeam.code,
                tournamentId: parentTournamentId,
                seasonId: ctx.seasonId,
                seasonNumber: ctx.seasonNumber,
                seasonName: seasonDoc.seasonName || `Season ${ctx.seasonNumber}`,
                parentTournamentName: ctx.parentTournament?.name || null,
                logo: resolveTeamLogo(dbTeam.code, dbTeam.logo),
                username: userDoc ? userDoc.username : null
            }
        });

    } catch (err) {
        return respondWithDomainError(res, err, 'Failed to select team.', {
            logLabel: '[SelectTeam Error]',
            domainErrorClasses: [SeasonContextError, TournamentPolicyError]
        });
    }
});

// 5.5 Unassign Team (Admin Only — supports standard app JWT via protect)
router.post(['/seasons/:id/unassign-team', '/tournaments/:id/unassign-team'], protect, adminOnly, async (req, res) => {
    const targetSeasonId = req.params.id;
    const { assignmentId, userId } = req.body;

    if (!userId && !assignmentId) return res.status(400).json({ message: 'User ID or Assignment ID is required' });

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.TEAM_ASSIGNMENT, {
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: req.body?.adminOverride,
            reason: req.body?.reason
        });

        console.log(`[API] Unassigning team. Season: ${ctx.seasonId}, AssignmentId: ${assignmentId}, UserId: ${userId}`);

        const seasonScopeOr = [
            { seasonId: ctx.seasonId },
            { tournament: ctx.seasonId, $or: [{ seasonId: { $exists: false } }, { seasonId: null }] }
        ];
        const query = assignmentId
            ? { _id: assignmentId, $or: seasonScopeOr }
            : { user: userId, $or: seasonScopeOr };

        const assignment = await TournamentUser.findOneAndUpdate(
            query,
            { $set: { teamCode: null } },
            { new: true }
        );

        if (!assignment) {
            console.error(`[API] Unassign Failed: Document not found for query`, query);
            return res.status(404).json({ message: 'User assignment not found in this season.' });
        }

        if (req.io) {
            req.io.to(ctx.roomName).emit('tournament:team_freed', {
                seasonId: String(ctx.seasonId),
                tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
                userId: userId
            });
        }

        res.json({ success: true, message: 'User unassigned successfully' });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("[API] Error unassigning team:", err);
        res.status(500).json({ message: 'Failed to unassign team' });
    }
});

// 5.5 Watch Auction (Spectator Mode)
router.post(['/seasons/:id/watch', '/tournaments/:id/watch'], protect, async (req, res) => {
    const targetSeasonId = req.params.id;
    const userId = req.user.userId || null;

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const parentTournamentId = ctx.parentTournamentId || seasonDoc.tournamentId || ctx.seasonId;

        assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.READ, {
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: req.body?.adminOverride,
            reason: req.body?.reason
        });

        const sessionId = crypto.randomUUID();
        const token = jwt.sign({
            teamCode: 'spectator',
            role: 'spectator',
            tournamentId: parentTournamentId,
            seasonId: ctx.seasonId,
            seasonNumber: ctx.seasonNumber,
            userId: userId,
            sessionId: sessionId
        }, process.env.JWT_SECRET, { expiresIn: '24h' });

        const spectatorUserDoc = userId ? await User.findById(userId) : null;

        res.json({
            success: true,
            token,
            team: {
                name: 'Spectator',
                role: 'spectator',
                code: 'spectator',
                tournamentId: parentTournamentId,
                seasonId: ctx.seasonId,
                seasonNumber: ctx.seasonNumber,
                seasonName: seasonDoc.seasonName || `Season ${ctx.seasonNumber}`,
                parentTournamentName: ctx.parentTournament?.name || null,
                remainingPurse: 0,
                squadSize: 0,
                overseasCount: 0,
                username: spectatorUserDoc ? spectatorUserDoc.username : null
            }
        });

    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("Watch Auction Error:", err);
        res.status(500).json({ message: 'Failed to enter spectator mode' });
    }
});

// 6. Admin Login (Exchange Token for Admin Scope JWT)
router.post('/admin/login', actionLimiter, protect, async (req, res) => {
    try {
        if (req.user.role !== 'admin') {
            return res.status(403).json({ message: 'Access Denied: Admin role required.' });
        }

        const sessionId = crypto.randomUUID();
        const token = jwt.sign({
            teamCode: 'admin',
            role: 'admin',
            tournamentId: null,
            seasonId: null,
            sessionId,
            userId: req.user.userId,
            firebaseUid: req.user.firebaseUid || null
        }, process.env.JWT_SECRET, { expiresIn: '24h' });

        const dbUser = await User.findById(req.user.userId).select('_id name email username firebaseUid');

        res.json({
            success: true,
            token,
            user: {
                _id: dbUser?._id || req.user.userId || null,
                name: dbUser?.name || req.user.name || 'Administrator',
                email: dbUser?.email || req.user.email || null,
                username: dbUser?.username || req.user.username || 'admin',
                firebaseUid: dbUser?.firebaseUid || req.user.firebaseUid || null,
                role: 'admin'
            }
        });
    } catch (err) {
        return respondWithDomainError(res, err, 'Admin login failed.', {
            logLabel: '[AdminLogin Error]'
        });
    }
});

// 7. Save Playing XI
// Helper: Validate Batting Position
const validateBattingPositionRules = (player, position) => {
    // If group is null, allow (per requirements)
    if (!player.battingPositionGroup) return { valid: true };

    const group = player.battingPositionGroup;
    let validGroups = [];
    let reqName = "";

    if (position >= 1 && position <= 2) {
        validGroups = [1];
        reqName = "Opener";
    } else if (position >= 3 && position <= 8) {
        validGroups = [2, 3, 4];
        reqName = "Middle Order, Lower Middle, or Tail";
    } else if (position >= 9 && position <= 11) {
        validGroups = [4];
        reqName = "Tail";
    }

    if (validGroups.length > 0 && !validGroups.includes(group)) {
        const groupName = group === 1 ? "Opener" : group === 2 ? "Middle Order" : group === 3 ? "Lower Middle" : "Tail";
        return {
            valid: false,
            message: `Player ${player.name} (${groupName}) cannot bat at position ${position} (${reqName} required)`
        };
    }
    return { valid: true };
};

// 7. Save Playing XI
router.post(['/seasons/:id/playing11', '/tournaments/:id/playing11'], protect, async (req, res) => {
    try {
        const result = await savePlayingXiSelection({
            seasonId: req.params.id,
            userId: req.user?.userId,
            userRole: req.user?.role,
            body: req.body
        });
        res.json(result);
    } catch (err) {
        if (
            err instanceof PlayingXiError ||
            err instanceof AcquisitionError ||
            err instanceof SeasonContextError ||
            err instanceof TournamentPolicyError
        ) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error('Save Playing XI Error:', err);
        res.status(500).json({ message: 'Failed to save Playing XI' });
    }
});

// 8. Get Playing XI (or Squad with status)
router.get(['/seasons/:id/my-squad', '/tournaments/:id/my-squad'], protect, async (req, res) => {
    const targetSeasonId = req.params.id;
    const userId = req.user.userId;

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const userAssignment = await findUserSeasonAssignment(ctx.seasonId, userId);
        if (!userAssignment || !userAssignment.teamCode) {
            return res.status(403).json({ message: 'No team assigned.' });
        }

        const teamQuery = ctx.models.Team.findOne({ ...ctx.scopeFilter, code: userAssignment.teamCode });
        const team = ctx.isSeasonOne
            ? await teamQuery.populate('playersBought').populate('playing11')
            : await teamQuery
                .populate({ path: 'playersBought', populate: SEASON_PLAYER_POPULATE })
                .populate({ path: 'playing11', populate: SEASON_PLAYER_POPULATE });

        if (!team) return res.status(404).json({ message: 'Team not found.' });

        const hydratedPlayers = (team.playersBought || []).map(hydrateSeasonPlayer);
        const hydratedPlaying11 = (team.playing11 || []).map(hydrateSeasonPlayer);
        const scoringSummary = await getTeamScoringSummary(team, seasonDoc, ctx);
        const seasonStatus = seasonDoc?.status || 'ACTIVE';
        const seasonPhase = seasonDoc?.seasonPhase || 'NOT_STARTED';
        const isReadOnly =
            seasonStatus === 'CLOSED' ||
            seasonStatus === 'ARCHIVED' ||
            seasonPhase === 'SEASON_ENDED';

        res.json({
            success: true,
            seasonId: String(ctx.seasonId),
            tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
            tournamentName: ctx.parentTournament?.name || null,
            seasonName: seasonDoc?.seasonName || `Season ${ctx.season}`,
            season: ctx.season,
            status: seasonStatus,
            seasonPhase,
            isReadOnly,
            isPlayingXILocked: Boolean(seasonDoc?.isPlayingXILocked),
            isCaptaincyLocked: Boolean(seasonDoc?.isCaptaincyLocked),
            players: hydratedPlayers,
            playing11: hydratedPlaying11,
            captain: team.captain,
            viceCaptain: team.viceCaptain,
            teamCode: team.code,
            lineupReviewRequired: Boolean(team.lineupReviewRequired),
            lineupReviewReason: team.lineupReviewReason || null,
            captainReassignmentRequired: Boolean(team.captainReassignmentRequired),
            viceCaptainReassignmentRequired: Boolean(team.viceCaptainReassignmentRequired),
            replacementHistory: scoringSummary?.replacementHistory || [],
            scoring: scoringSummary
        });

    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("Get My Squad Error:", err);
        res.status(500).json({ message: 'Failed to fetch squad' });
    }
});

// 9. Public Squad View (For "View Other Team")
router.get(['/seasons/:id/teams/:teamCode/squad', '/tournaments/:id/teams/:teamCode/squad'], protect, async (req, res) => {
    const { teamCode, id: targetSeasonId } = req.params;

    try {
        const ctx = await getSeasonContext(targetSeasonId);
        const seasonDoc = ctx.seasonDoc || ctx.tournament;
        const teamQuery = ctx.models.Team.findOne({ ...ctx.scopeFilter, code: teamCode.toUpperCase() });
        const team = ctx.isSeasonOne
            ? await teamQuery.populate('playersBought').populate('playing11')
            : await teamQuery
                .populate({ path: 'playersBought', populate: SEASON_PLAYER_POPULATE })
                .populate({ path: 'playing11', populate: SEASON_PLAYER_POPULATE });

        if (!team) return res.status(404).json({ message: 'Team not found.' });

        const hydratedPlayers = (team.playersBought || []).map(hydrateSeasonPlayer);
        const hydratedPlaying11 = (team.playing11 || []).map(hydrateSeasonPlayer);
        const scoringSummary = await getTeamScoringSummary(team, seasonDoc, ctx);
        const seasonStatus = seasonDoc?.status || 'ACTIVE';
        const seasonPhase = seasonDoc?.seasonPhase || 'NOT_STARTED';
        const isReadOnly =
            seasonStatus === 'CLOSED' ||
            seasonStatus === 'ARCHIVED' ||
            seasonPhase === 'SEASON_ENDED';

        res.json({
            success: true,
            seasonId: String(ctx.seasonId),
            tournamentId: ctx.parentTournamentId ? String(ctx.parentTournamentId) : null,
            tournamentName: ctx.parentTournament?.name || null,
            seasonName: seasonDoc?.seasonName || `Season ${ctx.season}`,
            season: ctx.season,
            status: seasonStatus,
            seasonPhase,
            isReadOnly,
            players: hydratedPlayers,
            playing11: hydratedPlaying11,
            captain: team.captain,
            viceCaptain: team.viceCaptain,
            teamCode: team.code,
            isPlayingXILocked: Boolean(seasonDoc?.isPlayingXILocked),
            isCaptaincyLocked: Boolean(seasonDoc?.isCaptaincyLocked),
            lineupReviewRequired: Boolean(team.lineupReviewRequired),
            lineupReviewReason: team.lineupReviewReason || null,
            captainReassignmentRequired: Boolean(team.captainReassignmentRequired),
            viceCaptainReassignmentRequired: Boolean(team.viceCaptainReassignmentRequired),
            replacementHistory: scoringSummary?.replacementHistory || [],
            scoring: scoringSummary
        });
    } catch (err) {
        if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
            return res.status(err.statusCode).json({ message: err.message });
        }
        console.error("Get Team Squad Error:", err);
        res.status(500).json({ message: 'Failed to fetch team squad' });
    }
});

// 10. Points Table
router.get(['/seasons/:id/points-table', '/tournaments/:id/points-table'], protect, teamController.getPointsTable);

// 11. Season 2+ Retention & RTM Routes
router.use('/', retentionRtmRoutes);

// 12. Multi-Season Lifecycle, Match Status & User Season Management Routes
router.use('/', seasonManagementRoutes);

// 13. Global Player Master & Season Player Pool Routes
router.use('/', globalPlayerRoutes);

return router;
}

export default createAuthRouter();
