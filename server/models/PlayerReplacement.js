import mongoose from 'mongoose';

const finalizedWeekContributionSchema = new mongoose.Schema(
    {
        week: { type: Number, required: true },
        rawPoints: { type: Number, default: 0 },
        contributedPoints: { type: Number, default: 0 },
        multiplier: { type: Number, default: 1 },
        role: { type: String, default: 'Player' }
    },
    { _id: false }
);

const rosterSnapshotSchema = new mongoose.Schema(
    {
        remainingPurse: { type: Number, default: 0 },
        squadSize: { type: Number, default: 0 },
        overseasCount: { type: Number, default: 0 },
        outgoingStatus: { type: String, default: null },
        incomingStatus: { type: String, default: null },
        captainId: { type: mongoose.Schema.Types.ObjectId, default: null },
        viceCaptainId: { type: mongoose.Schema.Types.ObjectId, default: null }
    },
    { _id: false }
);

const playerReplacementSchema = new mongoose.Schema(
    {
        operationId: {
            type: String,
            required: true,
            trim: true
        },
        tournamentId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Tournament',
            required: true,
            index: true
        },
        seasonId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Season',
            required: true,
            index: true
        },
        seasonNumber: {
            type: Number,
            required: true,
            min: 1
        },
        usesLegacyCollections: {
            type: Boolean,
            default: false
        },
        teamId: {
            type: mongoose.Schema.Types.ObjectId,
            required: true
        },
        teamCode: {
            type: String,
            required: true,
            trim: true,
            uppercase: true
        },
        outgoingPlayerId: {
            type: mongoose.Schema.Types.ObjectId,
            required: true
        },
        outgoingPlayerName: { type: String, required: true },
        outgoingPlayerRole: { type: String, default: null },
        outgoingPlayerIsOverseas: { type: Boolean, default: false },
        outgoingOriginalPrice: { type: Number, default: null },
        outgoingAcquiredVia: { type: String, default: null },
        incomingPlayerId: {
            type: mongoose.Schema.Types.ObjectId,
            required: true
        },
        incomingPlayerName: { type: String, required: true },
        incomingPlayerRole: { type: String, default: null },
        incomingPlayerIsOverseas: { type: Boolean, default: false },
        incomingBasePrice: { type: Number, default: null },
        incomingPreviousStatus: { type: String, default: null },
        reason: {
            type: String,
            required: true,
            trim: true
        },
        status: {
            type: String,
            enum: ['PENDING', 'APPLIED', 'FAILED', 'CANCELLED'],
            default: 'APPLIED',
            index: true
        },
        effectiveMode: {
            type: String,
            enum: ['IMMEDIATE', 'NEXT_WEEK'],
            required: true
        },
        effectiveWeek: {
            type: Number,
            required: true,
            min: 1
        },
        requestedDuringWeek: {
            type: Number,
            required: true,
            min: 1
        },
        historicalContributionPreserved: {
            total: { type: Number, default: 0 },
            batting: { type: Number, default: 0 },
            bowling: { type: Number, default: 0 },
            fielding: { type: Number, default: 0 },
            liveWeekPoints: { type: Number, default: 0 },
            finalizedWeeks: {
                type: [finalizedWeekContributionSchema],
                default: []
            }
        },
        incomingPreJoinPoints: {
            type: Number,
            default: 0
        },
        wasCaptain: { type: Boolean, default: false },
        wasViceCaptain: { type: Boolean, default: false },
        requiresLineupReview: { type: Boolean, default: true },
        purseImpact: { type: Number, default: 0 },
        beforeSnapshot: { type: rosterSnapshotSchema, default: () => ({}) },
        afterSnapshot: { type: rosterSnapshotSchema, default: () => ({}) },
        adminId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        resetGeneration: {
            type: Number,
            default: 0,
            min: 0
        },
        appliedAt: { type: Date, default: null },
        failedAt: { type: Date, default: null },
        failureReason: { type: String, default: null },
        cancelledAt: { type: Date, default: null },
        cancelledBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        cancellationReason: { type: String, default: null },
        deferredFromWeek: { type: Number, default: null },
        deferredReason: { type: String, default: null }
    },
    { timestamps: true }
);

// Idempotency key strictly scoped per season
playerReplacementSchema.index({ seasonId: 1, operationId: 1 }, { unique: true });

// Prevent duplicate pending/applied replacement of the same outgoing player inside a season
playerReplacementSchema.index(
    { seasonId: 1, outgoingPlayerId: 1 },
    {
        unique: true,
        partialFilterExpression: { status: { $in: ['PENDING', 'APPLIED'] } }
    }
);

// Prevent two franchises reserving/claiming the same incoming player inside a season
playerReplacementSchema.index(
    { seasonId: 1, incomingPlayerId: 1 },
    {
        unique: true,
        partialFilterExpression: { status: { $in: ['PENDING', 'APPLIED'] } }
    }
);

playerReplacementSchema.index({ seasonId: 1, teamCode: 1, createdAt: -1 });
playerReplacementSchema.index({ seasonId: 1, status: 1, effectiveWeek: 1 });

const PlayerReplacement =
    mongoose.models.PlayerReplacement || mongoose.model('PlayerReplacement', playerReplacementSchema);

export default PlayerReplacement;
