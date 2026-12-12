import mongoose from 'mongoose';
import { buildTradeSchemaFields } from './tradeSchemaFields.js';

const tradeSchema = new mongoose.Schema({
    ...buildTradeSchemaFields('Team', 'Player')
}, {
    timestamps: true
});

// Accelerates filtered proposal/history pagination sorted by recency
tradeSchema.index({ status: 1, updatedAt: -1 });
// Accelerates Sent and Received mailbox queries per team sorted newest first
tradeSchema.index({ senderTeam: 1, status: 1, createdAt: -1 });
tradeSchema.index({ receiverTeam: 1, status: 1, createdAt: -1 });
// Multikey indexes for fast pending-trade player conflict lookups
tradeSchema.index({ offerPlayers: 1, status: 1 });
tradeSchema.index({ requestPlayers: 1, status: 1 });
// Fast counteroffer chain lookup
tradeSchema.index({ rootTradeId: 1, version: -1 });

const Trade = mongoose.models.Trade || mongoose.model('Trade', tradeSchema);

export default Trade;
