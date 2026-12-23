import mongoose from 'mongoose';
import { AUCTION_SET_STATE_FIELDS } from './auctionSetSchemaFields.js';

const seasonAuctionStateSchema = new mongoose.Schema({
    seasonId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Season',
        required: true,
        unique: true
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
    status: {
        type: String,
        enum: ['WAITING', 'ACTIVE', 'SOLD', 'UNSOLD', 'PAUSED', 'RESOLVING'],
        default: 'WAITING'
    },
    currentPlayer: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonPlayer',
        default: null
    },
    currentBid: {
        type: Number,
        default: 0
    },
    highestBidder: {
        type: String,
        default: null
    },
    bidHistory: [{
        team: String,
        amount: Number,
        timestamp: { type: Date, default: Date.now }
    }],
    bidVersion: {
        type: Number,
        default: 0
    },
    roundVersion: {
        type: Number,
        default: 0
    },
    resetGeneration: {
        type: Number,
        default: 0,
        min: 0
    },
    timerEndsAt: {
        type: Date,
        default: null
    },
    bidDuration: {
        type: Number,
        default: 30
    },
    remainingTime: {
        type: Number,
        default: null
    },
    isTradingOpen: {
        type: Boolean,
        default: false
    },
    ...AUCTION_SET_STATE_FIELDS,
    rtmState: {
        active: { type: Boolean, default: false },
        phase: {
            type: String,
            enum: [
                'NONE',
                'AWAITING_FORMER_DECISION_1',
                'AWAITING_HIGHEST_BIDDER_COUNTER',
                'AWAITING_FORMER_FINAL_DECISION',
                'COMPLETED'
            ],
            default: 'NONE'
        },
        processing: { type: Boolean, default: false },
        txId: { type: String, default: null },
        rtmAppliedTxId: { type: String, default: null },
        playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'SeasonPlayer', default: null },
        formerTeamId: { type: mongoose.Schema.Types.ObjectId, ref: 'SeasonTeam', default: null },
        formerTeamCode: { type: String, default: null },
        highestBidderTeamId: { type: mongoose.Schema.Types.ObjectId, ref: 'SeasonTeam', default: null },
        highestBidderCode: { type: String, default: null },
        originalBid: { type: Number, default: null },
        counterBidAmount: { type: Number, default: null },
        finalPrice: { type: Number, default: null },
        winnerTeamCode: { type: String, default: null },
        rtmCardConsumed: { type: Boolean, default: false },
        decisionDurationSeconds: { type: Number, default: 30 },
        stageStartedAt: { type: Date, default: null },
        decisionEndsAt: { type: Date, default: null },
        roundVersion: { type: Number, default: 0 },
        startedAt: { type: Date, default: null },
        completedAt: { type: Date, default: null },
        decisionHistory: [{
            step: String,
            actorUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
            teamCode: String,
            decision: String,
            amount: { type: Number, default: null },
            timestamp: { type: Date, default: Date.now }
        }]
    },
    updatedAt: { type: Date, default: Date.now }
}, {
    timestamps: true
});

const SeasonAuctionState = mongoose.models.SeasonAuctionState || mongoose.model('SeasonAuctionState', seasonAuctionStateSchema);
export default SeasonAuctionState;
