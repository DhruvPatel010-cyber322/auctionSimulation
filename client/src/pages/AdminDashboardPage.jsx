import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
    Trophy,
    Layers,
    PlayCircle,
    Clock,
    CheckCircle2,
    Plus,
    ArrowRight,
    RefreshCw,
    Edit2,
    Sliders,
    Activity,
    AlertTriangle
} from 'lucide-react';
import { useAdminContext } from '../components/admin/AdminContext';
import StatCard from '../components/admin/StatCard';
import StatusBadge from '../components/admin/StatusBadge';
import DataTable from '../components/admin/DataTable';
import EmptyState from '../components/admin/EmptyState';
import LoadingState from '../components/admin/LoadingState';
import CreateParentTournamentModal from '../components/admin/CreateParentTournamentModal';
import EditParentTournamentModal from '../components/EditParentTournamentModal';

const AdminDashboardPage = () => {
    const navigate = useNavigate();
    const {
        parentTournaments,
        autoMatchStatus,
        selectedParent,
        loading,
        error,
        refreshContext
    } = useAdminContext();

    const [showCreateModal, setShowCreateModal] = useState(false);
    const [editingParent, setEditingParent] = useState(null);

    const todayLabel = useMemo(
        () =>
            new Date().toLocaleDateString('en-IN', {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                year: 'numeric'
            }),
        []
    );

    const { stats, allSeasons } = useMemo(() => {
        const seasonsList = [];
        let activeParents = 0;
        let activeSeasons = 0;
        let upcomingSeasons = 0;
        let completedSeasons = 0;

        for (const p of parentTournaments) {
            if ((p.status || 'ACTIVE') === 'ACTIVE') activeParents += 1;
            for (const s of p.seasons || []) {
                const phase = s.seasonPhase || 'NOT_STARTED';
                const status = s.status || 'OPEN';
                const isEnded = status === 'CLOSED' || status === 'ARCHIVED' || phase === 'SEASON_ENDED';
                const isUpcoming = !isEnded && phase === 'NOT_STARTED';

                if (isEnded) completedSeasons += 1;
                else if (isUpcoming) upcomingSeasons += 1;
                else activeSeasons += 1;

                seasonsList.push({
                    ...s,
                    parentTournamentId: p._id,
                    parentTournamentName: p.name
                });
            }
        }

        return {
            stats: {
                totalParents: parentTournaments.length,
                activeParents,
                totalSeasons: seasonsList.length,
                activeSeasons,
                upcomingSeasons,
                completedSeasons
            },
            allSeasons: seasonsList
        };
    }, [parentTournaments]);

    const matchBadgeVariant = useMemo(() => {
        if (!autoMatchStatus?.available) return 'gold';
        if (autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE') return 'danger';
        if (autoMatchStatus.derivedMatchStatus === 'TOURNAMENT IN PROGRESS') return 'green';
        if (autoMatchStatus.derivedMatchStatus === 'TOURNAMENT COMPLETED') return 'blue';
        return 'neutral';
    }, [autoMatchStatus]);

    const seasonColumns = useMemo(
        () => [
            {
                key: 'seasonName',
                label: 'Season',
                render: (s) => {
                    const num = s.seasonNumber ?? s.season ?? 1;
                    return (
                        <div className="flex items-center gap-2">
                            <span className="px-2 py-0.5 rounded-lg bg-admin-navy border border-white/10 text-[11px] font-bold text-admin-green tabular-nums">
                                S{num}
                            </span>
                            <div className="min-w-0">
                                <p className="font-semibold text-white truncate max-w-[200px]">
                                    {s.seasonName || `Season ${num}`}
                                </p>
                                {(s.isDefaultLegacy || s.usesLegacyCollections) && (
                                    <span className="text-[10px] font-semibold text-amber-300">Legacy S1 Collections</span>
                                )}
                            </div>
                        </div>
                    );
                }
            },
            {
                key: 'parentTournamentName',
                label: 'Parent Tournament',
                render: (s) => <span className="font-medium text-slate-300">{s.parentTournamentName}</span>
            },
            {
                key: 'seasonPhase',
                label: 'Season Phase',
                render: (s) => <StatusBadge phase={s.seasonPhase || 'NOT_STARTED'} />
            },
            {
                key: 'status',
                label: 'Lifecycle',
                render: (s) => <StatusBadge lifecycle={s.status || 'OPEN'} />
            },
            {
                key: 'matchStatus',
                label: 'Auto IPL Match Feed',
                render: () =>
                    autoMatchStatus?.available ? (
                        <StatusBadge
                            label={autoMatchStatus.derivedMatchStatus}
                            variant={matchBadgeVariant}
                            pulse={autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE'}
                        />
                    ) : (
                        <StatusBadge label="Unavailable" variant="neutral" />
                    )
            },
            {
                key: 'actions',
                label: 'Workspace',
                align: 'right',
                render: (s) => (
                    <Link
                        to={`/admin/seasons/${s._id}`}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold transition-colors"
                    >
                        <span>Open</span>
                        <ArrowRight size={13} />
                    </Link>
                )
            }
        ],
        [autoMatchStatus, matchBadgeVariant]
    );

    if (loading && parentTournaments.length === 0) {
        return <LoadingState fullScreen label="Loading League Control Center..." />;
    }

    return (
        <div className="space-y-6">
            {/* A. Welcome Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                        <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                            League Operations Dashboard
                        </h2>
                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-admin-navy border border-white/10 text-slate-300">
                            {todayLabel}
                        </span>
                    </div>
                    <p className="mt-1 text-sm text-slate-400">
                        Manage independent parent competitions, isolated child seasons, and live match telemetry.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => refreshContext(true)}
                        disabled={loading}
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 transition-colors disabled:opacity-50"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        <span>Refresh</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowCreateModal(true)}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 text-slate-950 text-xs font-bold transition-colors"
                    >
                        <Plus size={15} />
                        <span>Create Tournament</span>
                    </button>
                </div>
            </div>

            {/* Unavailable Warning if API failed */}
            {error && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <AlertTriangle size={16} className="shrink-0" />
                        <span>Data unavailable: {error}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => refreshContext(true)}
                        className="px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-white"
                    >
                        Retry
                    </button>
                </div>
            )}

            {/* B. Overview Statistics */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
                <StatCard
                    label="Parent Tournaments"
                    value={error && parentTournaments.length === 0 ? '—' : stats.totalParents}
                    subtext="Total competitions"
                    icon={Trophy}
                    accent="gold"
                />
                <StatCard
                    label="Active Tournaments"
                    value={error && parentTournaments.length === 0 ? '—' : stats.activeParents}
                    subtext="Status = ACTIVE"
                    icon={Activity}
                    accent="green"
                />
                <StatCard
                    label="Total Seasons"
                    value={error && parentTournaments.length === 0 ? '—' : stats.totalSeasons}
                    subtext="Across all leagues"
                    icon={Layers}
                    accent="blue"
                />
                <StatCard
                    label="Active Seasons"
                    value={error && parentTournaments.length === 0 ? '—' : stats.activeSeasons}
                    subtext="Retention / Auction / Live"
                    icon={PlayCircle}
                    accent="green"
                />
                <StatCard
                    label="Upcoming Seasons"
                    value={error && parentTournaments.length === 0 ? '—' : stats.upcomingSeasons}
                    subtext="Not started yet"
                    icon={Clock}
                    accent="gold"
                />
                <StatCard
                    label="Completed Seasons"
                    value={error && parentTournaments.length === 0 ? '—' : stats.completedSeasons}
                    subtext="Ended / Read-only"
                    icon={CheckCircle2}
                    accent="neutral"
                />
            </div>

            {/* E. Quick Actions */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h3 className="text-sm font-bold text-white">Quick Actions</h3>
                    <p className="text-xs text-slate-400">
                        Jump straight to tournament setup, child season creation, or existing live operations.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => setShowCreateModal(true)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold transition-colors"
                    >
                        <Plus size={14} /> Create Tournament
                    </button>
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold transition-colors"
                    >
                        <Trophy size={14} /> Manage Tournaments
                    </Link>
                    {selectedParent?._id && (
                        <Link
                            to={`/admin/tournaments/${selectedParent._id}/seasons`}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-blue-300 text-xs font-semibold transition-colors"
                        >
                            <Layers size={14} /> Create Season ({selectedParent.name})
                        </Link>
                    )}
                    <Link
                        to="/admin/operations"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-semibold transition-colors"
                    >
                        <Sliders size={14} /> Operations Console (Auction / Teams / Weeks)
                    </Link>
                </div>
            </div>

            {/* C. Active Tournaments Section */}
            <div className="space-y-3">
                <div className="flex items-center justify-between">
                    <h3 className="text-base font-bold text-white">Tournaments</h3>
                    <Link
                        to="/admin/tournaments"
                        className="text-xs font-semibold text-admin-green hover:text-emerald-300 inline-flex items-center gap-1"
                    >
                        <span>View Full Directory</span>
                        <ArrowRight size={13} />
                    </Link>
                </div>

                {parentTournaments.length === 0 ? (
                    <EmptyState
                        icon={Trophy}
                        title="No parent tournaments created yet"
                        description="Create your first competition league to begin adding isolated seasons, teams, and auctions."
                        action={
                            <button
                                type="button"
                                onClick={() => setShowCreateModal(true)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 text-slate-950 text-xs font-bold"
                            >
                                <Plus size={14} /> Create First Tournament
                            </button>
                        }
                    />
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                        {parentTournaments.map((p) => {
                            const seasons = p.seasons || [];
                            const activeSeason =
                                seasons.find((s) => !['CLOSED', 'ARCHIVED'].includes(s.status) && s.seasonPhase !== 'SEASON_ENDED') ||
                                p.latestSeason ||
                                null;

                            return (
                                <div
                                    key={p._id}
                                    className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 flex flex-col justify-between gap-4 hover:border-white/20 transition-colors"
                                >
                                    <div className="space-y-3">
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex items-center gap-3 min-w-0">
                                                {p.logo ? (
                                                    <img
                                                        src={p.logo}
                                                        alt={p.name}
                                                        className="w-10 h-10 rounded-xl object-cover border border-white/10 shrink-0"
                                                    />
                                                ) : (
                                                    <div className="w-10 h-10 rounded-xl bg-admin-navy border border-white/10 flex items-center justify-center text-admin-gold shrink-0">
                                                        <Trophy size={18} />
                                                    </div>
                                                )}
                                                <div className="min-w-0">
                                                    <h4 className="text-sm font-bold text-white truncate">{p.name}</h4>
                                                    <p className="text-[11px] text-slate-400 tabular-nums">
                                                        {p.seasonsCount ?? seasons.length} Season(s)
                                                    </p>
                                                </div>
                                            </div>
                                            <StatusBadge
                                                label={p.status || 'ACTIVE'}
                                                variant={
                                                    (p.status || 'ACTIVE') === 'ACTIVE'
                                                        ? 'green'
                                                        : p.status === 'INACTIVE'
                                                        ? 'gold'
                                                        : 'neutral'
                                                }
                                            />
                                        </div>

                                        {p.description && (
                                            <p className="text-xs text-slate-400 line-clamp-2">{p.description}</p>
                                        )}

                                        <div className="p-3 rounded-xl bg-admin-navy-light border border-white/[0.06] flex items-center justify-between gap-2 text-xs">
                                            <span className="text-slate-400">Current / Latest Season</span>
                                            {activeSeason ? (
                                                <span className="font-semibold text-white truncate max-w-[160px]">
                                                    S{activeSeason.seasonNumber ?? activeSeason.season ?? 1}:{' '}
                                                    {activeSeason.seasonName || `Season ${activeSeason.seasonNumber ?? 1}`}
                                                </span>
                                            ) : (
                                                <span className="text-slate-500 italic">None created</span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
                                        <button
                                            type="button"
                                            onClick={() => setEditingParent(p)}
                                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-xs font-semibold transition-colors"
                                        >
                                            <Edit2 size={12} /> Edit
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => navigate(`/admin/tournaments/${p._id}/seasons`)}
                                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold transition-colors"
                                        >
                                            <Layers size={13} /> Open Seasons
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* D. Season Activity Section */}
            <div className="space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                    <div>
                        <h3 className="text-base font-bold text-white">Season Activity</h3>
                        <p className="text-xs text-slate-400">
                            Admin phase, technical lifecycle status, and external IPL match telemetry shown independently.
                        </p>
                    </div>
                </div>

                <DataTable
                    columns={seasonColumns}
                    data={allSeasons}
                    searchable
                    searchPlaceholder="Filter seasons or parent tournaments..."
                    searchKeys={['seasonName', 'parentTournamentName', 'seasonPhase', 'status']}
                    emptyTitle="No seasons yet"
                    emptyDescription="Open any parent tournament to create its first child season."
                />
            </div>

            <CreateParentTournamentModal
                open={showCreateModal}
                onClose={() => setShowCreateModal(false)}
                onCreated={async (created) => {
                    await refreshContext(true);
                    if (created?._id) {
                        navigate(`/admin/tournaments/${created._id}/seasons`);
                    }
                }}
            />

            {editingParent && (
                <EditParentTournamentModal
                    tournament={editingParent}
                    onClose={() => setEditingParent(null)}
                    onSaved={() => refreshContext(true)}
                />
            )}
        </div>
    );
};

export default AdminDashboardPage;
