/**
 * Centralized Tournament Status & Write Policy.
 * Enforced across HTTP routes, services, background jobs, and Socket.IO handlers.
 */

export const TOURNAMENT_STATUSES = {
    OPEN: 'OPEN',
    ACTIVE: 'ACTIVE',
    RUNNING: 'RUNNING',
    CLOSED: 'CLOSED',
    ARCHIVED: 'ARCHIVED'
};

export const SEASON_PHASES = {
    NOT_STARTED: 'NOT_STARTED',
    RETENTION_STARTED: 'RETENTION_STARTED',
    RETENTION_ENDED: 'RETENTION_ENDED',
    AUCTION_STARTED: 'AUCTION_STARTED',
    AUCTION_ENDED: 'AUCTION_ENDED',
    TOURNAMENT_UPCOMING: 'TOURNAMENT_UPCOMING',
    TOURNAMENT_IN_PROGRESS: 'TOURNAMENT_IN_PROGRESS',
    TOURNAMENT_COMPLETED: 'TOURNAMENT_COMPLETED',
    SEASON_ENDED: 'SEASON_ENDED'
};

export const SEASON_PHASE_TO_LIFECYCLE = {
    [SEASON_PHASES.NOT_STARTED]: TOURNAMENT_STATUSES.OPEN,
    [SEASON_PHASES.RETENTION_STARTED]: TOURNAMENT_STATUSES.OPEN,
    [SEASON_PHASES.RETENTION_ENDED]: TOURNAMENT_STATUSES.OPEN,
    [SEASON_PHASES.AUCTION_STARTED]: TOURNAMENT_STATUSES.ACTIVE,
    [SEASON_PHASES.AUCTION_ENDED]: TOURNAMENT_STATUSES.ACTIVE,
    [SEASON_PHASES.TOURNAMENT_UPCOMING]: TOURNAMENT_STATUSES.RUNNING,
    [SEASON_PHASES.TOURNAMENT_IN_PROGRESS]: TOURNAMENT_STATUSES.RUNNING,
    [SEASON_PHASES.TOURNAMENT_COMPLETED]: TOURNAMENT_STATUSES.RUNNING,
    [SEASON_PHASES.SEASON_ENDED]: TOURNAMENT_STATUSES.CLOSED
};

export const TOURNAMENT_OPERATIONS = {
    READ: 'READ',
    TEAM_ASSIGNMENT: 'TEAM_ASSIGNMENT',
    RETENTION_CONFIG: 'RETENTION_CONFIG',
    RETENTION_SELECT: 'RETENTION_SELECT',
    AUCTION_BID: 'AUCTION_BID',
    RTM: 'RTM',
    TRADE: 'TRADE',
    PLAYING_XI: 'PLAYING_XI',
    WEEK_MANAGE: 'WEEK_MANAGE',
    LIVE_SYNC: 'LIVE_SYNC',
    SEASON_METADATA: 'SEASON_METADATA',
    DELETE_TOURNAMENT: 'DELETE_TOURNAMENT'
};

const ALLOWED_STATUS_BY_OPERATION = {
    [TOURNAMENT_OPERATIONS.READ]: new Set(['OPEN', 'ACTIVE', 'RUNNING', 'CLOSED', 'ARCHIVED']),
    [TOURNAMENT_OPERATIONS.TEAM_ASSIGNMENT]: new Set(['OPEN', 'ACTIVE']),
    [TOURNAMENT_OPERATIONS.RETENTION_CONFIG]: new Set(['OPEN']),
    [TOURNAMENT_OPERATIONS.RETENTION_SELECT]: new Set(['OPEN']),
    [TOURNAMENT_OPERATIONS.AUCTION_BID]: new Set(['ACTIVE', 'RUNNING']),
    [TOURNAMENT_OPERATIONS.RTM]: new Set(['ACTIVE', 'RUNNING']),
    [TOURNAMENT_OPERATIONS.TRADE]: new Set(['ACTIVE', 'RUNNING']),
    [TOURNAMENT_OPERATIONS.PLAYING_XI]: new Set(['ACTIVE', 'RUNNING']),
    [TOURNAMENT_OPERATIONS.WEEK_MANAGE]: new Set(['ACTIVE', 'RUNNING']),
    [TOURNAMENT_OPERATIONS.LIVE_SYNC]: new Set(['ACTIVE', 'RUNNING']),
    [TOURNAMENT_OPERATIONS.SEASON_METADATA]: new Set(['OPEN', 'ACTIVE', 'RUNNING']),
    [TOURNAMENT_OPERATIONS.DELETE_TOURNAMENT]: new Set(['OPEN', 'ACTIVE'])
};

export class TournamentPolicyError extends Error {
    constructor(message, statusCode = 403) {
        super(message);
        this.name = 'TournamentPolicyError';
        this.statusCode = statusCode;
    }
}

/**
 * Verifies whether `operation` is permitted on `tournament`.
 * Supports controlled admin overrides ONLY on CLOSED/ARCHIVED tournaments
 * when `userRole === 'admin'`, `adminOverride === true`, and a non-empty `reason` is provided.
 */
export function assertTournamentWritable(seasonOrTournament, operation, options = {}) {
    if (!seasonOrTournament) {
        throw new TournamentPolicyError('Season or tournament not found.', 404);
    }

    const seasonNum = Number(seasonOrTournament.seasonNumber ?? seasonOrTournament.season ?? 1);
    const status = seasonOrTournament.status || TOURNAMENT_STATUSES.OPEN;

    if (operation !== TOURNAMENT_OPERATIONS.READ && seasonOrTournament.resetInProgress) {
        throw new TournamentPolicyError(
            'A season reset is currently in progress. Please wait until it finishes.',
            409
        );
    }

    if (
        operation === TOURNAMENT_OPERATIONS.DELETE_TOURNAMENT &&
        (seasonOrTournament.isDefaultLegacy || seasonOrTournament.usesLegacyCollections)
    ) {
        throw new TournamentPolicyError(
            'Legacy Season 1 cannot be deleted. Historical Season 1 data must be preserved.',
            403
        );
    }

    if (
        (operation === TOURNAMENT_OPERATIONS.RETENTION_CONFIG ||
            operation === TOURNAMENT_OPERATIONS.RETENTION_SELECT) &&
        seasonOrTournament.retentionLocked
    ) {
        throw new TournamentPolicyError(
            'Retention configuration and selections are locked and immutable.',
            409
        );
    }

    const allowedStatuses = ALLOWED_STATUS_BY_OPERATION[operation];
    if (!allowedStatuses) {
        throw new TournamentPolicyError(`Unknown tournament operation: ${operation}`, 400);
    }

    if (allowedStatuses.has(status)) {
        return { allowed: true, overrideUsed: false };
    }

    // Controlled admin override for CLOSED / ARCHIVED corrections (never for DELETE_TOURNAMENT or LIVE_SYNC)
    const isClosedOrArchived = status === TOURNAMENT_STATUSES.CLOSED || status === TOURNAMENT_STATUSES.ARCHIVED;
    const canOverrideOperation =
        operation !== TOURNAMENT_OPERATIONS.DELETE_TOURNAMENT &&
        operation !== TOURNAMENT_OPERATIONS.LIVE_SYNC;

    if (isClosedOrArchived && canOverrideOperation && options.adminOverride === true) {
        if (options.userRole !== 'admin' || !options.adminId) {
            throw new TournamentPolicyError('Explicit admin authorization is required for override.', 403);
        }
        if (!options.reason || typeof options.reason !== 'string' || !options.reason.trim()) {
            throw new TournamentPolicyError('A non-empty correction reason is required for admin override.', 400);
        }
        return { allowed: true, overrideUsed: true };
    }

    throw new TournamentPolicyError(
        `Operation "${operation}" is not permitted when tournament status is "${status}".`,
        409
    );
}

/**
 * Appends an immutable audit entry to Tournament.auditLog.
 */
export async function recordTournamentAudit(TournamentModel, tournamentId, entry, session = null) {
    if (!entry?.adminId || !entry?.operation || !entry?.reason) {
        throw new TournamentPolicyError('Audit entry requires adminId, operation, and reason.', 400);
    }

    const auditRecord = {
        adminId: entry.adminId,
        operation: entry.operation,
        reason: entry.reason.trim(),
        affectedCollection: entry.affectedCollection || null,
        affectedIds: Array.isArray(entry.affectedIds) ? entry.affectedIds.map(String) : [],
        before: entry.before ?? null,
        after: entry.after ?? null,
        timestamp: new Date()
    };

    return TournamentModel.findByIdAndUpdate(
        tournamentId,
        { $push: { auditLog: auditRecord } },
        session ? { session, new: true } : { new: true }
    );
}
