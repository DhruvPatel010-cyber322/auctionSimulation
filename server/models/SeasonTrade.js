import mongoose from 'mongoose';
import { buildTradeSchemaFields } from './tradeSchemaFields.js';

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
    ...buildTradeSchemaFields('SeasonTeam', 'SeasonPlayer')
}, {
    timestamps: true
});

seasonTradeSchema.index({ seasonId: 1, status: 1 });
seasonTradeSchema.index({ seasonId: 1, status: 1, updatedAt: -1 });
seasonTradeSchema.index({ seasonId: 1, senderTeam: 1, status: 1, createdAt: -1 });
seasonTradeSchema.index({ seasonId: 1, receiverTeam: 1, status: 1, createdAt: -1 });
seasonTradeSchema.index({ seasonId: 1, offerPlayers: 1, status: 1 });
seasonTradeSchema.index({ seasonId: 1, requestPlayers: 1, status: 1 });
seasonTradeSchema.index({ seasonId: 1, rootTradeId: 1, version: -1 });
seasonTradeSchema.index({ tournamentId: 1, seasonId: 1 });

const SeasonTrade = mongoose.models.SeasonTrade || mongoose.model('SeasonTrade', seasonTradeSchema);
export default SeasonTrade;
