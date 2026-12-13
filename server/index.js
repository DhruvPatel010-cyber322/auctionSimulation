import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import connectDB from './config/db.js';
import Team from './models/Team.js';
import Player from './models/Player.js';
// activeSessions removed in favor of strict DB session management
import { TEAMS, resolveTeamLogo } from './data/teams.js';
import { setupSocket, startAuctionCheckLoop, stopAuctionCheckLoop } from './socketHandler.js';
import * as auctionController from './controllers/auctionController.js';
import { restoreAuctionTimers } from './services/auctionTimerRecovery.js';
import User from './models/User.js';
import mongoose from 'mongoose';

// Multi-season & legacy auction timer restoration on startup
const restoreAuctionTimer = () => restoreAuctionTimers();
import firebaseAdmin from './config/firebaseAdmin.js';
import authRoutes from './routes/authRoutes.js';
import Season from './models/Season.js';
import TournamentUser from './models/TournamentUser.js';
import tradeRoutes from './routes/tradeRoutes.js';
import scheduleRoutes from './routes/scheduleRoutes.js';
import { connectDream11DB, closeDream11DB } from './config/dream11Db.js';
import { bootstrapDream11Data } from './services/dream11Bootstrap.js';
import fantasyRoutes from './routes/fantasyRoutes.js';
import { startLivePointsSync, stopAllPolling } from './services/livePointsSync.js';
import { createGracefulShutdown } from './utils/gracefulShutdown.js';
import { protect, adminOnly } from './middleware/auth.js';
import { startNewWeek, finalizeWeek, recoverIncompleteWeekFinalizations } from './utils/weekManager.js';
import { hydrateSeasonPlayer, SEASON_PLAYER_POPULATE, resolveControllerContext, SeasonContextError } from './utils/seasonContext.js';
import { TOURNAMENT_OPERATIONS, TournamentPolicyError } from './utils/tournamentPolicy.js';
import { loginRateLimiter } from './middleware/rateLimiters.js';
dotenv.config();

// Connect to Database
connectDB();
connectDream11DB().then(bootstrapDream11Data).catch(console.error);

// Start live fantasy points sync (polls external API every 5 min during today's match)
startLivePointsSync().catch(err => console.error('[LiveSync] Startup error:', err.message));

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// Setup Socket
setupSocket(io);
// Start Timer Loop
startAuctionCheckLoop();

app.use(cors());
app.use(express.json());
if (process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
} else if (Number(process.env.TRUST_PROXY) > 0) {
  app.set('trust proxy', Number(process.env.TRUST_PROXY));
}

// Attach IO to request for Routes
app.use((req, res, next) => {
  req.io = io;
  next();
});

// Auth Middleware - now imported from ./middleware/auth.js

// --- AUTH API ---
app.post('/api/auth/login', loginRateLimiter, async (req, res) => {
  const { teamCode, password } = req.body;

  // Normalize ID (lowercase for config lookup, but check DB carefully)
  const id = teamCode ? teamCode.toLowerCase() : req.body.teamId?.toLowerCase();

  // --- FIREBASE VERIFICATION START ---
  // Bypass for admin username to preserve existing admin login behavior perfectly
  const adminUsername = process.env.ADMIN_USERNAME || 'admin';

  if (id !== adminUsername.toLowerCase()) {
    const { firebaseToken } = req.body;
    if (!firebaseToken) {
      console.warn(`[Auth] Login blocked: Missing Firebase Token for team ${id}`);
      return res.status(401).json({ message: 'Email verification required. Please login via Email first.' });
    }
    try {
      await firebaseAdmin.auth().verifyIdToken(firebaseToken);
      // Token is valid, proceed
    } catch (fbError) {
      console.error(`[Auth] Firebase Token Verification Failed for team ${id}:`, fbError.message);
      return res.status(401).json({ message: 'Invalid or expired email session. Please login via Email again.' });
    }
  }
  // --- FIREBASE VERIFICATION END ---

  try {
    // Admin Login (no session restriction for admin)
    if (id === adminUsername.toLowerCase() && password === process.env.ADMIN_PASSWORD) {
      const sessionId = crypto.randomUUID();
      const token = jwt.sign({ teamCode: 'admin', role: 'admin', sessionId }, process.env.JWT_SECRET, { expiresIn: '12h' });
      return res.json({
        success: true,
        token,
        team: { code: 'admin', name: 'Administrator', role: 'admin' }
      });
    }

    // Team Login
    // 1. Check Config (Static Data)
    const teamConfig = TEAMS.find(t => t.id === id);
    if (!teamConfig) {
      return res.status(404).json({ message: 'Team not found in configuration' });
    }

    // 2. Check Password
    if (teamConfig.password !== password) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    // 3. Fetch DB State (Case Insensitive Query for Safety)
    const dbTeam = await Team.findOne({ code: id.toUpperCase() });

    if (!dbTeam) {
      return res.status(500).json({ message: 'Team data missing in database. Please contact admin.' });
    }

    // 4. Check if team is already logged in (DB is source of truth)
    if (dbTeam.isLoggedIn && dbTeam.activeSessionId) {
      return res.status(409).json({
        success: false,
        message: 'Team is already logged in on another tab or device. Please logout from the other session first.'
      });
    }

    // 5. Generate unique sessionId and update DB
    const sessionId = crypto.randomUUID();
    dbTeam.isLoggedIn = true;
    dbTeam.activeSessionId = sessionId;
    dbTeam.lastLoginAt = new Date();
    await dbTeam.save();

    // 6. Generate Token with sessionId
    // STRICT FIX: Payload contains ONLY teamCode and sessionId (plus role for middleware)
    const token = jwt.sign({
      teamCode: dbTeam.code, // Ensure we use DB code (should be uppercase)
      role: 'team',
      sessionId,
      userId: null,
      tournamentId: null
    }, process.env.JWT_SECRET, { expiresIn: '5d' });

    res.json({
      success: true,
      token,
      team: {
        ...teamConfig,
        remainingPurse: dbTeam.remainingPurse,
        squadSize: dbTeam.squadSize,
        overseasCount: dbTeam.overseasCount,
        role: 'team',
        logo: dbTeam.logo
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server Error' });
  }
});

// Legacy /api/login for backward compat during refactor (optional, but requested /api/auth/login)
app.post('/api/login', (req, res) => {
  res.redirect(307, '/api/auth/login');
});

app.post('/api/logout', protect, async (req, res) => {
  try {
    const requestedTeamId = req.body.teamId;
    const authTeamCode = req.user.teamCode;
    const authRole = req.user.role;

    // Determine target team to logout
    let targetTeamCode = authTeamCode;

    // If admin is requesting logout of a specific team
    if (authRole === 'admin' && requestedTeamId) {
      targetTeamCode = requestedTeamId;
    } else if (requestedTeamId && requestedTeamId.toUpperCase() !== authTeamCode.toUpperCase()) {
      // If regular user tries to logout someone else
      return res.status(403).json({ message: 'Unauthorized to logout this team' });
    }

    if (targetTeamCode) {
      // Clear DB session
      await Team.findOneAndUpdate(
        { code: targetTeamCode.toUpperCase() },
        {
          isLoggedIn: false,
          activeSessionId: null
        }
      );

      res.json({ success: true, message: 'Logged out successfully' });
    } else {
      res.status(400).json({ message: 'Team ID required' });
    }
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ message: 'Logout failed' });
  }
});


// --- PUBLIC TEAMS LIST (for unauthenticated login team selector) ---
app.get('/api/teams/public', async (req, res) => {
  try {
    let logoByCode = new Map();
    try {
      const dbTeams = await Team.find({}).select('code logo').lean();
      logoByCode = new Map(dbTeams.map(t => [String(t.code || '').toUpperCase(), t.logo || null]));
    } catch (dbErr) {
      console.warn('[Teams Public] Falling back to static team configs:', dbErr.message);
    }

    const publicTeams = TEAMS.map(t => {
      const code = String(t.id || '').toUpperCase();
      return {
        id: t.id,
        code,
        name: t.name,
        primaryColor: t.primaryColor,
        secondaryColor: t.secondaryColor,
        textColor: t.textColor,
        logo: resolveTeamLogo(code, logoByCode.get(code) || t.logo)
      };
    });

    res.json(publicTeams);
  } catch (err) {
    console.error('[Teams Public] Error:', err);
    res.status(500).json({ message: 'Failed to load public teams list' });
  }
});

// --- TEAMS API (Smart V2 Compatible) ---
app.get('/api/teams', protect, async (req, res) => {
  try {
    const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
    const { Team: TeamModel } = ctx.models;

    const baseQuery = TeamModel.find(ctx.scopeFilter)
      .select('code name remainingPurse squadSize overseasCount totalSpent isActive playersBought logo');
    const populatedTeamsQuery = ctx.isSeasonOne
      ? baseQuery.populate('playersBought')
      : baseQuery.populate({ path: 'playersBought', populate: SEASON_PLAYER_POPULATE });

    const fetchOwnerMap = async () => {
      const map = new Map();
      try {
        const targetSeason = ctx.seasonDoc || ctx.tournament || await Season.findOne({ isDefaultLegacy: true }).sort({ createdAt: -1 }).lean();
        if (targetSeason) {
          const assignments = await TournamentUser.find({
            $or: [
              { seasonId: targetSeason._id, teamCode: { $ne: null } },
              { tournament: targetSeason._id, teamCode: { $ne: null }, $or: [{ seasonId: { $exists: false } }, { seasonId: null }] }
            ]
          }).select('teamCode user').populate('user', 'username name').lean();
          assignments.forEach(a => {
            const normCode = String(a.teamCode || '').trim().toUpperCase();
            const ownerLabel = a.user?.username || a.user?.name || null;
            if (normCode && ownerLabel) {
              map.set(normCode, ownerLabel);
            }
          });
        }
      } catch (e) {
        console.warn("Failed to fetch season owners for public view", e);
      }
      return map;
    };

    const [teams, ownerMap] = await Promise.all([
      typeof populatedTeamsQuery.lean === 'function' ? populatedTeamsQuery.lean() : populatedTeamsQuery,
      fetchOwnerMap()
    ]);

    const response = teams.map(t => {
      const upperCode = String(t.code || '').trim().toUpperCase();
      const config = TEAMS.find(c => c.id === upperCode.toLowerCase()) || {};
      const owner = ownerMap.get(upperCode);
      const teamObj = t.toObject ? t.toObject() : { ...t };
      if (!ctx.isSeasonOne && Array.isArray(teamObj.playersBought)) {
        teamObj.playersBought = teamObj.playersBought.map(hydrateSeasonPlayer);
      }

      return {
        ...teamObj,
        ...config,
        id: t.code,
        code: upperCode || t.code,
        logo: resolveTeamLogo(upperCode, t.logo || config.logo),
        budget: t.remainingPurse,
        ownerUsername: owner || null
      };
    });
    res.json(response);
  } catch (err) {
    if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    console.error(err);
    res.status(500).json({ message: 'Server Error' });
  }
});

// --- PLAYERS API ---
app.get('/api/players', protect, async (req, res) => {
  try {
    const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
    const { Player: PlayerModel } = ctx.models;
    const { status, team } = req.query;
    const query = { ...ctx.scopeFilter };
    if (status) query.status = status;
    if (team) query.soldToTeam = team;

    const rawPlayersQuery = ctx.isSeasonOne
      ? PlayerModel.find(query)
      : PlayerModel.find(query).populate(SEASON_PLAYER_POPULATE);
    const docs = typeof rawPlayersQuery.lean === 'function' ? await rawPlayersQuery.lean() : await rawPlayersQuery;
    const players = ctx.isSeasonOne ? docs : docs.map(hydrateSeasonPlayer);
    res.json(players);
  } catch (err) {
    if (err instanceof SeasonContextError || err instanceof TournamentPolicyError) {
      return res.status(err.statusCode).json({ message: err.message });
    }
    res.status(500).json({ message: 'Server Error' });
  }
});

// --- AUCTION API ---
app.get('/api/auction/status', protect, auctionController.getAuctionStatus);
app.post('/api/auction/start', protect, adminOnly, auctionController.startAuction);
app.post('/api/auction/set/start', protect, adminOnly, auctionController.startSet);
app.post('/api/auction/mode', protect, adminOnly, auctionController.setMode);
app.post('/api/auction/set/stop', protect, adminOnly, auctionController.stopAutoSet);
app.post('/api/auction/bid', protect, auctionController.placeBid);
app.post('/api/auction/end', protect, adminOnly, auctionController.endTurn);
app.post('/api/auction/next', protect, adminOnly, auctionController.nextPlayer);
app.post('/api/auction/timer', protect, adminOnly, auctionController.resetTimer);
app.post('/api/auction/requeue', protect, adminOnly, auctionController.requeueUnsoldPlayer);

// --- ADMIN WEEK MANAGEMENT ---
app.post('/api/admin/start-week', protect, adminOnly, async (req, res) => {
    try {
        const { tournamentId, seasonId, adminOverride, reason } = req.body;
        const result = await startNewWeek(seasonId || tournamentId, {
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: Boolean(adminOverride),
            reason
        });
        res.json({ success: true, message: `Week ${result.week} started and Playing 11 locked.`, ...result });
    } catch (error) {
        if (error instanceof SeasonContextError || error instanceof TournamentPolicyError) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        console.error("Start Week Error:", error);
        res.status(500).json({ message: error.message || 'Failed to start week' });
    }
});

app.post('/api/admin/finalize-week', protect, adminOnly, async (req, res) => {
    try {
        const { tournamentId, seasonId, skipAudit, adminOverride, reason } = req.body;
        const result = await finalizeWeek(seasonId || tournamentId, {
            skipAudit: Boolean(skipAudit),
            userRole: req.user?.role,
            adminId: req.user?.userId,
            adminOverride: Boolean(adminOverride),
            reason
        });
        const message = result.auditStatus === 'FALLBACK_SAVED_DATA'
            ? `Week ${result.finalizedWeek} finalized using previously saved match data (external audit failed).`
            : `Week ${result.finalizedWeek} finalized successfully.`;
        res.json({ success: true, message, ...result });
    } catch (error) {
        if (error instanceof SeasonContextError || error instanceof TournamentPolicyError) {
            return res.status(error.statusCode).json({ message: error.message });
        }
        console.error("Finalize Week Error:", error);
        res.status(500).json({ message: error.message || 'Failed to finalize week' });
    }
});

// --- V2 AUTH ROUTES (Refactor) ---
app.use('/api/v2/auth', authRoutes);

// --- TRADE ROUTES ---
app.use('/api/trades', protect, tradeRoutes);

app.use('/api/schedule', scheduleRoutes);

// --- FANTASY MODULE ---
app.use('/api/fantasy', fantasyRoutes);

// Basic Route
app.get('/', (req, res) => {
  res.send('Auction Server is Running with DB & Auth');
});

const PORT = process.env.PORT || 5000;


// Graceful shutdown lifecycle (prevents corrupt transactions & orphaned timers)
const shutdownServer = createGracefulShutdown({
  stopAuctionCheckLoop,
  stopAllLivePointsSync: stopAllPolling,
  io,
  httpServer,
  disconnectMainDb: () => mongoose.disconnect(),
  closeDream11Db: closeDream11DB,
  exitFn: (code) => process.exit(code)
});

process.once('SIGINT', () => { shutdownServer('SIGINT'); });
process.once('SIGTERM', () => { shutdownServer('SIGTERM'); });

// Run Timer Restoration & Recover any incomplete weekly scoring sync on startup
Promise.all([
  restoreAuctionTimer(),
  recoverIncompleteWeekFinalizations().catch(err => console.error('[WeekRecovery] Startup error:', err.message))
]).then(() => {
  httpServer.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
});
