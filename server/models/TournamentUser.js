import mongoose from 'mongoose';

const tournamentUserSchema = new mongoose.Schema({
    tournament: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Tournament',
        required: true,
        index: true
    },
    seasonId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Season',
        required: true,
        index: true
    },
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        index: true
    },
    teamCode: {
        type: String,
        required: false,
        uppercase: true,
        default: null
    }
}, {
    timestamps: true
});

// Prevent multiple users selecting the same team inside the same child season
tournamentUserSchema.index({ seasonId: 1, teamCode: 1 }, {
    unique: true,
    partialFilterExpression: { teamCode: { $type: 'string' } }
});

// One membership/team selection per user per child season
tournamentUserSchema.index({ seasonId: 1, user: 1 }, { unique: true });

const TournamentUser = mongoose.models.TournamentUser || mongoose.model('TournamentUser', tournamentUserSchema);
export default TournamentUser;
