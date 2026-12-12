import React, { useEffect, useState } from 'react';
import { Shield, UserPlus, UserMinus, Repeat, AlertCircle } from 'lucide-react';
import DetailDrawer from './DetailDrawer';
import StatusBadge from './StatusBadge';
import { toCr } from '../../utils/formatCurrency';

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

    const upperCode = team ? String(team.code || team.id || '').toUpperCase() : '';
    const maxSquad = season?.auctionConfig?.maxSquadSize ?? 25;
    const maxOverseas = season?.auctionConfig?.maxOverseas ?? 8;
    const defaultPurse = team?.totalPurse ?? season?.auctionConfig?.defaultPurse ?? 120;
    const squad = Array.isArray(team?.playersBought) ? team.playersBought : [];
    const ownerParticipant = team
        ? participants.find((p) => p.teamCode && String(p.teamCode).toUpperCase() === upperCode)
        : null;
    const eligibleUsers = team
        ? participants.filter((p) => !p.teamCode || String(p.teamCode).toUpperCase() !== upperCode)
        : [];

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
        <DetailDrawer
            open={Boolean(team)}
            title={team?.name || 'Team Details'}
            subtitle={`Owner: ${team?.ownerUsername || ownerParticipant?.username || 'Unassigned'}`}
            badge={upperCode && <StatusBadge label={upperCode} variant="blue" />}
            widthClass="max-w-2xl"
            onClose={onClose}
        >
            {team && (
                <div className="space-y-6">
                    {error && (
                        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                            <AlertCircle size={15} className="shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    {/* Metrics */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                            <p className="text-xs text-[#64748B]">Remaining</p>
                            <p className="text-base font-semibold text-[#059669] tabular-nums mt-0.5">
                                ₹{toCr(team.remainingPurse)} Cr
                            </p>
                            <p className="text-[11px] text-[#64748B] tabular-nums">of ₹{toCr(defaultPurse)} Cr</p>
                        </div>
                        <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                            <p className="text-xs text-[#64748B]">Total Spent</p>
                            <p className="text-base font-semibold text-[#111827] tabular-nums mt-0.5">
                                ₹{toCr(team.totalSpent ?? 0)} Cr
                            </p>
                        </div>
                        <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                            <p className="text-xs text-[#64748B]">Squad</p>
                            <p className="text-base font-semibold text-[#111827] tabular-nums mt-0.5">
                                {team.squadSize ?? squad.length} / {maxSquad}
                            </p>
                        </div>
                        <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                            <p className="text-xs text-[#64748B]">Overseas</p>
                            <p className="text-base font-semibold text-[#111827] tabular-nums mt-0.5">
                                {team.overseasCount ?? 0} / {maxOverseas}
                            </p>
                        </div>
                    </div>

                    {/* Season 2+ Retention & RTM Summary */}
                    {Number(season?.seasonNumber ?? season?.season ?? 1) >= 2 && retentionInfo && (
                        <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold text-[#111827] inline-flex items-center gap-1.5">
                                    <Repeat size={13} className="text-[#64748B]" /> Retention &amp; RTM
                                </span>
                                <StatusBadge
                                    label={retentionInfo.rtmLocked ? 'Locked' : 'Open'}
                                    variant={retentionInfo.rtmLocked ? 'blue' : 'gold'}
                                />
                            </div>
                            <div className="grid grid-cols-3 gap-3 text-xs pt-1 tabular-nums text-[#64748B]">
                                <div>
                                    Retained: <span className="font-semibold text-[#111827]">{(retentionInfo.retainedPlayers || []).length}</span>
                                </div>
                                <div>
                                    RTM Left: <span className="font-semibold text-[#059669]">{retentionInfo.rtmCardsRemaining ?? 0}</span>
                                </div>
                                <div>
                                    Bonus RTM: <span className="font-semibold text-[#111827]">{retentionInfo.adminBonusRtmCards ?? 0}</span>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Owner Management */}
                    <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                        <div className="flex items-center justify-between gap-2">
                            <h4 className="text-xs font-semibold text-[#111827] inline-flex items-center gap-1.5">
                                <Shield size={13} className="text-[#059669]" /> Franchise Ownership
                            </h4>
                            {ownerParticipant && !isReadOnly && (
                                <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={handleUnassign}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white hover:bg-red-50 border border-[#E2E8F0] hover:border-red-200 text-[#DC2626] text-xs font-medium"
                                >
                                    <UserMinus size={12} /> Unassign {ownerParticipant.username || 'Owner'}
                                </button>
                            )}
                        </div>

                        {isReadOnly ? (
                            <p className="text-xs text-[#64748B]">Ownership changes disabled in historical read-only seasons.</p>
                        ) : (
                            <form onSubmit={handleAssignSubmit} className="flex flex-wrap gap-2">
                                <select
                                    value={selectedUserId}
                                    onChange={(e) => setSelectedUserId(e.target.value)}
                                    className="flex-1 min-w-[200px] bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-xs text-[#111827]"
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
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-xs font-medium"
                                >
                                    <UserPlus size={13} /> {ownerParticipant ? 'Reassign' : 'Assign'}
                                </button>
                            </form>
                        )}
                    </div>

                    {/* Squad Roster */}
                    <div className="space-y-2.5">
                        <h4 className="text-xs font-semibold text-[#111827]">
                            Squad Players ({squad.length})
                        </h4>
                        {squad.length === 0 ? (
                            <div className="p-6 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-center text-xs text-[#64748B]">
                                No players signed to {upperCode} in this season yet.
                            </div>
                        ) : (
                            <div className="overflow-x-auto rounded-lg border border-[#E2E8F0]">
                                <table className="w-full text-left border-collapse text-xs">
                                    <thead>
                                        <tr className="bg-[#F8FAFC] text-[#64748B] border-b border-[#E2E8F0]">
                                            <th className="px-3.5 py-2.5 font-medium">Player</th>
                                            <th className="px-3 py-2.5 font-medium">Role</th>
                                            <th className="px-3 py-2.5 font-medium">Country</th>
                                            <th className="px-3.5 py-2.5 text-right font-medium">Price</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[#E2E8F0]">
                                        {squad.map((p, idx) => (
                                            <tr key={p._id || idx} className="hover:bg-[#F8FAFC]">
                                                <td className="px-3.5 py-2.5 font-medium text-[#111827]">
                                                    <div className="flex items-center gap-1.5">
                                                        <span>{p.name || 'Player'}</span>
                                                        {p.isRetained && <StatusBadge label="Retained" variant="gold" />}
                                                    </div>
                                                </td>
                                                <td className="px-3 py-2.5 text-[#64748B]">{p.role || '—'}</td>
                                                <td className="px-3 py-2.5 text-[#64748B]">{p.country || '—'}</td>
                                                <td className="px-3.5 py-2.5 text-right font-semibold text-[#059669] tabular-nums">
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
            )}
        </DetailDrawer>
    );
};

export default TeamDetailsPanel;
