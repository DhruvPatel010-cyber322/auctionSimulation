import mongoose from 'mongoose';
import { PLAYER_TRADE_ELIGIBILITY_FIELDS } from './tradeSchemaFields.js';

const seasonPlayerSchema = new mongoose.Schema({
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
    globalPlayerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'GlobalPlayer',
        default: null
    },
    masterPlayerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Player',
        default: null
    },
    auctionEligible: {
        type: Boolean,
        default: true
    },
    seasonBasePrice: {
        type: Number,
        default: null,
        min: 0
    },
    seasonSet: {
        type: Number,
        default: null
    },
    status: {
        type: String,
        enum: ['AVAILABLE', 'SOLD', 'UNSOLD', 'LIVE', 'RETAINED', 'REPLACED'],
        default: 'AVAILABLE'
    },
    soldPrice: {
        type: Number,
        default: null
    },
    soldToTeam: {
        type: String,
        default: null
    },
    // --- RETENTION & RTM ---
    formerTeamCode: {
        type: String,
        default: null
    },
    formerSoldPrice: {
        type: Number,
        default: null
    },
    isRetained: {
        type: Boolean,
        default: false
    },
    retentionOrder: {
        type: Number,
        default: null
    },
    retentionPrice: {
        type: Number,
        default: null
    },
    rtmEligible: {
        type: Boolean,
        default: false
    },
    rtmAppliedTxId: {
        type: String,
        default: null
    },
    // --- SCORING & PLAYING XI ---
    points: {
        total: { type: Number, default: 0 },
        batting: { type: Number, default: 0 },
        bowling: { type: Number, default: 0 },
        fielding: { type: Number, default: 0 },
        announcement: { type: Number, default: 0 }
    },
    perMatchPoints: [{
        matchId: { type: Number, required: true },
        total: { type: Number, default: 0 },
        batting: { type: Number, default: 0 },
        bowling: { type: Number, default: 0 },
        fielding: { type: Number, default: 0 },
        announcement: { type: Number, default: 0 }
    }],
    isInPlaying11: {
        type: Boolean,
        default: false
    },
    isCaptain: {
        type: Boolean,
        default: false
    },
    isViceCaptain: {
        type: Boolean,
        default: false
    },
    ...PLAYER_TRADE_ELIGIBILITY_FIELDS
}, {
    timestamps: true
});

seasonPlayerSchema.index(
    { seasonId: 1, globalPlayerId: 1 },
    { unique: true, partialFilterExpression: { globalPlayerId: { $type: 'objectId' } } }
);
seasonPlayerSchema.index(
    { seasonId: 1, masterPlayerId: 1 },
    { unique: true, partialFilterExpression: { masterPlayerId: { $type: 'objectId' } } }
);
seasonPlayerSchema.index({ seasonId: 1, status: 1 });
seasonPlayerSchema.index({ seasonId: 1, soldToTeam: 1 });
seasonPlayerSchema.index({ seasonId: 1, soldToTeam: 1, hasBeenTraded: 1 });
seasonPlayerSchema.index({ tournamentId: 1, seasonId: 1 });

const SeasonPlayer = mongoose.models.SeasonPlayer || mongoose.model('SeasonPlayer', seasonPlayerSchema);
export default SeasonPlayer;
