import mongoose from 'mongoose';

const seasonSchema = new mongoose.Schema({
    tournamentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tournament',
        required: true,
        index: true
    },
    seasonNumber: {
        type: Number,
        required: true,
        min: 1
    },
    seasonName: {
        type: String,
        trim: true,
        default: null
    },
    seasonYear: {
        type: Number,
        default: null
    },
    description: {
        type: String,
        trim: true,
        default: ''
    },
    accessCode: {
        type: String,
        required: true
    },
    selectionMode: {
        type: String,
        enum: ['USER_CHOICE', 'ADMIN_ASSIGN'],
        default: 'USER_CHOICE'
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    // Technical lifecycle status (permissions & write gate)
    status: {
        type: String,
        enum: ['OPEN', 'ACTIVE', 'RUNNING', 'CLOSED', 'ARCHIVED'],
        default: 'OPEN',
        index: true
    },
    // Admin-controlled progression phase
    seasonPhase: {
        type: String,
        enum: [
            'NOT_STARTED',
            'RETENTION_STARTED',
            'RETENTION_ENDED',
            'AUCTION_STARTED',
            'AUCTION_ENDED',
            'TOURNAMENT_UPCOMING',
            'TOURNAMENT_IN_PROGRESS',
            'TOURNAMENT_COMPLETED',
            'SEASON_ENDED'
        ],
        default: 'NOT_STARTED',
        index: true
    },
    // Legacy IPL Season 1 compatibility flag (never true for new tournaments' Season 1)
    isDefaultLegacy: {
        type: Boolean,
        default: false
    },
    usesLegacyCollections: {
        type: Boolean,
        default: false
    },
    // Explicit test-season designation & safe reset metadata (never inferred from name)
    isTestSeason: {
        type: Boolean,
        default: false,
        index: true
    },
    testDesignatedAt: {
        type: Date,
        default: null
    },
    testDesignatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    resetGeneration: {
        type: Number,
        default: 0,
        min: 0
    },
    resetInProgress: {
        type: Boolean,
        default: false
    },
    lastResetAt: {
        type: Date,
        default: null
    },
    lastResetBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    resetCount: {
        type: Number,
        default: 0,
        min: 0
    },
    // Sibling edition chain STRICTLY within the same parent tournamentId
    previousSeasonId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Season',
        default: null
    },
    nextSeasonId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Season',
        default: null
    },
    // Weekly & Squad Locks
    isPlayingXILocked: {
        type: Boolean,
        default: false
    },
    isCaptaincyLocked: {
        type: Boolean,
        default: false
    },
    currentWeek: {
        type: Number,
        default: 1
    },
    weekStartTime: {
        type: Date,
        default: null
    },
    weekData: [{
        week: Number,
        startTime: Date,
        endTime: Date,
        isFinalized: { type: Boolean, default: false },
        playerPointsSyncStatus: {
            type: String,
            enum: ['PENDING', 'COMPLETED', 'FAILED'],
            default: 'COMPLETED'
        },
        playerPointsSyncError: { type: String, default: null },
        playerPointsSyncedAt: { type: Date, default: null }
    }],
    // Retention & RTM Configuration (Season 2+)
    retentionLocked: {
        type: Boolean,
        default: false
    },
    retentionConversionAppliedAt: {
        type: Date,
        default: null
    },
    rtmLockSummaries: [{
        teamCode: String,
        maxRetentions: Number,
        actualRetentions: Number,
        unusedRetentionSlots: Number,
        baseRtmCards: Number,
        adminBonusRtmCards: Number,
        totalAllocatedRtmCards: Number,
        lockingAdminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        txId: String,
        timestamp: { type: Date, default: Date.now }
    }],
    retentionConfig: {
        maxRetentions: { type: Number, default: null },
        baseRtmCards: { type: Number, default: null },
        pricingMode: {
            type: String,
            enum: ['PREDEFINED_SLOTS', 'PREVIOUS_PRICE'],
            default: null
        },
        predefinedSlotPrices: {
            type: [Number],
            default: []
        }
    },
    auctionConfig: {
        bidDuration: { type: Number, default: 30 },
        transitionDuration: { type: Number, default: 5, min: 0 },
        rtmDecisionDuration: { type: Number, default: 30, min: 1 },
        defaultPurse: { type: Number, default: 120 },
        maxSquadSize: { type: Number, default: 25 },
        maxOverseas: { type: Number, default: 8 },
        minSquadSize: { type: Number, default: null, min: 0 },
        maxPurseCeiling: { type: Number, default: null, min: 0 }
    },
    schedules: {
        retentionStartAt: { type: Date, default: null },
        retentionEndAt: { type: Date, default: null },
        auctionStartAt: { type: Date, default: null },
        auctionEndAt: { type: Date, default: null },
        tournamentStartAt: { type: Date, default: null },
        tournamentEndAt: { type: Date, default: null }
    },
    announcements: [{
        message: { type: String, required: true, trim: true },
        createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        createdAt: { type: Date, default: Date.now }
    }],
    phaseUpdatedAt: {
        type: Date,
        default: null
    },
    phaseUpdatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    phaseHistory: [{
        fromPhase: String,
        toPhase: String,
        fromStatus: String,
        toStatus: String,
        adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        reason: { type: String, default: '' },
        timestamp: { type: Date, default: Date.now }
    }],
    endedAt: {
        type: Date,
        default: null
    },
    endedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    allowedUserIds: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }],
    auditLog: [{
        adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        operation: { type: String, required: true },
        reason: { type: String, required: true },
        affectedCollection: { type: String, default: null },
        affectedIds: [{ type: String }],
        before: { type: mongoose.Schema.Types.Mixed, default: null },
        after: { type: mongoose.Schema.Types.Mixed, default: null },
        timestamp: { type: Date, default: Date.now }
    }]
}, {
    timestamps: true
});

// Enforce independent unique season numbering inside each parent tournament
seasonSchema.index({ tournamentId: 1, seasonNumber: 1 }, { unique: true });

// Enforce unique non-null season names within a parent tournament
seasonSchema.index(
    { tournamentId: 1, seasonName: 1 },
    { unique: true, partialFilterExpression: { seasonName: { $type: 'string' } } }
);

// Strictly one global legacy Season 1 edition
seasonSchema.index(
    { isDefaultLegacy: 1 },
    { unique: true, partialFilterExpression: { isDefaultLegacy: true } }
);

const Season = mongoose.models.Season || mongoose.model('Season', seasonSchema);
export default Season;
