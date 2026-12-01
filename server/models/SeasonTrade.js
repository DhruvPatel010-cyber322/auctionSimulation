import mongoose from 'mongoose';

const seasonTradeSchema = new mongoose.Schema({
    tournamentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tournament',
        required: true,
        index: true
    },
    season: {
        type: Number,
        required: true,
        min: 2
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

seasonTradeSchema.index({ tournamentId: 1, status: 1 });

const SeasonTrade = mongoose.models.SeasonTrade || mongoose.model('SeasonTrade', seasonTradeSchema);
export default SeasonTrade;
