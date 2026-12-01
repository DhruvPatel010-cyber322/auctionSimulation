import mongoose from 'mongoose';

const seasonAuctionStateSchema = new mongoose.Schema({
    tournamentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tournament',
        required: true,
        unique: true
    },
    season: {
        type: Number,
        required: true,
        min: 2
    },
    status: {
        type: String,
        enum: ['WAITING', 'ACTIVE', 'SOLD', 'UNSOLD', 'PAUSED'],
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
    rtmState: {
        active: { type: Boolean, default: false },
        phase: {
            type: String,
            enum: [
                'NONE',
                'AWAITING_FORMER_DECISION_1',
                'AWAITING_HIGHEST_BIDDER_COUNTER',
                'AWAITING_FORMER_FINAL_DECISION'
            ],
            default: 'NONE'
        },
        processing: { type: Boolean, default: false },
        txId: { type: String, default: null },
        formerTeamCode: { type: String, default: null },
        highestBidderCode: { type: String, default: null },
        originalBid: { type: Number, default: null },
        counterBidAmount: { type: Number, default: null }
    },
    updatedAt: { type: Date, default: Date.now }
}, {
    timestamps: true
});

const SeasonAuctionState = mongoose.models.SeasonAuctionState || mongoose.model('SeasonAuctionState', seasonAuctionStateSchema);
export default SeasonAuctionState;
