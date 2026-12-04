import mongoose from 'mongoose';

const seasonUserInteractionSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        index: true
    },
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
    seasonEndedPromptSeenAt: {
        type: Date,
        required: true,
        default: Date.now
    },
    selectedAction: {
        type: String,
        enum: ['ENTER_NEW_SEASON', 'VIEW_PREVIOUS_SEASON'],
        required: true
    }
}, {
    timestamps: true
});

// Strictly one Season Ended popup interaction per user per child season
seasonUserInteractionSchema.index({ userId: 1, seasonId: 1 }, { unique: true });

const SeasonUserInteraction =
    mongoose.models.SeasonUserInteraction ||
    mongoose.model('SeasonUserInteraction', seasonUserInteractionSchema);

export default SeasonUserInteraction;
