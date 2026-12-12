import mongoose from 'mongoose';

export const GLOBAL_PLAYER_ROLES = ['Batsman', 'Bowler', 'All-Rounder', 'Wicket Keeper', 'All-rounder'];
export const GLOBAL_PLAYER_STATUSES = ['ACTIVE', 'INACTIVE'];

/**
 * Computes a deterministic compact normalized identity key for duplicate checks.
 */
export function normalizeGlobalPlayerName(rawName) {
    if (!rawName) return '';
    return String(rawName)
        .replace(/\s*\((c|wk|ip|rp|impact\s*player)\)\s*/gi, '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .trim();
}

/**
 * Formats a deterministic canonical Global Player ID code (e.g. GPM-0001).
 */
export function formatGlobalPlayerCode(sequenceNumber) {
    const num = Number(sequenceNumber);
    if (!Number.isInteger(num) || num < 1) {
        return `GPM-${String(Date.now()).slice(-6)}`;
    }
    return `GPM-${String(num).padStart(4, '0')}`;
}

const globalPlayerSchema = new mongoose.Schema({
    globalPlayerId: {
        type: String,
        required: true,
        unique: true,
        trim: true,
        uppercase: true
    },
    legacyPlayerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Player',
        default: null
    },
    legacySrNo: {
        type: Number,
        default: null
    },
    playerId: {
        type: String,
        default: null,
        trim: true
    },
    name: {
        type: String,
        required: true,
        trim: true
    },
    normalizedName: {
        type: String,
        required: true,
        lowercase: true,
        trim: true
    },
    image: {
        type: String,
        default: null,
        trim: true
    },
    country: {
        type: String,
        required: true,
        trim: true
    },
    role: {
        type: String,
        required: true,
        enum: GLOBAL_PLAYER_ROLES
    },
    battingStyle: {
        type: String,
        default: null,
        trim: true
    },
    bowlingStyle: {
        type: String,
        default: null,
        trim: true
    },
    isOverseas: {
        type: Boolean,
        required: true,
        default: false
    },
    basePrice: {
        type: Number,
        required: true,
        default: 0.3,
        min: 0
    },
    set: {
        type: Number,
        default: 1
    },
    battingPositionGroup: {
        type: Number,
        default: null
    },
    position: {
        type: Number,
        default: null
    },
    orgIPLTeam26: {
        type: String,
        default: null,
        trim: true
    },
    status: {
        type: String,
        enum: GLOBAL_PLAYER_STATUSES,
        default: 'ACTIVE'
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    updatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        default: null
    },
    auditLog: [{
        adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        operation: { type: String, required: true },
        reason: { type: String, default: '' },
        before: { type: mongoose.Schema.Types.Mixed, default: null },
        after: { type: mongoose.Schema.Types.Mixed, default: null },
        timestamp: { type: Date, default: Date.now }
    }]
}, {
    timestamps: true
});

globalPlayerSchema.pre('validate', function syncNormalizedName() {
    if (this.name) {
        this.normalizedName = normalizeGlobalPlayerName(this.name);
    }
    if (this.playerId !== undefined && (this.playerId === null || String(this.playerId).trim() === '')) {
        this.playerId = null;
    }
    if (this.country && (this.isOverseas === undefined || this.isOverseas === null)) {
        const lower = String(this.country).trim().toLowerCase();
        this.isOverseas = lower !== 'india' && lower !== 'ind';
    }
});

globalPlayerSchema.index(
    { legacyPlayerId: 1 },
    { unique: true, partialFilterExpression: { legacyPlayerId: { $type: 'objectId' } } }
);
globalPlayerSchema.index(
    { legacySrNo: 1 },
    { unique: true, partialFilterExpression: { legacySrNo: { $type: 'number' } } }
);
globalPlayerSchema.index(
    { playerId: 1 },
    { unique: true, partialFilterExpression: { playerId: { $type: 'string' } } }
);
globalPlayerSchema.index({ normalizedName: 1 });
globalPlayerSchema.index({ status: 1, name: 1 });
globalPlayerSchema.index({ status: 1, country: 1, role: 1 });
globalPlayerSchema.index({ isOverseas: 1, status: 1 });

const GlobalPlayer = mongoose.models.GlobalPlayer || mongoose.model('GlobalPlayer', globalPlayerSchema);
export default GlobalPlayer;
