import mongoose from 'mongoose';

const seasonTradeSchema = new mongoose.Schema({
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
    senderTeam: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonTeam',
        required: true
    },
    receiverTeam: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonTeam',
        required: true
    },
    offerPlayers: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonPlayer'
    }],
    requestPlayers: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'SeasonPlayer'
    }],
    status: {
        type: String,
        enum: ['PENDING', 'ACCEPTED', 'REJECTED'],
        default: 'PENDING'
    }
}, {
    timestamps: true
});

seasonTradeSchema.index({ seasonId: 1, status: 1 });
seasonTradeSchema.index({ tournamentId: 1, seasonId: 1 });

const SeasonTrade = mongoose.models.SeasonTrade || mongoose.model('SeasonTrade', seasonTradeSchema);
export default SeasonTrade;
