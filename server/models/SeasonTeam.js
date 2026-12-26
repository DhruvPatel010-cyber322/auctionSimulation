import mongoose from 'mongoose';

const seasonTeamSchema = new mongoose.Schema({
    seasonId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Season',
        required: true,
        index: true
    },
    tournamentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tournament',
        required: true,
        index: true
    },
    season: {
        type: Number,
        required: true,
        min: 1
    },
    code: {
        type: String,
        required: true,
        trim: true,
        uppercase: true
    },
    name: {
        type: String,
        required: true
    },
    logo: {
        type: String,
        default: null
    },
    totalPurse: {
        type: Number,
        default: 120
    },
    remainingPurse: {
        type: Number,
        required: true
    },
    playersBought: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonPlayer'
    }],
    playing11: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonPlayer'
    }],
    captain: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonPlayer',
        default: null
    },
    viceCaptain: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonPlayer',
        default: null
    },
    lineupReviewRequired: {
        type: Boolean,
        default: false
    },
    lineupReviewReason: {
        type: String,
        default: null
    },
    captainReassignmentRequired: {
        type: Boolean,
        default: false
    },
    viceCaptainReassignmentRequired: {
        type: Boolean,
        default: false
    },
    squadSize: {
        type: Number,
        default: 0
    },
    overseasCount: {
        type: Number,
        default: 0
    },
    totalSpent: {
        type: Number,
        default: 0
    },
    isActive: {
        type: Boolean,
        default: false
    },
    isLoggedIn: {
        type: Boolean,
        default: false
    },
    activeSessionId: {
        type: String,
        default: null
    },
    lastLoginAt: {
        type: Date,
        default: null
    },
    // --- WEEKLY SCORING SYSTEM ---
    totalPoints: {
        type: Number,
        default: 0
    },
    weeklyPoints: [{
        week: Number,
        points: Number
    }],
    playing11History: [{
        week: Number,
        players: [{ type: mongoose.Schema.Types.ObjectId, ref: 'SeasonPlayer' }],
        captain: { type: mongoose.Schema.Types.ObjectId, ref: 'SeasonPlayer' },
        viceCaptain: { type: mongoose.Schema.Types.ObjectId, ref: 'SeasonPlayer' },
        isLocked: { type: Boolean, default: true }
    }],
    // --- RETENTION & RTM ---
    retainedPlayers: [{
        player: { type: mongoose.Schema.Types.ObjectId, ref: 'SeasonPlayer', required: true },
        order: { type: Number, required: true },
        price: { type: Number, required: true }
    }],
    retentionSubmitted: {
        type: Boolean,
        default: false
    },
    retentionSubmittedAt: {
        type: Date,
        default: null
    },
    retentionSubmittedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    retentionSubmissionTxId: {
        type: String,
        default: null
    },
    retentionCost: {
        type: Number,
        default: 0
    },
    baseRtmCards: {
        type: Number,
        default: 0
    },
    unusedRetentionRtmBonus: {
        type: Number,
        default: 0
    },
    adminBonusRtmCards: {
        type: Number,
        default: 0
    },
    awardedBonusTxIds: {
        type: [String],
        default: []
    },
    usedRtmCards: {
        type: Number,
        default: 0
    },
    remainingRtmCards: {
        type: Number,
        default: 0
    },
    rtmHistory: [{
        txId: { type: String, required: true },
        player: { type: mongoose.Schema.Types.ObjectId, ref: 'SeasonPlayer', required: true },
        initialBid: { type: Number, required: true },
        counterBid: { type: Number, default: null },
        finalPrice: { type: Number, required: true },
        outcome: { type: String, enum: ['WON', 'LOST', 'DECLINED'], required: true },
        rtmCardConsumed: { type: Boolean, default: false },
        timestamp: { type: Date, default: Date.now }
    }]
}, {
    timestamps: true
});

seasonTeamSchema.index({ seasonId: 1, code: 1 }, { unique: true });
seasonTeamSchema.index({ tournamentId: 1, season: 1, code: 1 });

const SeasonTeam = mongoose.models.SeasonTeam || mongoose.model('SeasonTeam', seasonTeamSchema);
export default SeasonTeam;
