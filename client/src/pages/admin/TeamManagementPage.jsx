import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Shield,
    Lock,
    Unlock,
    RefreshCw,
    Trash2,
    ArrowLeft,
    AlertTriangle,
    CheckCircle2,
    Repeat,
    Eye
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import TeamLogo from '../../components/TeamLogo';
import {
    getTeams,
    getSeasonTeamsAndUsers,
    getAdminSeasonDetail,
    getAuctionStatus,
    getRetentionSummary,
    getSeasonReplacements,
    cancelPendingReplacement,
    assignSeasonTeam,
    unassignSeasonTeam,
    lockSeasonPlayingXI,
    lockSeasonCaptaincy,
    clearAllSeasonPlayingXI,
    toggleTradingWindow
} from '../../services/api';
import PageHeader from '../../components/admin/PageHeader';
import DataTable from '../../components/admin/DataTable';
import StatusBadge from '../../components/admin/StatusBadge';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import TeamDetailsPanel from '../../components/admin/TeamDetailsPanel';
import ReplacePlayerModal from '../../components/admin/ReplacePlayerModal';
import { toCr } from '../../utils/formatCurrency';
import { cn } from '../../lib/utils';

const OWNER_FILTERS = ['ALL', 'ASSIGNED', 'AVAILABLE'];

const TeamManagementPage = () => {
    const { selectedParentTournament, selectedSeason, selectedSeasonId } = useAdminContext();

    const [teams, setTeams] = useState([]);
    const [participants, setParticipants] = useState([]);
    const [seasonDetail, setSeasonDetail] = useState(null);
    const [isTradingOpen, setIsTradingOpen] = useState(false);
    const [retentionByCode, setRetentionByCode] = useState({});
    const [replacementsByCode, setReplacementsByCode] = useState({});
    const [replaceTarget, setReplaceTarget] = useState(null);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    const [ownerFilter, setOwnerFilter] = useState('ALL');
    const [inspectTeamCode, setInspectTeamCode] = useState(null);
    const [confirmAction, setConfirmAction] = useState(null);
    const [actionSubmitting, setActionSubmitting] = useState(false);

    const activeSeason = seasonDetail || selectedSeason;
    const isEndedOrClosed =
        activeSeason?.status === 'CLOSED' ||
        activeSeason?.status === 'ARCHIVED' ||
        activeSeason?.seasonPhase === 'SEASON_ENDED';

    const loadTeamWorkspace = useCallback(async () => {
        if (!selectedSeasonId) {
            setTeams([]);
            setParticipants([]);
            setSeasonDetail(null);
            return;
        }
        setLoading(true);
        setError('');
        try {
            const [teamsRes, seasonTeamsRes, detailRes, auctionRes, replRes] = await Promise.all([
                getTeams(selectedSeasonId),
                getSeasonTeamsAndUsers(selectedSeasonId),
                getAdminSeasonDetail(selectedSeasonId),
                getAuctionStatus(selectedSeasonId).catch(() => null),
                getSeasonReplacements(selectedSeasonId).catch(() => ({ replacements: [] }))
            ]);

            const rMap = {};
            for (const r of replRes?.replacements || []) {
                const c = String(r.teamCode || '').toUpperCase();
                if (!rMap[c]) rMap[c] = [];
                rMap[c].push(r);
            }
            setReplacementsByCode(rMap);

            setTeams(Array.isArray(teamsRes) ? teamsRes : []);
            setParticipants(Array.isArray(seasonTeamsRes?.joinedUsers) ? seasonTeamsRes.joinedUsers : []);
            const sObj = detailRes?.season || detailRes?.tournament || null;
            setSeasonDetail(sObj);
            setIsTradingOpen(Boolean(auctionRes?.isTradingOpen));

            const sNum = Number(sObj?.seasonNumber ?? sObj?.season ?? 1);
            if (sNum >= 2) {
                try {
                    const retRes = await getRetentionSummary(selectedSeasonId);
                    const map = {};
                    for (const t of retRes?.teams || []) {
                        map[String(t.code || '').toUpperCase()] = {
                            ...t,
                            rtmLocked: Boolean(retRes.retentionLocked)
                        };
                    }
                    setRetentionByCode(map);
                } catch {
                    setRetentionByCode({});
                }
            } else {
                setRetentionByCode({});
            }
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load season teams.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId]);

    useEffect(() => {
        const t = setTimeout(() => {
            setSuccessMsg('');
            setInspectTeamCode(null);
        }, 0);
        loadTeamWorkspace();
        return () => clearTimeout(t);
    }, [loadTeamWorkspace]);

    const handleAssignOwner = async (userId, teamCode) => {
        if (!selectedSeasonId) throw new Error('No active season selected.');
        await assignSeasonTeam(selectedSeasonId, userId, teamCode);
        setSuccessMsg(`Assigned owner to ${teamCode} cleanly.`);
        await loadTeamWorkspace();
    };

    const handleUnassignOwner = async (participant) => {
        if (!selectedSeasonId) throw new Error('No active season selected.');
        await unassignSeasonTeam(selectedSeasonId, {
            assignmentId: participant.assignmentId,
            userId: participant.userId
        });
        setSuccessMsg(`Removed owner assignment from ${participant.teamCode}.`);
        await loadTeamWorkspace();
    };

    const executeSeasonToggleAction = async () => {
        if (!confirmAction || !selectedSeasonId) return;
        setActionSubmitting(true);
        setError('');
        setSuccessMsg('');
        try {
            if (confirmAction.type === 'XI_LOCK') {
                const next = !activeSeason?.isPlayingXILocked;
                const res = await lockSeasonPlayingXI(selectedSeasonId, next);
                setSuccessMsg(res.message || `Playing XI ${next ? 'locked' : 'unlocked'}.`);
            } else if (confirmAction.type === 'CAPTAIN_LOCK') {
                const next = !activeSeason?.isCaptaincyLocked;
                const res = await lockSeasonCaptaincy(selectedSeasonId, next);
                setSuccessMsg(res.message || `Captaincy selection ${next ? 'locked' : 'unlocked'}.`);
            } else if (confirmAction.type === 'TRADING_TOGGLE') {
                const res = await toggleTradingWindow(selectedSeasonId);
                setIsTradingOpen(Boolean(res?.isTradingOpen));
                setSuccessMsg(`Trading window is now ${res?.isTradingOpen ? 'OPEN' : 'CLOSED'}.`);
            } else if (confirmAction.type === 'CLEAR_XI') {
                const res = await clearAllSeasonPlayingXI(selectedSeasonId);
                setSuccessMsg(res.message || 'Cleared Playing XI for all teams in this season.');
            }
            setConfirmAction(null);
            await loadTeamWorkspace();
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Operation failed.');
        } finally {
            setActionSubmitting(false);
        }
    };

    const filteredTeams = useMemo(() => {
        return teams.filter((t) => {
            const hasOwner = Boolean(t.ownerUsername);
            if (ownerFilter === 'ASSIGNED' && !hasOwner) return false;
            if (ownerFilter === 'AVAILABLE' && hasOwner) return false;
            return true;
        });
    }, [teams, ownerFilter]);

    const inspectedTeam = useMemo(() => {
        if (!inspectTeamCode) return null;
        return teams.find((t) => String(t.code || '').toUpperCase() === String(inspectTeamCode).toUpperCase()) || null;
    }, [teams, inspectTeamCode]);

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={Shield}
                title="No Season Selected"
                description="Select a tournament and season in the top header to inspect teams."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] text-white text-sm font-medium"
                    >
                        <ArrowLeft size={14} /> Open Tournaments
                    </Link>
                }
            />
        );
    }

    const maxSquad = activeSeason?.auctionConfig?.maxSquadSize ?? 25;
    const maxOverseas = activeSeason?.auctionConfig?.maxOverseas ?? 8;

    const columns = [
        {
            key: 'name',
            label: 'Team',
            render: (t) => {
                const code = String(t.code || t.id || '').toUpperCase();
                return (
                    <div className="flex items-center gap-2.5 min-w-0">
                        <TeamLogo
                            team={t}
                            code={code}
                            className="w-8 h-8 rounded-lg object-contain bg-[#F8FAFC] p-1 border border-[#E2E8F0] shrink-0"
                            fallbackClassName="w-8 h-8 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-semibold text-[#111827] shrink-0"
                        />
                        <div className="min-w-0">
                            <p className="font-medium text-[#111827] truncate">{t.name}</p>
                            <p className="text-xs font-mono text-[#64748B]">{code}</p>
                        </div>
                    </div>
                );
            }
        },
        {
            key: 'ownerUsername',
            label: 'Owner',
            render: (t) =>
                t.ownerUsername ? (
                    <span className="text-sm text-[#111827] font-medium">{t.ownerUsername}</span>
                ) : (
                    <span className="text-xs text-[#64748B]">Unassigned</span>
                )
        },
        {
            key: 'remainingPurse',
            label: 'Remaining Purse',
            numeric: true,
            render: (t) => (
                <span className="font-semibold text-[#059669] tabular-nums">
                    ₹{toCr(t.remainingPurse)} Cr
                </span>
            )
        },
        {
            key: 'squadSize',
            label: 'Squad Size',
            numeric: true,
            render: (t) => {
                const count = t.squadSize ?? t.playersBought?.length ?? 0;
                return (
                    <span className={count >= maxSquad ? 'font-semibold text-[#DC2626] tabular-nums' : 'text-[#111827] tabular-nums'}>
                        {count} / {maxSquad}
                    </span>
                );
            }
        },
        {
            key: 'overseasCount',
            label: 'Overseas',
            numeric: true,
            render: (t) => {
                const ov = t.overseasCount ?? 0;
                return (
                    <span className={ov >= maxOverseas ? 'font-semibold text-[#D97706] tabular-nums' : 'text-[#64748B] tabular-nums'}>
                        {ov} / {maxOverseas}
                    </span>
                );
            }
        },
        {
            key: 'status',
            label: 'Status',
            render: (t) => (
                <StatusBadge
                    label={t.ownerUsername ? 'Assigned' : 'Available'}
                    variant={t.ownerUsername ? 'green' : 'neutral'}
                />
            )
        },
        {
            key: 'actions',
            label: '',
            align: 'right',
            render: (t) => {
                const code = String(t.code || t.id || '').toUpperCase();
                return (
                    <button
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            setInspectTeamCode(code);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#059669] hover:text-[#047857]"
                    >
                        <Eye size={13} /> Inspect
                    </button>
                );
            }
        }
    ];

    return (
        <div className="space-y-6">
            <PageHeader
                title="Teams"
                description="Franchise purses, squad limits, owner assignments, and match-day locks."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            disabled={isEndedOrClosed}
                            onClick={() =>
                                setConfirmAction({
                                    type: 'XI_LOCK',
                                    title: `${activeSeason?.isPlayingXILocked ? 'Unlock' : 'Lock'} Playing XI Selections?`,
                                    description: `Team owners ${activeSeason?.isPlayingXILocked ? 'will be able to modify' : 'will be blocked from modifying'} their Playing XI in this season.`,
                                    variant: activeSeason?.isPlayingXILocked ? 'green' : 'gold',
                                    confirmLabel: activeSeason?.isPlayingXILocked ? 'Unlock Playing XI' : 'Lock Playing XI'
                                })
                            }
                            className={cn(
                                'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40',
                                activeSeason?.isPlayingXILocked
                                    ? 'bg-red-50 border-red-200 text-[#DC2626]'
                                    : 'bg-white border-[#E2E8F0] text-[#111827] hover:bg-[#F8FAFC]'
                            )}
                        >
                            {activeSeason?.isPlayingXILocked ? <Lock size={13} /> : <Unlock size={13} />}
                            <span>XI: {activeSeason?.isPlayingXILocked ? 'Locked' : 'Open'}</span>
                        </button>

                        <button
                            type="button"
                            disabled={isEndedOrClosed}
                            onClick={() =>
                                setConfirmAction({
                                    type: 'CAPTAIN_LOCK',
                                    title: `${activeSeason?.isCaptaincyLocked ? 'Unlock' : 'Lock'} Captaincy Changes?`,
                                    description: 'Controls whether owners can update their Captain / Vice-Captain selections.',
                                    variant: activeSeason?.isCaptaincyLocked ? 'green' : 'gold',
                                    confirmLabel: activeSeason?.isCaptaincyLocked ? 'Unlock Captaincy' : 'Lock Captaincy'
                                })
                            }
                            className={cn(
                                'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40',
                                activeSeason?.isCaptaincyLocked
                                    ? 'bg-red-50 border-red-200 text-[#DC2626]'
                                    : 'bg-white border-[#E2E8F0] text-[#111827] hover:bg-[#F8FAFC]'
                            )}
                        >
                            {activeSeason?.isCaptaincyLocked ? <Lock size={13} /> : <Unlock size={13} />}
                            <span>Captaincy: {activeSeason?.isCaptaincyLocked ? 'Locked' : 'Open'}</span>
                        </button>

                        <button
                            type="button"
                            disabled={isEndedOrClosed}
                            onClick={() =>
                                setConfirmAction({
                                    type: 'TRADING_TOGGLE',
                                    title: `${isTradingOpen ? 'Close' : 'Open'} Player Trading Window?`,
                                    description: `Sets trade proposals ${isTradingOpen ? 'disabled' : 'enabled'} across franchises in this season.`,
                                    variant: isTradingOpen ? 'gold' : 'green',
                                    confirmLabel: isTradingOpen ? 'Close Trading' : 'Open Trading'
                                })
                            }
                            className={cn(
                                'inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40',
                                isTradingOpen
                                    ? 'bg-emerald-50 border-emerald-200 text-[#059669]'
                                    : 'bg-white border-[#E2E8F0] text-[#111827] hover:bg-[#F8FAFC]'
                            )}
                        >
                            <Repeat size={13} />
                            <span>Trades: {isTradingOpen ? 'Open' : 'Closed'}</span>
                        </button>

                        <button
                            type="button"
                            disabled={isEndedOrClosed}
                            onClick={() =>
                                setConfirmAction({
                                    type: 'CLEAR_XI',
                                    title: 'Clear All Playing XI in This Season?',
                                    description: 'Resets Playing XI, Captain, and Vice-Captain selections for EVERY team in this season.',
                                    variant: 'danger',
                                    confirmLabel: 'Clear All XI'
                                })
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-red-50 border border-[#E2E8F0] hover:border-red-200 text-[#DC2626] text-xs font-medium disabled:opacity-40"
                        >
                            <Trash2 size={13} /> Clear XI
                        </button>

                        <button
                            type="button"
                            onClick={loadTeamWorkspace}
                            disabled={loading}
                            className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#111827] disabled:opacity-50"
                            title="Refresh teams"
                        >
                            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        </button>
                    </div>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                    <CheckCircle2 size={15} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            <DataTable
                columns={columns}
                data={filteredTeams}
                keyField="code"
                loading={loading && teams.length === 0}
                searchable
                searchPlaceholder="Search team, code, or owner..."
                searchKeys={['name', 'code', 'ownerUsername']}
                onRowClick={(t) => setInspectTeamCode(String(t.code || t.id || '').toUpperCase())}
                headerActions={
                    <div className="flex items-center gap-1 bg-white border border-[#E2E8F0] rounded-lg p-0.5">
                        {OWNER_FILTERS.map((f) => (
                            <button
                                key={f}
                                type="button"
                                onClick={() => setOwnerFilter(f)}
                                className={cn(
                                    'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                                    ownerFilter === f
                                        ? 'bg-[#059669] text-white'
                                        : 'text-[#64748B] hover:text-[#111827]'
                                )}
                            >
                                {f}
                            </button>
                        ))}
                    </div>
                }
                emptyTitle="No teams found"
                emptyDescription="No franchises match the current filter in this season."
            />

            <TeamDetailsPanel
                team={inspectedTeam}
                participants={participants}
                season={activeSeason}
                retentionInfo={inspectedTeam ? retentionByCode[String(inspectedTeam.code || '').toUpperCase()] : null}
                replacements={inspectedTeam ? (replacementsByCode[String(inspectedTeam.code || '').toUpperCase()] || []) : []}
                canReplacePlayers={
                    !isEndedOrClosed &&
                    ['AUCTION_ENDED', 'TOURNAMENT_UPCOMING', 'TOURNAMENT_IN_PROGRESS'].includes(activeSeason?.seasonPhase)
                }
                isReadOnly={isEndedOrClosed}
                onAssignOwner={handleAssignOwner}
                onUnassignOwner={handleUnassignOwner}
                onReplacePlayer={(t, p) => setReplaceTarget({ team: t, player: p })}
                onCancelPendingReplacement={async (r) => {
                    try {
                        await cancelPendingReplacement(selectedSeasonId, r._id, 'Cancelled by admin from Team Inspect');
                        setSuccessMsg(`Cancelled pending replacement for ${r.outgoingPlayerName} → ${r.incomingPlayerName}.`);
                        await loadTeamWorkspace();
                    } catch (err) {
                        setError(err?.response?.data?.message || err?.message || 'Failed to cancel pending replacement.');
                    }
                }}
                onClose={() => setInspectTeamCode(null)}
            />

            <ReplacePlayerModal
                open={Boolean(replaceTarget)}
                tournamentName={selectedParentTournament?.name || activeSeason?.parentTournamentName || null}
                season={activeSeason}
                team={replaceTarget?.team || null}
                outgoingPlayer={replaceTarget?.player || null}
                onClose={() => setReplaceTarget(null)}
                onSuccess={async (res) => {
                    setReplaceTarget(null);
                    setSuccessMsg(res?.message || 'Player replacement saved.');
                    await loadTeamWorkspace();
                }}
            />

            <ConfirmDialog
                open={Boolean(confirmAction)}
                title={confirmAction?.title || 'Confirm'}
                description={confirmAction?.description || ''}
                confirmLabel={confirmAction?.confirmLabel || 'Confirm'}
                variant={confirmAction?.variant || 'gold'}
                loading={actionSubmitting}
                onConfirm={executeSeasonToggleAction}
                onCancel={() => setConfirmAction(null)}
            />
        </div>
    );
};

export default TeamManagementPage;
