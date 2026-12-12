import React, { useEffect, useState } from 'react';
import { X, Shield, Users, Globe, Coins, UserPlus, UserMinus, Repeat, AlertCircle } from 'lucide-react';
import StatusBadge from './StatusBadge';
import { toCr } from '../../utils/formatCurrency';

/**
 * Season-scoped Team Details & Ownership Management drawer/modal.
 * Displays squad roster, purse breakdown, overseas usage, Season 2+ retention/RTM summary,
 * and existing owner assignment/unassignment via /seasons/:id/assign-team & /unassign-team.
 */
const TeamDetailsPanel = ({
    team,
    participants = [],
    season = null,
    retentionInfo = null,
    isReadOnly = false,
    onAssignOwner,
    onUnassignOwner,
    onClose
}) => {
    const [selectedUserId, setSelectedUserId] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        setSelectedUserId('');
        setError('');
    }, [team]);

    useEffect(() => {
        if (!team) return;
        const onKey = (e) => {
            if (e.key === 'Escape' && !submitting) onClose?.();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [team, submitting, onClose]);

    if (!team) return null;

    const upperCode = String(team.code || team.id || '').toUpperCase();
    const maxSquad = season?.auctionConfig?.maxSquadSize ?? 25;
    const maxOverseas = season?.auctionConfig?.maxOverseas ?? 8;
    const defaultPurse = team.totalPurse ?? season?.auctionConfig?.defaultPurse ?? 120;
    const squad = Array.isArray(team.playersBought) ? team.playersBought : [];
    const ownerParticipant = participants.find(
        (p) => p.teamCode && String(p.teamCode).toUpperCase() === upperCode
    );
    const eligibleUsers = participants.filter(
        (p) => !p.teamCode || String(p.teamCode).toUpperCase() !== upperCode
    );

    const handleAssignSubmit = async (e) => {
        e.preventDefault();
        if (!selectedUserId) return;
        setSubmitting(true);
        setError('');
        try {
            await onAssignOwner(selectedUserId, upperCode);
            setSelectedUserId('');
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to assign owner.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleUnassign = async () => {
        if (!ownerParticipant) return;
        setSubmitting(true);
        setError('');
        try {
            await onUnassignOwner(ownerParticipant);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to unassign owner.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-end"
            role="dialog"
            aria-modal="true"
            aria-labelledby="team-detail-title"
        >
            <div className="bg-admin-card border-l border-white/10 w-full max-w-2xl h-full overflow-y-auto p-6 space-y-6 shadow-2xl">
                {/* Header */}
                <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-4">
                    <div className="flex items-center gap-3.5 min-w-0">
                        {team.logo ? (
                            <img
                                src={team.logo}
                                alt={team.name}
                                className="w-12 h-12 rounded-2xl object-contain bg-admin-navy p-1.5 border border-white/10 shrink-0"
                            />
                        ) : (
                            <div className="w-12 h-12 rounded-2xl bg-admin-navy border border-white/10 flex items-center justify-center text-admin-green font-bold shrink-0">
                                {upperCode}
                            </div>
                        )}
                        <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h3 id="team-detail-title" className="text-lg font-bold text-white truncate">
                                    {team.name}
                                </h3>
                                <StatusBadge label={upperCode} variant="blue" />
                            </div>
                            <p className="text-xs text-slate-400 mt-0.5">
                                Owner:{' '}
                                <span className="font-semibold text-white">
                                    {team.ownerUsername || ownerParticipant?.username || 'Unassigned'}
                                </span>
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
                        aria-label="Close panel"
                    >
                        <X size={18} />
                    </button>
                </div>

                {error && (
                    <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                        <AlertCircle size={15} className="shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                {/* Metrics Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07]">
                        <p className="text-[10px] font-semibold uppercase text-slate-400 flex items-center gap-1">
                            <Coins size={11} className="text-admin-gold" /> Remaining
                        </p>
                        <p className="text-base font-bold text-white tabular-nums mt-1">
                            ₹{toCr(team.remainingPurse)} Cr
                        </p>
                        <p className="text-[10px] text-slate-500 tabular-nums">of ₹{toCr(defaultPurse)} Cr</p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07]">
                        <p className="text-[10px] font-semibold uppercase text-slate-400">Total Spent</p>
                        <p className="text-base font-bold text-slate-200 tabular-nums mt-1">
                            ₹{toCr(team.totalSpent ?? 0)} Cr
                        </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07]">
                        <p className="text-[10px] font-semibold uppercase text-slate-400 flex items-center gap-1">
                            <Users size={11} className="text-admin-green" /> Squad Size
                        </p>
                        <p className="text-base font-bold text-white tabular-nums mt-1">
                            {team.squadSize ?? squad.length} / {maxSquad}
                        </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07]">
                        <p className="text-[10px] font-semibold uppercase text-slate-400 flex items-center gap-1">
                            <Globe size={11} className="text-blue-400" /> Overseas
                        </p>
                        <p className="text-base font-bold text-white tabular-nums mt-1">
                            {team.overseasCount ?? 0} / {maxOverseas}
                        </p>
                    </div>
                </div>

                {/* Season 2+ Retention & RTM Summary */}
                {Number(season?.seasonNumber ?? season?.season ?? 1) >= 2 && retentionInfo && (
                    <div className="p-4 rounded-2xl bg-admin-navy-light border border-white/[0.08] space-y-2">
                        <div className="flex items-center justify-between">
                            <p className="text-xs font-bold text-admin-gold flex items-center gap-1.5 uppercase tracking-wider">
                                <Repeat size={13} /> Retention & RTM Summary
                            </p>
                            <StatusBadge
                                label={retentionInfo.rtmLocked ? 'Retentions Locked' : 'Retention Open'}
                                variant={retentionInfo.rtmLocked ? 'blue' : 'gold'}
                            />
                        </div>
                        <div className="grid grid-cols-3 gap-3 text-xs pt-1 tabular-nums">
                            <div>
                                <span className="text-slate-400">Retained:</span>{' '}
                                <span className="font-semibold text-white">
                                    {(retentionInfo.retainedPlayers || []).length}
                                </span>
                            </div>
                            <div>
                                <span className="text-slate-400">RTM Cards Left:</span>{' '}
                                <span className="font-semibold text-admin-green">
                                    {retentionInfo.rtmCardsRemaining ?? 0}
                                </span>
                            </div>
                            <div>
                                <span className="text-slate-400">Bonus RTM:</span>{' '}
                                <span className="font-semibold text-white">
                                    {retentionInfo.adminBonusRtmCards ?? 0}
                                </span>
                            </div>
                        </div>
                    </div>
                )}

                {/* Owner Assignment Control */}
                <div className="p-4 rounded-2xl bg-admin-navy-light border border-white/[0.08] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                            <Shield size={13} className="text-admin-green" /> Franchise Ownership
                        </h4>
                        {ownerParticipant && !isReadOnly && (
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={handleUnassign}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-[11px] font-semibold"
                            >
                                <UserMinus size={12} /> Unassign {ownerParticipant.username || 'Owner'}
                            </button>
                        )}
                    </div>

                    {isReadOnly ? (
                        <p className="text-xs text-slate-400">Ownership changes are disabled in read-only closed seasons.</p>
                    ) : (
                        <form onSubmit={handleAssignSubmit} className="flex flex-wrap gap-2">
                            <select
                                value={selectedUserId}
                                onChange={(e) => setSelectedUserId(e.target.value)}
                                className="flex-1 min-w-[200px] bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                            >
                                <option value="">Select season participant to assign...</option>
                                {eligibleUsers.map((u) => (
                                    <option key={u.assignmentId} value={u.userId}>
                                        {u.username || u.name || u.email} {u.teamCode ? `(Currently: ${u.teamCode})` : '(Lobby)'}
                                    </option>
                                ))}
                            </select>
                            <button
                                type="submit"
                                disabled={!selectedUserId || submitting}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 disabled:opacity-40 text-slate-950 text-xs font-bold"
                            >
                                <UserPlus size={13} /> {ownerParticipant ? 'Reassign Owner' : 'Assign Owner'}
                            </button>
                        </form>
                    )}

                    <p className="text-[11px] text-slate-500">
                        Note: Team names and default purses are provisioned from Season configuration; direct franchise renaming is not supported by the backend API.
                    </p>
                </div>

                {/* Squad Players List */}
                <div className="space-y-2.5">
                    <h4 className="text-xs font-bold text-white uppercase tracking-wider">
                        Squad Players ({squad.length})
                    </h4>
                    {squad.length === 0 ? (
                        <div className="p-6 rounded-2xl bg-admin-navy-light border border-white/[0.06] text-center text-xs text-slate-500 italic">
                            No players signed to {upperCode} in this season yet.
                        </div>
                    ) : (
                        <div className="overflow-x-auto rounded-2xl border border-white/[0.08]">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                    <tr className="bg-admin-navy-light text-[10px] uppercase tracking-wider text-slate-400 border-b border-white/[0.07]">
                                        <th className="px-3.5 py-2.5">Player</th>
                                        <th className="px-3 py-2.5">Role</th>
                                        <th className="px-3 py-2.5">Country</th>
                                        <th className="px-3.5 py-2.5 text-right">Price</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-white/[0.06]">
                                    {squad.map((p, idx) => (
                                        <tr key={p._id || idx} className="hover:bg-white/[0.02]">
                                            <td className="px-3.5 py-2.5 font-semibold text-white">
                                                <div className="flex items-center gap-1.5">
                                                    <span>{p.name || 'Player'}</span>
                                                    {p.isRetained && <StatusBadge label="Retained" variant="gold" />}
                                                </div>
                                            </td>
                                            <td className="px-3 py-2.5 text-slate-300">{p.role || '—'}</td>
                                            <td className="px-3 py-2.5 text-slate-400">{p.country || '—'}</td>
                                            <td className="px-3.5 py-2.5 text-right font-semibold text-admin-green tabular-nums">
                                                ₹{toCr(p.retentionPrice ?? p.soldPrice ?? p.basePrice ?? 0)} Cr
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default TeamDetailsPanel;
