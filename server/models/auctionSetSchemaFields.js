import mongoose from 'mongoose';

const completedResultSchema = new mongoose.Schema({
    playerId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true
    },
    playerName: {
        type: String,
        required: true
    },
    role: {
        type: String,
        default: null
    },
    country: {
        type: String,
        default: null
    },
    outcome: {
        type: String,
        enum: ['SOLD', 'UNSOLD'],
        required: true
    },
    winningTeamCode: {
        type: String,
        default: null
    },
    winningTeamName: {
        type: String,
        default: null
    },
    finalPrice: {
        type: Number,
        default: null
    },
    viaRtm: {
        type: Boolean,
        default: false
    },
    completedAt: {
        type: Date,
        default: Date.now
    }
}, { _id: false });

const lastResultSchema = new mongoose.Schema({
    playerId: {
        type: mongoose.Schema.Types.ObjectId,
        default: null
    },
    playerName: {
        type: String,
        default: null
    },
    role: {
        type: String,
        default: null
    },
    country: {
        type: String,
        default: null
    },
    outcome: {
        type: String,
        enum: ['SOLD', 'UNSOLD', null],
        default: null
    },
    winningTeamCode: {
        type: String,
        default: null
    },
    winningTeamName: {
        type: String,
        default: null
    },
    finalPrice: {
        type: Number,
        default: null
    },
    viaRtm: {
        type: Boolean,
        default: false
    },
    completedAt: {
        type: Date,
        default: null
    }
}, { _id: false });

export const AUCTION_SET_STATE_FIELDS = {
    automationMode: {
        type: String,
        enum: ['MANUAL', 'AUTO_SET'],
        default: 'MANUAL'
    },
    pendingModeSwitch: {
        type: String,
        enum: ['MANUAL', 'AUTO_SET', null],
        default: null
    },
    transitionDurationSeconds: {
        type: Number,
        default: 5,
        min: 0
    },
    rtmDurationSeconds: {
        type: Number,
        default: 30,
        min: 1
    },
    lastSetTimingConfig: {
        setNumber: { type: Number, default: null },
        bidDurationSeconds: { type: Number, default: null },
        transitionDurationSeconds: { type: Number, default: null },
        rtmDurationSeconds: { type: Number, default: null }
    },
    setState: {
        active: {
            type: Boolean,
            default: false
        },
        status: {
            type: String,
            enum: [
                'IDLE',
                'ACTIVE_BIDDING',
                'PAUSED_BIDDING',
                'RTM_PENDING',
                'TRANSITION',
                'PAUSED_TRANSITION',
                'ADVANCING',
                'SET_COMPLETED',
                'STOPPED'
            ],
            default: 'IDLE'
        },
        currentSetNumber: {
            type: Number,
            default: null
        },
        currentSetName: {
            type: String,
            default: null
        },
        startedAt: {
            type: Date,
            default: null
        },
        completedAt: {
            type: Date,
            default: null
        },
        totalPlayersInSet: {
            type: Number,
            default: 0
        },
        processedPlayersCount: {
            type: Number,
            default: 0
        },
        soldCount: {
            type: Number,
            default: 0
        },
        unsoldCount: {
            type: Number,
            default: 0
        },
        remainingPlayersCount: {
            type: Number,
            default: 0
        },
        processedPlayerIds: [{
            type: mongoose.Schema.Types.ObjectId
        }],
        completedResults: {
            type: [completedResultSchema],
            default: []
        },
        lastResult: {
            type: lastResultSchema,
            default: () => ({})
        },
        transitionEndsAt: {
            type: Date,
            default: null
        },
        remainingTransitionTime: {
            type: Number,
            default: null
        },
        pausedFromPhase: {
            type: String,
            enum: ['ACTIVE_BIDDING', 'TRANSITION', null],
            default: null
        },
        bidDurationSeconds: {
            type: Number,
            default: null
        },
        transitionDurationSeconds: {
            type: Number,
            default: null
        },
        rtmDurationSeconds: {
            type: Number,
            default: null
        }
    }
};
