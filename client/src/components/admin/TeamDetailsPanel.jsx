import React, { useEffect, useState } from 'react';
import { Shield, UserPlus, UserMinus, Repeat, AlertCircle, ArrowLeftRight, CalendarClock } from 'lucide-react';
import DetailDrawer from './DetailDrawer';
import StatusBadge from './StatusBadge';
import { toCr } from '../../utils/formatCurrency';

const TeamDetailsPanel = ({
    team,
    participants = [],
    season = null,
    retentionInfo = null,
    replacements = [],
    canReplacePlayers = false,
    isReadOnly = false,
    onAssignOwner,
    onUnassignOwner,
    onReplacePlayer,
    onCancelPendingReplacement,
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

                    {/* Playing XI Status Summary */}
                    <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-[#111827]">Playing XI Status</span>
                            <span className="tabular-nums text-[#475569]">
                                {(team.playing11 || []).length} / 11 selected
                                {team.captain ? ' · C set' : ' · C unset'}
                                {team.viceCaptain ? ' · VC set' : ' · VC unset'}
                            </span>
                        </div>
                        {(team.lineupReviewRequired || team.captainReassignmentRequired || team.viceCaptainReassignmentRequired) && (
                            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                                {team.lineupReviewReason || 'Lineup review required after player replacement.'}
                            </p>
                        )}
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
                                            {!isReadOnly && canReplacePlayers && (
                                                <th className="px-3 py-2.5 text-right font-medium">Action</th>
                                            )}
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[#E2E8F0]">
                                        {squad.map((p, idx) => {
                                            const pendingOut = replacements.find(
                                                (r) => r.status === 'PENDING' && String(r.outgoingPlayerId) === String(p._id)
                                            );
                                            return (
                                                <tr key={p._id || idx} className="hover:bg-[#F8FAFC]">
                                                    <td className="px-3.5 py-2.5 font-medium text-[#111827]">
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            <span>{p.name || 'Player'}</span>
                                                            {p.isRetained && <StatusBadge label="Retained" variant="gold" />}
                                                            {p.acquiredVia === 'REPLACEMENT' && <StatusBadge label="Replacement" variant="blue" />}
                                                            {pendingOut && (
                                                                <StatusBadge label={`Pending W${pendingOut.effectiveWeek}`} variant="gold" />
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-2.5 text-[#64748B]">{p.role || '—'}</td>
                                                    <td className="px-3 py-2.5 text-[#64748B]">{p.country || '—'}</td>
                                                    <td className="px-3.5 py-2.5 text-right font-semibold text-[#059669] tabular-nums">
                                                        {p.acquiredVia === 'REPLACEMENT'
                                                            ? '₹0 Cr'
                                                            : `₹${toCr(p.retentionPrice ?? p.soldPrice ?? p.basePrice ?? 0)} Cr`}
                                                    </td>
                                                    {!isReadOnly && canReplacePlayers && (
                                                        <td className="px-3 py-2.5 text-right">
                                                            <button
                                                                type="button"
                                                                disabled={Boolean(pendingOut)}
                                                                onClick={() => onReplacePlayer?.(team, p)}
                                                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white hover:bg-emerald-50 border border-[#E2E8F0] hover:border-emerald-300 text-[#059669] text-[11px] font-medium disabled:opacity-40"
                                                                title={pendingOut ? `Pending replacement for Week ${pendingOut.effectiveWeek}` : 'Replace player'}
                                                            >
                                                                <ArrowLeftRight size={11} /> Replace Player
                                                            </button>
                                                        </td>
                                                    )}
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                    {/* Replacement History */}
                    {Array.isArray(replacements) && replacements.length > 0 && (
                        <div className="space-y-2.5">
                            <h4 className="text-xs font-semibold text-[#111827] inline-flex items-center gap-1.5">
                                <CalendarClock size={13} className="text-[#059669]" /> Replacement History ({replacements.length})
                            </h4>
                            <div className="space-y-2">
                                {replacements.map((r) => (
                                    <div key={r._id || r.operationId} className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-1">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <p className="text-xs font-semibold text-[#111827]">
                                                {r.outgoingPlayerName} → {r.incomingPlayerName}
                                            </p>
                                            <div className="flex items-center gap-1.5">
                                                <StatusBadge
                                                    label={`Week ${r.effectiveWeek}`}
                                                    variant="neutral"
                                                />
                                                <StatusBadge
                                                    label={r.status}
                                                    variant={
                                                        r.status === 'APPLIED'
                                                            ? 'green'
                                                            : r.status === 'PENDING'
                                                                ? 'gold'
                                                                : r.status === 'CANCELLED'
                                                                    ? 'neutral'
                                                                    : 'red'
                                                    }
                                                />
                                                {r.status === 'PENDING' && !isReadOnly && onCancelPendingReplacement && (
                                                    <button
                                                        type="button"
                                                        onClick={() => onCancelPendingReplacement(r)}
                                                        className="px-2 py-0.5 rounded border border-red-200 bg-white hover:bg-red-50 text-[10px] font-semibold text-[#DC2626]"
                                                    >
                                                        Cancel
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                        <p className="text-[11px] text-[#64748B]">
                                            Reason: {r.reason}
                                        </p>
                                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-[#64748B] tabular-nums">
                                            <span>Preserved: <strong className="text-[#059669]">{r.historicalContributionPreserved?.total ?? 0} pts</strong></span>
                                            {Number(r.incomingPreJoinPoints || 0) > 0 && (
                                                <span>Excl. pre-join: <strong className="text-amber-700">{r.incomingPreJoinPoints} pts</strong></span>
                                            )}
                                            <span>Purse impact: <strong>₹0 Cr</strong></span>
                                            {r.deferredReason && <span className="text-amber-700">{r.deferredReason}</span>}
                                            {r.cancellationReason && <span className="text-slate-600">Cancelled: {r.cancellationReason}</span>}
                                            {r.failureReason && <span className="text-red-600">Failed: {r.failureReason}</span>}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </DetailDrawer>
    );
};

export default TeamDetailsPanel;
