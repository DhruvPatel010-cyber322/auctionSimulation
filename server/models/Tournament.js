import mongoose from 'mongoose';

const tournamentSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        trim: true
    },
    slug: {
        type: String,
        trim: true,
        lowercase: true,
        unique: true,
        sparse: true
    },
    description: {
        type: String,
        trim: true,
        default: ''
    },
    logo: {
        type: String,
        default: null
    },
    config: {
        leagueType: { type: String, trim: true, default: 'IPL' },
        defaultSelectionMode: {
            type: String,
            enum: ['USER_CHOICE', 'ADMIN_ASSIGN'],
            default: 'USER_CHOICE'
        },
        defaultPurse: { type: Number, default: 120 },
        bidDuration: { type: Number, default: 30, min: 1 },
        transitionDuration: { type: Number, default: 5, min: 0 },
        maxSquadSize: { type: Number, default: 25 },
        maxOverseas: { type: Number, default: 8 },
        minSquadSize: { type: Number, default: null, min: 0 },
        maxPurseCeiling: { type: Number, default: null, min: 0 }
    },
    status: {
        type: String,
        enum: ['ACTIVE', 'INACTIVE', 'ARCHIVED'],
        default: 'ACTIVE'
    },
    isActive: {
        type: Boolean,
        default: true
    },
    isParentTournament: {
        type: Boolean,
        default: true
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    allowedUserIds: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }],
    auditLog: [{
        adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        operation: { type: String, required: true },
        reason: { type: String, required: true },
        affectedCollection: { type: String, default: null },
        affectedIds: [{ type: String }],
        before: { type: mongoose.Schema.Types.Mixed, default: null },
        after: { type: mongoose.Schema.Types.Mixed, default: null },
        timestamp: { type: Date, default: Date.now }
    }]
}, {
    timestamps: true
});

tournamentSchema.pre('validate', function normalizeSlug() {
    if (!this.slug && this.name) {
        const base = String(this.name)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
        if (base) {
            this.slug = `${base}-${String(this._id).slice(-6)}`;
        }
    }
});

const Tournament = mongoose.models.Tournament || mongoose.model('Tournament', tournamentSchema);
export default Tournament;
