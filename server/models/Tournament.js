import mongoose from 'mongoose';

const tournamentSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true
    },
    accessCode: {
        type: String,
        required: true
    },
    status: {
        type: String,
        enum: ['OPEN', 'ACTIVE', 'RUNNING', 'CLOSED', 'ARCHIVED'],
        default: 'OPEN'
    },
    selectionMode: {
        type: String,
        enum: ['USER_CHOICE', 'ADMIN_ASSIGN'],
        default: 'USER_CHOICE'
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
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
        isFinalized: { type: Boolean, default: false }
    }],
    // --- MULTI-SEASON & RETENTION/RTM ---
    season: {
        type: Number,
        default: 1,
        min: 1,
        index: true
    },
    isDefaultLegacy: {
        type: Boolean,
        default: false
    },
    previousTournamentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tournament',
        default: null
    },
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
    auditLog: [{
        adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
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

tournamentSchema.index(
    { isDefaultLegacy: 1 },
    { unique: true, partialFilterExpression: { isDefaultLegacy: true } }
);

const Tournament = mongoose.model('Tournament', tournamentSchema);
export default Tournament;
