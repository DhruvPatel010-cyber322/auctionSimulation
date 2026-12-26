import mongoose from 'mongoose';

export const TRADE_STATUSES = [
    'PENDING',
    'COUNTERED',
    'ACCEPTED',
    'REJECTED',
    'CANCELLED',
    'EXPIRED',
    'COMPLETED'
];

export const COMPLETED_TRADE_STATUSES = ['COMPLETED', 'ACCEPTED'];

export const PLAYER_TRADE_ELIGIBILITY_FIELDS = {
    hasBeenTraded: {
        type: Boolean,
        default: false
    },
    tradedAt: {
        type: Date,
        default: null
    },
    lastTradeId: {
        type: mongoose.Schema.Types.ObjectId,
        default: null
    },
    acquiredVia: {
        type: String,
        enum: ['AUCTION', 'RETAINED', 'RTM', 'TRADE', 'REPLACEMENT'],
        default: null
    },
    replacedAt: {
        type: Date,
        default: null
    },
    replacedByPlayerId: {
        type: mongoose.Schema.Types.ObjectId,
        default: null
    },
    replacedForTeam: {
        type: String,
        default: null
    },
    replacementOperationId: {
        type: String,
        default: null
    },
    replacementEffectiveWeek: {
        type: Number,
        default: null
    },
    reservedForReplacementId: {
        type: String,
        default: null
    },
    reservedForTeam: {
        type: String,
        default: null
    }
};

/**
 * Shared trade proposal schema fields parameterized by Team/Player model refs so
 * legacy Season 1 (`Trade`) and Season 2+ (`SeasonTrade`) stay completely synchronized.
 */
export function buildTradeSchemaFields(teamRef, playerRef) {
    const purseAdjustmentShape = {
        payerSide: {
            type: String,
            enum: ['NONE', 'SENDER', 'RECEIVER'],
            default: 'NONE'
        },
        payerTeamId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: teamRef,
            default: null
        },
        receiverTeamId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: teamRef,
            default: null
        },
        payerTeamCode: {
            type: String,
            default: null
        },
        receiverTeamCode: {
            type: String,
            default: null
        },
        amount: {
            type: Number,
            default: 0,
            min: 0
        }
    };

    const playerSummaryShape = {
        _id: false,
        playerId: { type: mongoose.Schema.Types.ObjectId, ref: playerRef },
        name: { type: String, default: null },
        role: { type: String, default: null },
        isOverseas: { type: Boolean, default: false },
        soldPrice: { type: Number, default: null }
    };

    return {
        senderTeam: {
            type: mongoose.Schema.Types.ObjectId,
            ref: teamRef,
            required: true
        },
        receiverTeam: {
            type: mongoose.Schema.Types.ObjectId,
            ref: teamRef,
            required: true
        },
        senderTeamCode: {
            type: String,
            default: null
        },
        receiverTeamCode: {
            type: String,
            default: null
        },
        offerPlayers: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: playerRef
        }],
        requestPlayers: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: playerRef
        }],
        purseAdjustment: purseAdjustmentShape,
        status: {
            type: String,
            enum: TRADE_STATUSES,
            default: 'PENDING'
        },
        version: {
            type: Number,
            default: 1,
            min: 1
        },
        rootTradeId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null
        },
        parentTradeId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null
        },
        supersededByTradeId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null
        },
        counterOfferHistory: [{
            _id: false,
            version: { type: Number, required: true },
            proposedByTeam: { type: mongoose.Schema.Types.ObjectId, ref: teamRef, default: null },
            proposedByCode: { type: String, default: null },
            toTeam: { type: mongoose.Schema.Types.ObjectId, ref: teamRef, default: null },
            toTeamCode: { type: String, default: null },
            offerPlayers: [{ type: mongoose.Schema.Types.ObjectId, ref: playerRef }],
            requestPlayers: [{ type: mongoose.Schema.Types.ObjectId, ref: playerRef }],
            offerPlayerSummaries: [playerSummaryShape],
            requestPlayerSummaries: [playerSummaryShape],
            purseAdjustment: purseAdjustmentShape,
            note: { type: String, default: '', trim: true },
            createdAt: { type: Date, default: Date.now }
        }],
        note: {
            type: String,
            default: '',
            trim: true
        },
        proposedByUserId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        respondedByUserId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        acceptedAt: { type: Date, default: null },
        completedAt: { type: Date, default: null },
        rejectedAt: { type: Date, default: null },
        cancelledAt: { type: Date, default: null },
        cancelledByRole: {
            type: String,
            enum: ['PROPOSER', 'ADMIN', 'SYSTEM', null],
            default: null
        },
        cancelledByUserId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        cancellationReason: {
            type: String,
            default: null,
            trim: true
        },
        failureReason: {
            type: String,
            default: null,
            trim: true
        },
        expiresAt: {
            type: Date,
            default: null
        }
    };
}
