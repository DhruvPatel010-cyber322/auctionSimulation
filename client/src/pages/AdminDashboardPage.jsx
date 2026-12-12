import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
    Trophy,
    Layers,
    PlayCircle,
    CheckCircle2,
    Plus,
    ArrowRight,
    Edit2,
    AlertTriangle,
    Gavel,
    Users,
    Shield
} from 'lucide-react';
import { useAdminContext } from '../components/admin/AdminContext';
import { getAdminActivityLogs, getTeams, getPlayers } from '../services/api';
import PageHeader from '../components/admin/PageHeader';
import StatCard from '../components/admin/StatCard';
import StatusBadge from '../components/admin/StatusBadge';
import DataTable from '../components/admin/DataTable';
import Tabs from '../components/admin/Tabs';
import EmptyState from '../components/admin/EmptyState';
import LoadingState from '../components/admin/LoadingState';
import CreateParentTournamentModal from '../components/admin/CreateParentTournamentModal';
import EditParentTournamentModal from '../components/EditParentTournamentModal';

const AdminDashboardPage = () => {
    const navigate = useNavigate();
    const {
        parentTournaments,
        selectedParent,
        selectedSeason,
        selectedSeasonId,
        loading,
        error,
        refreshContext
    } = useAdminContext();

    const [activeTab, setActiveTab] = useState('SEASONS');
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [editingParent, setEditingParent] = useState(null);

    const [seasonCounts, setSeasonCounts] = useState({ seasonId: null, teams: null, players: null });
    const [recentActivity, setRecentActivity] = useState([]);

    useEffect(() => {
        let cancelled = false;
        if (!selectedSeasonId) {
            return undefined;
        }
        Promise.all([
            getTeams(selectedSeasonId).catch(() => null),
            getPlayers({}, selectedSeasonId).catch(() => null)
        ]).then(([teamsRes, playersRes]) => {
            if (cancelled) return;
            setSeasonCounts({
                seasonId: selectedSeasonId,
                teams: Array.isArray(teamsRes) ? teamsRes.length : null,
                players: Array.isArray(playersRes) ? playersRes.length : null
            });
        });
        return () => {
            cancelled = true;
        };
    }, [selectedSeasonId]);

    const seasonTeamsCount = selectedSeasonId && seasonCounts.seasonId === selectedSeasonId ? seasonCounts.teams : null;
    const seasonPlayersCount = selectedSeasonId && seasonCounts.seasonId === selectedSeasonId ? seasonCounts.players : null;

    useEffect(() => {
        let cancelled = false;
        getAdminActivityLogs({ limit: 8 })
            .then((res) => {
                if (cancelled) return;
                setRecentActivity(Array.isArray(res?.logs) ? res.logs : []);
            })
            .catch(() => {
                if (!cancelled) setRecentActivity([]);
            });
        return () => {
            cancelled = true;
        };
    }, [parentTournaments]);

    const { stats, allSeasons } = useMemo(() => {
        const seasonsList = [];
        let activeSeasons = 0;
        let upcomingSeasons = 0;
        let completedSeasons = 0;

        for (const p of parentTournaments) {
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
                totalSeasons: seasonsList.length,
                activeSeasons,
                upcomingSeasons,
                completedSeasons
            },
            allSeasons: seasonsList
        };
    }, [parentTournaments]);

    const pendingActions = useMemo(() => {
        const items = [];
        if (parentTournaments.length === 0) {
            items.push({
                label: 'Create your first parent tournament to initialize a league.',
                to: '/admin/tournaments',
                cta: 'Create Tournament'
            });
            return items;
        }
        if (selectedParent && (selectedParent.seasons || []).length === 0) {
            items.push({
                label: `Add the first season inside "${selectedParent.name}".`,
                to: `/admin/tournaments/${selectedParent._id}/seasons`,
                cta: 'Create Season'
            });
        }
        if (selectedSeason) {
            const sNum = Number(selectedSeason.seasonNumber ?? selectedSeason.season ?? 1);
            const phase = selectedSeason.seasonPhase || 'NOT_STARTED';
            const isClosed = ['CLOSED', 'ARCHIVED'].includes(selectedSeason.status) || phase === 'SEASON_ENDED';

            if (!isClosed) {
                if (sNum >= 2 && !selectedSeason.retentionLocked) {
                    items.push({
                        label: 'Lock Retention & RTM allocations before starting the Season auction.',
                        to: '/admin/retention',
                        cta: 'Open Retention'
                    });
                }
                if (phase === 'NOT_STARTED' || phase === 'AUCTION_STARTED') {
                    items.push({
                        label: 'Launch or monitor the Live Auction room for the selected season.',
                        to: '/admin/auction',
                        cta: 'Live Auction'
                    });
                }
                if (phase === 'TOURNAMENT_IN_PROGRESS' || phase === 'TOURNAMENT_UPCOMING') {
                    items.push({
                        label: 'Manage weekly Playing XI snapshots and score finalization.',
                        to: '/admin/points',
                        cta: 'Points & Weeks'
                    });
                }
            }
        }
        return items;
    }, [parentTournaments.length, selectedParent, selectedSeason]);

    const seasonColumns = useMemo(
        () => [
            {
                key: 'seasonName',
                label: 'Season',
                render: (s) => {
                    const num = s.seasonNumber ?? s.season ?? 1;
                    return (
                        <div className="flex items-center gap-2.5">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-xs font-semibold text-[#111827] tabular-nums">
                                S{num}
                            </span>
                            <span className="font-medium text-[#111827]">
                                {s.seasonName || `Season ${num}`}
                            </span>
                        </div>
                    );
                }
            },
            {
                key: 'parentTournamentName',
                label: 'Tournament',
                render: (s) => <span className="text-[#64748B]">{s.parentTournamentName}</span>
            },
            {
                key: 'seasonPhase',
                label: 'Phase',
                render: (s) => <StatusBadge phase={s.seasonPhase || 'NOT_STARTED'} />
            },
            {
                key: 'status',
                label: 'Status',
                render: (s) => <StatusBadge lifecycle={s.status || 'OPEN'} />
            },
            {
                key: 'actions',
                label: '',
                align: 'right',
                render: (s) => (
                    <Link
                        to={`/admin/seasons/${s._id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#059669] hover:text-[#047857]"
                    >
                        <span>Open</span>
                        <ArrowRight size={13} />
                    </Link>
                )
            }
        ],
        []
    );

    const tournamentColumns = useMemo(
        () => [
            {
                key: 'name',
                label: 'Tournament',
                render: (t) => (
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-[#059669] shrink-0">
                            <Trophy size={15} />
                        </div>
                        <span className="font-medium text-[#111827]">{t.name}</span>
                    </div>
                )
            },
            {
                key: 'status',
                label: 'Status',
                render: (t) => {
                    const st = t.status || 'ACTIVE';
                    return (
                        <StatusBadge
                            label={st}
                            variant={st === 'ACTIVE' ? 'green' : st === 'INACTIVE' ? 'gold' : 'neutral'}
                        />
                    );
                }
            },
            {
                key: 'seasonsCount',
                label: 'Seasons',
                numeric: true,
                render: (t) => (
                    <span className="text-sm text-[#111827] tabular-nums">
                        {t.seasonsCount ?? (t.seasons || []).length}
                    </span>
                )
            },
            {
                key: 'actions',
                label: '',
                align: 'right',
                render: (t) => (
                    <div className="inline-flex items-center gap-3">
                        <button
                            type="button"
                            onClick={() => setEditingParent(t)}
                            className="text-xs font-medium text-[#64748B] hover:text-[#111827] inline-flex items-center gap-1"
                        >
                            <Edit2 size={12} /> Edit
                        </button>
                        <Link
                            to={`/admin/tournaments/${t._id}/seasons`}
                            className="text-xs font-medium text-[#059669] hover:text-[#047857] inline-flex items-center gap-1"
                        >
                            <span>Seasons</span>
                            <ArrowRight size={13} />
                        </Link>
                    </div>
                )
            }
        ],
        []
    );

    if (loading && parentTournaments.length === 0) {
        return <LoadingState fullScreen label="Loading administration overview..." />;
    }

    const tabs = [
        { id: 'SEASONS', label: 'All Seasons', count: allSeasons.length },
        { id: 'TOURNAMENTS', label: 'Tournaments', count: parentTournaments.length },
        ...(recentActivity.length > 0
            ? [{ id: 'ACTIVITY', label: 'Recent Activity', count: recentActivity.length }]
            : [])
    ];

    return (
        <div className="space-y-6">
            <PageHeader
                title="League Overview"
                description="Monitor competitions, active season progress, and pending operational tasks."
                actions={
                    <button
                        type="button"
                        onClick={() => setShowCreateModal(true)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium transition-colors"
                    >
                        <Plus size={16} />
                        <span>Create Tournament</span>
                    </button>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <AlertTriangle size={16} className="shrink-0" />
                        <span>Unable to load overview data: {error}</span>
                    </div>
                    <button
                        type="button"
                        onClick={() => refreshContext(true)}
                        className="px-3 py-1 rounded bg-white border border-red-200 text-[#DC2626] font-medium"
                    >
                        Retry
                    </button>
                </div>
            )}

            {/* 4 Key Summary Metrics */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    label="Tournaments"
                    value={error && parentTournaments.length === 0 ? '—' : stats.totalParents}
                    subtext="Parent competitions"
                    icon={Trophy}
                    accent="gold"
                />
                <StatCard
                    label="Active Seasons"
                    value={error && parentTournaments.length === 0 ? '—' : stats.activeSeasons}
                    subtext="In progress"
                    icon={PlayCircle}
                    accent="green"
                />
                <StatCard
                    label="Team Participation"
                    value={seasonTeamsCount ?? '—'}
                    subtext={selectedSeason ? 'Teams in selected season' : 'Select a season'}
                    icon={Shield}
                    accent="blue"
                />
                <StatCard
                    label="Season Player Pool"
                    value={seasonPlayersCount ?? '—'}
                    subtext={selectedSeason ? 'Eligible players' : `${stats.completedSeasons} completed seasons`}
                    icon={Users}
                    accent="neutral"
                />
            </div>

            {/* Selected Season Progress + Pending Actions */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-lg p-5 flex flex-col justify-between gap-4">
                    {selectedSeason ? (
                        <>
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                    <p className="text-xs font-medium text-[#64748B]">Selected Season Progress</p>
                                    <h3 className="text-base font-semibold text-[#111827] mt-1">
                                        {selectedParent?.name} · {selectedSeason.seasonName || `Season ${selectedSeason.seasonNumber ?? 1}`}
                                    </h3>
                                </div>
                                <div className="flex items-center gap-2">
                                    <StatusBadge phase={selectedSeason.seasonPhase || 'NOT_STARTED'} />
                                    <StatusBadge lifecycle={selectedSeason.status || 'OPEN'} />
                                </div>
                            </div>

                            <div className="grid grid-cols-3 gap-3 py-3 border-y border-[#E2E8F0] text-xs">
                                <div>
                                    <span className="text-[#64748B]">Access Code</span>
                                    <p className="font-mono font-semibold text-[#111827] mt-0.5">
                                        {selectedSeason.accessCode || '—'}
                                    </p>
                                </div>
                                <div>
                                    <span className="text-[#64748B]">Selection Mode</span>
                                    <p className="font-medium text-[#111827] mt-0.5">
                                        {selectedSeason.selectionMode || 'USER_CHOICE'}
                                    </p>
                                </div>
                                <div>
                                    <span className="text-[#64748B]">Collections</span>
                                    <p className="font-medium text-[#111827] mt-0.5">
                                        {selectedSeason.usesLegacyCollections ? 'Legacy S1' : 'Isolated S2+'}
                                    </p>
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2.5">
                                <Link
                                    to={`/admin/seasons/${selectedSeasonId}`}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-xs font-medium transition-colors"
                                >
                                    <span>Open Season Workspace</span>
                                    <ArrowRight size={13} />
                                </Link>
                                <Link
                                    to="/admin/auction"
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-xs font-medium transition-colors"
                                >
                                    <Gavel size={13} className="text-[#64748B]" />
                                    <span>Live Auction</span>
                                </Link>
                                <Link
                                    to="/admin/teams"
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-xs font-medium transition-colors"
                                >
                                    <Shield size={13} className="text-[#64748B]" />
                                    <span>Teams</span>
                                </Link>
                            </div>
                        </>
                    ) : (
                        <EmptyState
                            icon={Layers}
                            title="No Active Season Selected"
                            description="Select a tournament and season from the header, or open Tournaments to create one."
                            className="border-0 p-4"
                        />
                    )}
                </div>

                <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-[#111827]">Pending Tasks</h3>
                    {pendingActions.length === 0 ? (
                        <div className="py-6 text-center text-xs text-[#64748B] flex flex-col items-center gap-2">
                            <CheckCircle2 size={20} className="text-[#059669]" />
                            <span>No urgent pending tasks for the selected season.</span>
                        </div>
                    ) : (
                        <div className="divide-y divide-[#E2E8F0]">
                            {pendingActions.map((task, idx) => (
                                <div key={idx} className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
                                    <p className="text-xs text-[#111827] leading-relaxed">{task.label}</p>
                                    <Link
                                        to={task.to}
                                        className="px-2.5 py-1.5 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-xs font-medium text-[#059669] whitespace-nowrap shrink-0"
                                    >
                                        {task.cta}
                                    </Link>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Directories & Recent Activity Tabs */}
            <div className="space-y-4">
                <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

                {activeTab === 'SEASONS' && (
                    <DataTable
                        columns={seasonColumns}
                        data={allSeasons}
                        searchable
                        searchPlaceholder="Filter seasons or parent tournaments..."
                        searchKeys={['seasonName', 'parentTournamentName', 'seasonPhase', 'status']}
                        emptyTitle="No seasons created"
                        emptyDescription="Open a parent tournament to create its first season."
                    />
                )}

                {activeTab === 'TOURNAMENTS' && (
                    <DataTable
                        columns={tournamentColumns}
                        data={parentTournaments}
                        searchable
                        searchPlaceholder="Search tournaments..."
                        searchKeys={['name', 'status']}
                        emptyTitle="No tournaments yet"
                        emptyDescription="Create a parent tournament to get started."
                    />
                )}

                {activeTab === 'ACTIVITY' && recentActivity.length > 0 && (
                    <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
                        {recentActivity.map((log, i) => (
                            <div key={log.id || i} className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
                                <div className="min-w-0">
                                    <span className="font-medium text-[#111827]">{log.operation}</span>
                                    <span className="text-[#64748B]"> · {log.tournamentName || 'Global'}</span>
                                    {log.reason && (
                                        <p className="text-[#64748B] truncate mt-0.5">{log.reason}</p>
                                    )}
                                </div>
                                <span className="text-[#64748B] whitespace-nowrap tabular-nums shrink-0">
                                    {log.timestamp ? new Date(log.timestamp).toLocaleString() : '—'}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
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
