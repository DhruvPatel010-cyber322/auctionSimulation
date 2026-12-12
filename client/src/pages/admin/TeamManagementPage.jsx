import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Shield,
    Users,
    Coins,
    Lock,
    Unlock,
    RefreshCw,
    Trash2,
    ArrowLeft,
    AlertTriangle,
    CheckCircle2,
    Eye,
    Search,
    Repeat
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import {
    getTeams,
    getSeasonTeamsAndUsers,
    getAdminSeasonDetail,
    getAuctionStatus,
    getRetentionSummary,
    assignSeasonTeam,
    unassignSeasonTeam,
    lockSeasonPlayingXI,
    lockSeasonCaptaincy,
    clearAllSeasonPlayingXI,
    toggleTradingWindow
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import TeamDetailsPanel from '../../components/admin/TeamDetailsPanel';
import { toCr } from '../../utils/formatCurrency';
import { cn } from '../../lib/utils';

const OWNER_FILTERS = ['ALL', 'ASSIGNED', 'AVAILABLE'];

const TeamManagementPage = () => {
    const { selectedParent, selectedSeason, selectedSeasonId } = useAdminContext();

    const [teams, setTeams] = useState([]);
    const [participants, setParticipants] = useState([]);
    const [seasonDetail, setSeasonDetail] = useState(null);
    const [isTradingOpen, setIsTradingOpen] = useState(false);
    const [retentionByCode, setRetentionByCode] = useState({});

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    // UI Filters & Selection
    const [searchQuery, setSearchQuery] = useState('');
    const [ownerFilter, setOwnerFilter] = useState('ALL');
    const [inspectTeamCode, setInspectTeamCode] = useState(null);

    // Confirmation Dialogs for season-wide locks & trading window
    const [confirmAction, setConfirmAction] = useState(null); // { type, title, description, variant, confirmLabel }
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
            const [teamsRes, seasonTeamsRes, detailRes, auctionRes] = await Promise.all([
                getTeams(selectedSeasonId),
                getSeasonTeamsAndUsers(selectedSeasonId),
                getAdminSeasonDetail(selectedSeasonId),
                getAuctionStatus(selectedSeasonId).catch(() => null)
            ]);

            const loadedTeams = Array.isArray(teamsRes) ? teamsRes : [];
            setTeams(loadedTeams);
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
        setSuccessMsg('');
        setInspectTeamCode(null);
        loadTeamWorkspace();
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

    const stats = useMemo(() => {
        const assignedCount = teams.filter((t) => Boolean(t.ownerUsername)).length;
        const totalSigned = teams.reduce((acc, t) => acc + Number(t.squadSize ?? t.playersBought?.length ?? 0), 0);
        const totalRemainingPurse = teams.reduce((acc, t) => acc + Number(t.remainingPurse ?? 0), 0);
        return {
            total: teams.length,
            assignedCount,
            totalSigned,
            totalRemainingPurse
        };
    }, [teams]);

    const filteredTeams = useMemo(() => {
        return teams.filter((t) => {
            const hasOwner = Boolean(t.ownerUsername);
            if (ownerFilter === 'ASSIGNED' && !hasOwner) return false;
            if (ownerFilter === 'AVAILABLE' && hasOwner) return false;
            if (!searchQuery.trim()) return true;
            const q = searchQuery.trim().toLowerCase();
            return (
                String(t.name || '').toLowerCase().includes(q) ||
                String(t.code || '').toLowerCase().includes(q) ||
                String(t.ownerUsername || '').toLowerCase().includes(q)
            );
        });
    }, [teams, ownerFilter, searchQuery]);

    const inspectedTeam = useMemo(() => {
        if (!inspectTeamCode) return null;
        return teams.find((t) => String(t.code || '').toUpperCase() === String(inspectTeamCode).toUpperCase()) || null;
    }, [teams, inspectTeamCode]);

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={Shield}
                title="No Child Season Selected"
                description="Select a Parent Tournament and Child Season in the Context Bar above to inspect franchises strictly for that season."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green/15 border border-admin-green/30 text-admin-green text-xs font-semibold"
                    >
                        <ArrowLeft size={14} /> Open Tournament Directory
                    </Link>
                }
            />
        );
    }

    const maxSquad = activeSeason?.auctionConfig?.maxSquadSize ?? 25;
    const maxOverseas = activeSeason?.auctionConfig?.maxOverseas ?? 8;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                        <StatusBadge label={selectedParent?.name || 'Tournament'} variant="blue" />
                        <StatusBadge
                            label={activeSeason?.seasonName || `Season ${activeSeason?.seasonNumber ?? 1}`}
                            variant="green"
                        />
                        {(activeSeason?.isDefaultLegacy || activeSeason?.usesLegacyCollections) && (
                            <StatusBadge label="Legacy S1" variant="gold" />
                        )}
                        {isEndedOrClosed && <StatusBadge label="Read-Only Historical Season" variant="danger" />}
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Franchise & Squad Administration</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                        Inspect purses, squad composition, overseas quotas, owner assignments, and match-day locks for{' '}
                        <code className="text-slate-300">{selectedSeasonId}</code>.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={loadTeamWorkspace}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 disabled:opacity-50"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
                </button>
            </div>

            {error && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs font-semibold flex items-center gap-2">
                    <CheckCircle2 size={16} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* Stats */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard label="Season Franchises" value={stats.total} subtext="Isolated team records" icon={Shield} accent="blue" />
                <StatCard
                    label="Assigned Owners"
                    value={`${stats.assignedCount} / ${stats.total}`}
                    subtext="Owner slots claimed"
                    icon={Users}
                    accent="green"
                />
                <StatCard label="Players Signed" value={stats.totalSigned} subtext={`Max ${maxSquad} per squad`} icon={Repeat} accent="gold" />
                <StatCard
                    label="Combined Remaining Purse"
                    value={`₹${toCr(stats.totalRemainingPurse)} Cr`}
                    subtext="Across active franchises"
                    icon={Coins}
                    accent="neutral"
                />
            </div>

            {/* Season Locks & Trading Window Bar */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h3 className="text-sm font-bold text-white">Season Squad & Trading Controls</h3>
                    <p className="text-xs text-slate-400">
                        Roster lock and trade settings apply strictly to the selected season.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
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
                            'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-40',
                            activeSeason?.isPlayingXILocked
                                ? 'bg-red-500/15 border-red-500/30 text-red-300'
                                : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/10'
                        )}
                    >
                        {activeSeason?.isPlayingXILocked ? <Lock size={13} /> : <Unlock size={13} />}
                        <span>Playing XI: {activeSeason?.isPlayingXILocked ? 'LOCKED' : 'OPEN'}</span>
                    </button>

                    <button
                        type="button"
                        disabled={isEndedOrClosed}
                        onClick={() =>
                            setConfirmAction({
                                type: 'CAPTAIN_LOCK',
                                title: `${activeSeason?.isCaptaincyLocked ? 'Unlock' : 'Lock'} Captaincy Changes?`,
                                description: `Controls whether team owners can change their Captain / Vice-Captain selections.`,
                                variant: activeSeason?.isCaptaincyLocked ? 'green' : 'gold',
                                confirmLabel: activeSeason?.isCaptaincyLocked ? 'Unlock Captaincy' : 'Lock Captaincy'
                            })
                        }
                        className={cn(
                            'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-40',
                            activeSeason?.isCaptaincyLocked
                                ? 'bg-red-500/15 border-red-500/30 text-red-300'
                                : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/10'
                        )}
                    >
                        {activeSeason?.isCaptaincyLocked ? <Lock size={13} /> : <Unlock size={13} />}
                        <span>Captaincy: {activeSeason?.isCaptaincyLocked ? 'LOCKED' : 'OPEN'}</span>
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
                            'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors disabled:opacity-40',
                            isTradingOpen
                                ? 'bg-admin-green/15 border-admin-green/30 text-admin-green'
                                : 'bg-white/5 border-white/10 text-slate-200 hover:bg-white/10'
                        )}
                    >
                        <Repeat size={13} />
                        <span>Trading: {isTradingOpen ? 'OPEN' : 'CLOSED'}</span>
                    </button>

                    <Link
                        to="/admin/trades"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border bg-white/5 border-white/10 text-slate-200 hover:bg-white/10 transition-colors"
                    >
                        <Eye size={13} />
                        <span>Trade Monitor</span>
                    </Link>

                    <button
                        type="button"
                        disabled={isEndedOrClosed}
                        onClick={() =>
                            setConfirmAction({
                                type: 'CLEAR_XI',
                                title: 'Clear All Playing XI in This Season?',
                                description: 'Resets Playing XI, Captain, and Vice-Captain selections for EVERY team in this season. Cannot be undone.',
                                variant: 'danger',
                                confirmLabel: 'Clear All XI'
                            })
                        }
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 text-red-300 text-xs font-semibold disabled:opacity-40"
                    >
                        <Trash2 size={13} /> Clear All XI
                    </button>
                </div>
            </div>

            {/* Search & Filters */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    {OWNER_FILTERS.map((f) => (
                        <button
                            key={f}
                            type="button"
                            onClick={() => setOwnerFilter(f)}
                            className={cn(
                                'px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors',
                                ownerFilter === f
                                    ? 'bg-admin-green/15 text-admin-green border-admin-green/35'
                                    : 'bg-admin-card text-slate-400 border-white/[0.08] hover:text-white'
                            )}
                        >
                            {f}
                        </button>
                    ))}
                </div>

                <div className="relative w-full sm:w-72">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search teams, code, or owner..."
                        className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-admin-card border border-white/[0.08] text-xs text-white placeholder-slate-500 focus:outline-none focus:border-admin-green/60"
                    />
                </div>
            </div>

            {/* Team Cards Grid */}
            {loading && teams.length === 0 ? (
                <LoadingState label="Loading season franchises..." />
            ) : filteredTeams.length === 0 ? (
                <EmptyState
                    icon={Shield}
                    title="No teams found"
                    description="No franchises match the current filter in this season."
                />
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {filteredTeams.map((t) => {
                        const code = String(t.code || t.id || '').toUpperCase();
                        const squadCount = t.squadSize ?? t.playersBought?.length ?? 0;
                        const overseas = t.overseasCount ?? 0;
                        const isNearSquadLimit = squadCount >= maxSquad;
                        const isNearOverseasLimit = overseas >= maxOverseas;

                        return (
                            <div
                                key={t._id || code}
                                className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 flex flex-col justify-between gap-4 hover:border-white/20 transition-colors"
                            >
                                <div className="space-y-3">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex items-center gap-3 min-w-0">
                                            {t.logo ? (
                                                <img
                                                    src={t.logo}
                                                    alt={t.name}
                                                    className="w-11 h-11 rounded-xl object-contain bg-admin-navy p-1.5 border border-white/10 shrink-0"
                                                />
                                            ) : (
                                                <div className="w-11 h-11 rounded-xl bg-admin-navy border border-white/10 flex items-center justify-center text-xs font-bold text-admin-green shrink-0">
                                                    {code}
                                                </div>
                                            )}
                                            <div className="min-w-0">
                                                <h4 className="text-sm font-bold text-white truncate">{t.name}</h4>
                                                <p className="text-xs text-slate-400 truncate">
                                                    Owner:{' '}
                                                    <span className={t.ownerUsername ? 'text-white font-semibold' : 'text-amber-300'}>
                                                        {t.ownerUsername || 'Unassigned'}
                                                    </span>
                                                </p>
                                            </div>
                                        </div>
                                        <StatusBadge
                                            label={t.ownerUsername ? 'Assigned' : 'Available'}
                                            variant={t.ownerUsername ? 'green' : 'gold'}
                                        />
                                    </div>

                                    <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-admin-navy-light border border-white/[0.06] text-xs tabular-nums">
                                        <div>
                                            <p className="text-[10px] text-slate-400">Purse Left</p>
                                            <p className="font-bold text-white">₹{toCr(t.remainingPurse)} Cr</p>
                                        </div>
                                        <div>
                                            <p className="text-[10px] text-slate-400">Squad</p>
                                            <p className={cn('font-bold', isNearSquadLimit ? 'text-admin-danger' : 'text-white')}>
                                                {squadCount} / {maxSquad}
                                            </p>
                                        </div>
                                        <div>
                                            <p className="text-[10px] text-slate-400">Overseas</p>
                                            <p className={cn('font-bold', isNearOverseasLimit ? 'text-admin-gold' : 'text-white')}>
                                                {overseas} / {maxOverseas}
                                            </p>
                                        </div>
                                    </div>
                                </div>

                                <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
                                    <span className="text-[11px] font-mono text-slate-400">{code}</span>
                                    <button
                                        type="button"
                                        onClick={() => setInspectTeamCode(code)}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold transition-colors"
                                    >
                                        <Eye size={13} /> Inspect Squad & Owner
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            <TeamDetailsPanel
                team={inspectedTeam}
                participants={participants}
                season={activeSeason}
                retentionInfo={inspectedTeam ? retentionByCode[String(inspectedTeam.code || '').toUpperCase()] : null}
                isReadOnly={isEndedOrClosed}
                onAssignOwner={handleAssignOwner}
                onUnassignOwner={handleUnassignOwner}
                onClose={() => setInspectTeamCode(null)}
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
