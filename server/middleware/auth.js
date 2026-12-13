import jwt from 'jsonwebtoken';
import Team from '../models/Team.js';
import { sendErrorResponse } from '../utils/errorResponse.js';

export const protect = async (req, res, next) => {
  let token;
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    try {
      token = req.headers.authorization.split(' ')[1];

      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      // --- Admin and Spectator: bypass session validation ---
      if (decoded.role === 'admin' || decoded.role === 'spectator') {
        req.user = {
          userId: decoded.userId || null,
          role: decoded.role,
          teamCode: decoded.teamCode || null,
          tournamentId: decoded.tournamentId || null,
          seasonId: decoded.seasonId || null,
          seasonNumber: decoded.seasonNumber ?? null,
          sessionId: decoded.sessionId || null,
          firebaseUid: decoded.firebaseUid || null
        };
        console.log('[Protect] REQ.USER (admin/spectator):', req.user);
        return next();
      }

      // Reject obsolete password-based legacy team tokens that lack an authenticated userId
      if (!decoded.userId) {
        return sendErrorResponse(res, {
          statusCode: 401,
          code: 'LEGACY_TOKEN_RETIRED',
          message: 'Legacy team-password sessions are no longer supported. Please sign in with your account.',
          extra: { forceLogout: true }
        });
      }

      // --- teamCode check ---
      const teamCode = decoded.teamCode || null;

      // No teamCode yet (pre-team-selection state)
      if (!teamCode) {
        req.user = {
          userId: decoded.userId || null,
          role: decoded.role,
          teamCode: null,
          tournamentId: decoded.tournamentId || null,
          seasonId: decoded.seasonId || null,
          seasonNumber: decoded.seasonNumber ?? null,
          sessionId: decoded.sessionId || null,
          firebaseUid: decoded.firebaseUid || null
        };
        console.log('[Protect] REQ.USER (no team):', req.user);
        return next();
      }

      const normalizedCode = teamCode.toUpperCase();

      // Multi-Tournament / Multi-Season flow: seasonId or tournamentId in JWT means session is scoped — skip legacy sessionId & legacy IPL Team lookup
      if (decoded.seasonId || decoded.tournamentId) {
        req.user = {
          userId: decoded.userId || null,
          role: decoded.role,
          teamCode: normalizedCode,
          tournamentId: decoded.tournamentId || null,
          seasonId: decoded.seasonId || null,
          seasonNumber: decoded.seasonNumber ?? null,
          sessionId: decoded.sessionId || null,
          firebaseUid: decoded.firebaseUid || null
        };
        console.log('[Protect] REQ.USER (season/tournament):', req.user);
        return next();
      }

      const team = await Team.findOne({ code: normalizedCode });

      if (!team) {
        console.error(`[Protect] Team not found for code: ${normalizedCode}`);
        return sendErrorResponse(res, {
          statusCode: 401,
          code: 'TEAM_NOT_FOUND',
          message: 'Team not found',
          extra: { forceLogout: true }
        });
      }

      // Legacy: validate sessionId against DB
      if (team.activeSessionId !== decoded.sessionId) {
        return sendErrorResponse(res, {
          statusCode: 401,
          code: 'SESSION_SUPERSEDED',
          message: 'Session invalid. You have been logged out from another location.',
          extra: { forceLogout: true }
        });
      }

      req.user = {
        userId: decoded.userId || null,
        role: decoded.role,
        teamCode: normalizedCode,
        tournamentId: decoded.tournamentId || null,
        seasonId: decoded.seasonId || null,
        seasonNumber: decoded.seasonNumber ?? null,
        sessionId: decoded.sessionId || null,
        firebaseUid: decoded.firebaseUid || null
      };
      console.log('[Protect] REQ.USER (legacy):', req.user);
      next();
    } catch (error) {
      console.error('Token Failed:', error.message);
      const isExpired = error?.name === 'TokenExpiredError';
      return sendErrorResponse(res, {
        statusCode: 401,
        code: isExpired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
        message: isExpired ? 'Session expired. Please sign in again.' : 'Not authorized, token failed',
        extra: {
          expired: isExpired,
          forceLogout: true
        }
      });
    }
  } else {
    return sendErrorResponse(res, {
      statusCode: 401,
      code: 'AUTH_TOKEN_MISSING',
      message: 'Not authorized, no token'
    });
  }
};

export const adminOnly = (req, res, next) => {
  if (req.user && req.user.role === 'admin') {
    next();
  } else {
    return sendErrorResponse(res, {
      statusCode: 403,
      code: 'ADMIN_ACCESS_REQUIRED',
      message: 'Admin access required'
    });
  }
};
