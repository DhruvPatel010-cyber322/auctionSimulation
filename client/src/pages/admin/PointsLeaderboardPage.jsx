import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    BarChart3,
    Trophy,
    Star,
    Lock,
    CheckCircle2,
    RefreshCw,
    AlertTriangle,
    ArrowLeft,
    CalendarClock,
    X as XIcon,
    Users,
    Eye
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import {
    getAdminSeasonDetail,
    getSeasonPointsTable,
    getPlayers,
    adminStartWeek,
    adminFinalizeWeek
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import { cn } from '../../lib/utils';

const PointsLeaderboardPage = () => {
    const { selectedParent, selectedSeason, selectedSeasonId, refreshContext } = useAdminContext();

    const [seasonDetail, setSeasonDetail] = useState(null);
    const [pointsTable, setPointsTable] = useState([]);
    const [currentWeek, setCurrentWeek] = useState(1);
    const [isWeekActive, setIsWeekActive] = useState(false);
    const [players, setPlayers] = useState([]);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState(null);

    // Tabs & Filters
    const [activeTab, setActiveTab] = useState('LEADERBOARD'); // 'LEADERBOARD' | 'PLAYERS' | 'WEEKS'
    const [selectedWeekFilter, setSelectedWeekFilter] = useState('TOTAL');
    const [iplTeamFilter, setIplTeamFilter] = useState('ALL');
    const [roleFilter, setRoleFilter] = useState('ALL');

    // Modals & Week Controls
    const [selectedTeamRow, setSelectedTeamRow] = useState(null);
    const [confirmAction, setConfirmAction] = useState(null); // 'START_WEEK' | 'FINALIZE_WEEK' | 'FORCE_SKIP_AUDIT'
    const [weekSubmitting, setWeekSubmitting] = useState(false);
    const [auditFailureMsg, setAuditFailureMsg] = useState('');

    const activeSeason = seasonDetail || selectedSeason;
    const seasonNumber = Number(activeSeason?.seasonNumber ?? activeSeason?.season ?? 1);
    const isEndedOrClosed =
        activeSeason?.status === 'CLOSED' ||
        activeSeason?.status === 'ARCHIVED' ||
        activeSeason?.seasonPhase === 'SEASON_ENDED';

    const loadPointsWorkspace = useCallback(async () => {
        if (!selectedSeasonId) {
            setSeasonDetail(null);
            setPointsTable([]);
            setPlayers([]);
            return;
        }
        setLoading(true);
        setError('');
        try {
            const [detailRes, tableRes, playersRes] = await Promise.all([
                getAdminSeasonDetail(selectedSeasonId),
                getSeasonPointsTable(selectedSeasonId),
                getPlayers({}, selectedSeasonId)
            ]);
            setSeasonDetail(detailRes?.season || detailRes?.tournament || null);
            setPointsTable(Array.isArray(tableRes?.pointsTable) ? tableRes.pointsTable : []);
            setCurrentWeek(Number(tableRes?.currentWeek || 1));
            setIsWeekActive(Boolean(tableRes?.isWeekActive));
            setPlayers(Array.isArray(playersRes) ? playersRes : []);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load points & leaderboard data.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId]);

    useEffect(() => {
        loadPointsWorkspace();
    }, [loadPointsWorkspace]);

    const availableWeekNumbers = useMemo(() => {
        const nums = new Set();
        for (const t of pointsTable) {
            for (const key of Object.keys(t.weeklyBreakdown || {})) {
                const n = Number.parseInt(key.replace('week', ''), 10);
                if (Number.isFinite(n)) nums.add(n);
            }
        }
        return Array.from(nums).sort((a, b) => a - b);
    }, [pointsTable]);

    const sortedLeaderboard = useMemo(() => {
        const list = [...pointsTable];
        if (selectedWeekFilter !== 'TOTAL') {
            const wkKey = `week${selectedWeekFilter}`;
            list.sort((a, b) => Number(b.weeklyBreakdown?.[wkKey] || 0) - Number(a.weeklyBreakdown?.[wkKey] || 0));
        } else {
            list.sort((a, b) => Number(b.totalPoints || 0) - Number(a.totalPoints || 0));
        }
        return list.map((row, idx) => ({
            ...row,
            rank: idx + 1,
            selectedWeekPoints:
                selectedWeekFilter !== 'TOTAL'
                    ? Number(row.weeklyBreakdown?.[`week${selectedWeekFilter}`] || 0)
                    : row.totalPoints
        }));
    }, [pointsTable, selectedWeekFilter]);

    const sortedPlayers = useMemo(() => {
        return players
            .filter((p) => {
                if (iplTeamFilter !== 'ALL' && p.orgIPLTeam26 !== iplTeamFilter) return false;
                if (roleFilter !== 'ALL' && p.role !== roleFilter) return false;
                return true;
            })
            .map((p) => ({
                ...p,
                totalPts: Number(p.points?.total || 0),
                battingPts: Number(p.points?.batting || 0),
                bowlingPts: Number(p.points?.bowling || 0),
                fieldingPts: Number(p.points?.fielding || 0),
                matchesScored: Array.isArray(p.perMatchPoints) ? p.perMatchPoints.length : 0
            }))
            .sort((a, b) => b.totalPts - a.totalPts);
    }, [players, iplTeamFilter, roleFilter]);

    const iplTeamsList = useMemo(
        () => Array.from(new Set(players.map((p) => p.orgIPLTeam26).filter(Boolean))).sort(),
        [players]
    );
    const rolesList = useMemo(
        () => Array.from(new Set(players.map((p) => p.role).filter(Boolean))).sort(),
        [players]
    );

    const topTeam = useMemo(() => {
        if (pointsTable.length === 0) return null;
        return [...pointsTable].sort((a, b) => Number(b.totalPoints || 0) - Number(a.totalPoints || 0))[0];
    }, [pointsTable]);

    const topPlayer = useMemo(() => {
        if (players.length === 0) return null;
        return [...players].sort((a, b) => Number(b.points?.total || 0) - Number(a.points?.total || 0))[0];
    }, [players]);

    const weekHistory = useMemo(
        () => [...(activeSeason?.weekData || [])].sort((a, b) => Number(b.week || 0) - Number(a.week || 0)),
        [activeSeason]
    );

    const handleConfirmWeekAction = async () => {
        if (!selectedSeasonId || weekSubmitting) return;
        setWeekSubmitting(true);
        setFeedback(null);
        setAuditFailureMsg('');

        try {
            if (confirmAction === 'START_WEEK') {
                const res = await adminStartWeek(selectedSeasonId);
                setFeedback({
                    success: true,
                    message: res.message || `Week ${res.week || currentWeek} started and Playing XI snapshots locked.`
                });
                setConfirmAction(null);
            } else if (confirmAction === 'FINALIZE_WEEK') {
                const res = await adminFinalizeWeek(selectedSeasonId);
                setFeedback({
                    success: true,
                    message: res.message || `Week ${res.finalizedWeek} finalized successfully (${res.auditStatus || 'FRESH_AUDIT'}).`
                });
                setConfirmAction(null);
            } else if (confirmAction === 'FORCE_SKIP_AUDIT') {
                const res = await adminFinalizeWeek(selectedSeasonId, {
                    skipAudit: true,
                    reason: 'Admin explicitly opted to finalize using saved match points after audit error'
                });
                setFeedback({
                    success: true,
                    message: res.message || `Week ${res.finalizedWeek} finalized using previously saved match data.`
                });
                setConfirmAction(null);
            }
            await Promise.all([loadPointsWorkspace(), refreshContext(false)]);
        } catch (err) {
            const msg = err?.response?.data?.message || err?.message || 'Weekly scoring operation failed.';
            if (confirmAction === 'FINALIZE_WEEK') {
                setAuditFailureMsg(msg);
            }
            setFeedback({ success: false, message: msg });
            setConfirmAction(null);
        } finally {
            setWeekSubmitting(false);
        }
    };

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={BarChart3}
                title="No Child Season Selected"
                description="Choose a Parent Tournament and Child Season above to manage weekly scoring, team standings, and player points."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green text-slate-950 text-xs font-bold"
                    >
                        <ArrowLeft size={14} /> Browse Tournaments
                    </Link>
                }
            />
        );
    }

    if (loading && !seasonDetail) {
        return <LoadingState label="Loading Points & Leaderboard..." />;
    }

    const leaderboardColumns = [
        {
            key: 'rank',
            label: 'Pos',
            render: (row) => (
                <span
                    className={cn(
                        'inline-flex items-center justify-center w-6 h-6 rounded-lg text-xs font-extrabold tabular-nums',
                        row.rank === 1
                            ? 'bg-admin-gold/20 text-amber-300 border border-amber-400/40'
                            : row.rank <= 4
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-white/5 text-slate-400'
                    )}
                >
                    {row.rank}
                </span>
            )
        },
        {
            key: 'name',
            label: 'Team',
            render: (row) => (
                <div className="flex items-center gap-2.5">
                    {row.logo && (
                        <img src={row.logo} alt={row.id} className="w-7 h-7 rounded-lg object-contain bg-white/5 p-0.5" />
                    )}
                    <div>
                        <p className="font-bold text-white text-xs">{row.id}</p>
                        <p className="text-[11px] text-slate-400">{row.name}</p>
                    </div>
                </div>
            )
        },
        {
            key: 'playing11Count',
            label: 'Playing XI',
            align: 'center',
            render: (row) => (
                <StatusBadge
                    label={`${row.playing11Count ?? 0} / 11`}
                    variant={(row.playing11Count || 0) === 11 ? 'green' : 'gold'}
                />
            )
        },
        ...(selectedWeekFilter === 'TOTAL'
            ? availableWeekNumbers.slice(-3).map((w) => ({
                  key: `week${w}`,
                  label: `Wk ${w}`,
                  align: 'right',
                  render: (row) => (
                      <span className="tabular-nums text-xs text-slate-300">
                          {row.weeklyBreakdown?.[`week${w}`] !== undefined
                              ? Number(row.weeklyBreakdown[`week${w}`]).toFixed(1)
                              : '—'}
                      </span>
                  )
              }))
            : [
                  {
                      key: 'selectedWeekPoints',
                      label: `Week ${selectedWeekFilter} Pts`,
                      align: 'right',
                      render: (row) => (
                          <span className="tabular-nums font-bold text-amber-300">
                              {Number(row.selectedWeekPoints || 0).toFixed(1)}
                          </span>
                      )
                  }
              ]),
        {
            key: 'finalizedTotal',
            label: 'Finalized',
            align: 'right',
            render: (row) => (
                <span className="tabular-nums text-xs text-slate-300">
                    {Number(row.finalizedTotal || 0).toFixed(1)}
                </span>
            )
        },
        {
            key: 'livePoints',
            label: 'Live Week',
            align: 'right',
            render: (row) => (
                <span className="tabular-nums text-xs font-semibold text-blue-300">
                    {Number(row.livePoints || 0).toFixed(1)}
                </span>
            )
        },
        {
            key: 'totalPoints',
            label: 'Total Points',
            align: 'right',
            render: (row) => (
                <span className="tabular-nums font-extrabold text-sm text-admin-green">
                    {Number(row.totalPoints || 0).toFixed(1)}
                </span>
            )
        },
        {
            key: 'actions',
            label: 'Detail',
            align: 'right',
            render: (row) => (
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        setSelectedTeamRow(row);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200"
                >
                    <Eye size={12} /> Inspect
                </button>
            )
        }
    ];

    const playerColumns = [
        {
            key: 'name',
            label: 'Player',
            render: (row) => (
                <div>
                    <p className="font-bold text-white text-xs">{row.name}</p>
                    <p className="text-[11px] text-slate-400">
                        {row.orgIPLTeam26 || 'IPL'} • {row.role || 'Player'}
                    </p>
                </div>
            )
        },
        {
            key: 'status',
            label: 'Auction Status',
            render: (row) => (
                <StatusBadge
                    label={row.status || 'UNSOLD'}
                    variant={row.status === 'SOLD' ? 'green' : row.status === 'RETAINED' ? 'gold' : 'neutral'}
                />
            )
        },
        {
            key: 'matchesScored',
            label: 'Matches',
            align: 'center',
            render: (row) => <span className="tabular-nums text-xs text-slate-300">{row.matchesScored}</span>
        },
        {
            key: 'battingPts',
            label: 'Bat',
            align: 'right',
            render: (row) => <span className="tabular-nums text-xs text-slate-300">{row.battingPts.toFixed(1)}</span>
        },
        {
            key: 'bowlingPts',
            label: 'Bowl',
            align: 'right',
            render: (row) => <span className="tabular-nums text-xs text-slate-300">{row.bowlingPts.toFixed(1)}</span>
        },
        {
            key: 'fieldingPts',
            label: 'Field',
            align: 'right',
            render: (row) => <span className="tabular-nums text-xs text-slate-300">{row.fieldingPts.toFixed(1)}</span>
        },
        {
            key: 'totalPts',
            label: 'Raw Points',
            align: 'right',
            render: (row) => (
                <span className="tabular-nums font-extrabold text-sm text-admin-green">
                    {row.totalPts.toFixed(1)}
                </span>
            )
        }
    ];

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        {selectedParent?.name && <StatusBadge label={selectedParent.name} variant="blue" />}
                        <StatusBadge label={activeSeason?.seasonName || `Season ${seasonNumber}`} variant="green" />
                        <StatusBadge
                            label={isWeekActive ? `Week ${currentWeek} Active` : `Week ${currentWeek} Idle`}
                            variant={isWeekActive ? 'gold' : 'neutral'}
                            pulse={isWeekActive}
                        />
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Points, Weekly Scoring &amp; Standings</h2>
                    <p className="text-xs text-slate-400">
                        Manage weekly Playing XI snapshot locks, finalize weekly fantasy scoring, inspect player raw totals, and view franchise standings.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={loadPointsWorkspace}
                    disabled={loading}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 transition-colors"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    <span>Refresh</span>
                </button>
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-4 rounded-xl border text-xs font-semibold flex flex-wrap items-center justify-between gap-3',
                        feedback.success
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                            : 'bg-red-500/15 border-red-500/30 text-red-200'
                    )}
                >
                    <div className="flex items-center gap-2">
                        {feedback.success ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                        <span>{feedback.message}</span>
                    </div>
                    {!feedback.success && auditFailureMsg && isWeekActive && !isEndedOrClosed && (
                        <button
                            type="button"
                            onClick={() => setConfirmAction('FORCE_SKIP_AUDIT')}
                            className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-[11px] font-bold transition-colors"
                        >
                            Retry Finalize Using Saved Points
                        </button>
                    )}
                </div>
            )}

            {isEndedOrClosed && (
                <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2.5">
                    <Lock size={16} className="shrink-0 text-amber-400" />
                    <span>
                        Season is <strong>{activeSeason?.status}</strong>. Weekly scoring controls are locked; historical points remain readable.
                    </span>
                </div>
            )}

            {/* KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    label="Leaderboard #1"
                    value={topTeam ? `${topTeam.id} (${Number(topTeam.totalPoints || 0).toFixed(1)})` : '—'}
                    subtext={topTeam ? topTeam.name : 'No team standings available'}
                    icon={Trophy}
                    accent="gold"
                />
                <StatCard
                    label="Top Raw Scorer"
                    value={topPlayer ? topPlayer.name : '—'}
                    subtext={
                        topPlayer
                            ? `${Number(topPlayer.points?.total || 0).toFixed(1)} raw pts (${topPlayer.orgIPLTeam26 || 'IPL'})`
                            : 'No player scores yet'
                    }
                    icon={Star}
                    accent="green"
                />
                <StatCard
                    label="Active Week"
                    value={`Week ${currentWeek}`}
                    subtext={isWeekActive ? 'Playing XI snapshots active & accumulating live' : 'Waiting to start next week'}
                    icon={CalendarClock}
                    accent={isWeekActive ? 'blue' : 'neutral'}
                />
                <StatCard
                    label="Finalized Weeks"
                    value={weekHistory.filter((w) => w.isFinalized).length}
                    subtext={`${pointsTable.length} team(s) • ${players.length} season player(s)`}
                    icon={Users}
                    accent="blue"
                />
            </div>

            {/* Weekly Scoring Actions (Migrated from Operations Console) */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h3 className="text-sm font-bold text-white">Weekly Match Window &amp; Scoring Finalization</h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                        Start Week snapshots current Playing XI &amp; Captaincy; Finalize Week runs match audit, locks weekly points, and updates season raw totals.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <button
                        type="button"
                        onClick={() => setConfirmAction('START_WEEK')}
                        disabled={weekSubmitting || isEndedOrClosed}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold transition-colors"
                    >
                        <Lock size={14} />
                        <span>Start Week {currentWeek}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setConfirmAction('FINALIZE_WEEK')}
                        disabled={weekSubmitting || !isWeekActive || isEndedOrClosed}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-admin-green hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold transition-colors"
                    >
                        <CheckCircle2 size={14} />
                        <span>Finalize Week {currentWeek}</span>
                    </button>
                </div>
            </div>

            {/* View Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
                <div className="flex flex-wrap gap-2">
                    {[
                        { id: 'LEADERBOARD', label: `Team Standings (${sortedLeaderboard.length})` },
                        { id: 'PLAYERS', label: `Player Raw Points (${sortedPlayers.length})` },
                        { id: 'WEEKS', label: `Week History (${weekHistory.length})` }
                    ].map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => setActiveTab(tab.id)}
                            className={cn(
                                'px-3.5 py-2 rounded-xl text-xs font-bold transition-colors border',
                                activeTab === tab.id
                                    ? 'bg-admin-green/15 text-admin-green border-admin-green/35'
                                    : 'bg-white/5 text-slate-400 border-white/10 hover:text-white'
                            )}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>

                {activeTab === 'LEADERBOARD' && availableWeekNumbers.length > 0 && (
                    <div className="flex items-center gap-2">
                        <span className="text-[11px] font-semibold text-slate-400">Sort / Filter:</span>
                        <select
                            value={selectedWeekFilter}
                            onChange={(e) => setSelectedWeekFilter(e.target.value)}
                            className="bg-admin-navy border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-admin-green/60"
                        >
                            <option value="TOTAL">Overall Season Total</option>
                            {availableWeekNumbers.map((w) => (
                                <option key={w} value={String(w)}>
                                    Week {w} Only
                                </option>
                            ))}
                        </select>
                    </div>
                )}

                {activeTab === 'PLAYERS' && (
                    <div className="flex flex-wrap items-center gap-2">
                        <select
                            value={iplTeamFilter}
                            onChange={(e) => setIplTeamFilter(e.target.value)}
                            className="bg-admin-navy border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-admin-green/60"
                        >
                            <option value="ALL">All IPL Teams</option>
                            {iplTeamsList.map((t) => (
                                <option key={t} value={t}>
                                    {t}
                                </option>
                            ))}
                        </select>
                        <select
                            value={roleFilter}
                            onChange={(e) => setRoleFilter(e.target.value)}
                            className="bg-admin-navy border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white focus:outline-none focus:border-admin-green/60"
                        >
                            <option value="ALL">All Roles</option>
                            {rolesList.map((r) => (
                                <option key={r} value={r}>
                                    {r}
                                </option>
                            ))}
                        </select>
                    </div>
                )}
            </div>

            {activeTab === 'LEADERBOARD' && (
                <DataTable
                    columns={leaderboardColumns}
                    data={sortedLeaderboard}
                    keyField="id"
                    searchable
                    searchPlaceholder="Search franchise code or team name..."
                    searchKeys={['id', 'name']}
                    loading={loading}
                    onRowClick={(row) => setSelectedTeamRow(row)}
                    emptyTitle="No Standings Available"
                    emptyDescription="Teams will appear on this leaderboard as soon as franchises exist in the season."
                />
            )}

            {activeTab === 'PLAYERS' && (
                <DataTable
                    columns={playerColumns}
                    data={sortedPlayers}
                    keyField="_id"
                    searchable
                    searchPlaceholder="Search player name or IPL team..."
                    searchKeys={['name', 'orgIPLTeam26', 'role', 'status']}
                    loading={loading}
                    emptyTitle="No Season Players Found"
                    emptyDescription="Seed or add players to inspect raw fantasy point totals."
                />
            )}

            {activeTab === 'WEEKS' && (
                <div className="bg-admin-card border border-white/[0.08] rounded-2xl overflow-hidden">
                    {weekHistory.length === 0 ? (
                        <div className="p-6">
                            <EmptyState
                                icon={CalendarClock}
                                title="No Weeks Recorded Yet"
                                description="Use Start Week above to lock the first scoring window for this season."
                                className="border-0 bg-transparent"
                            />
                        </div>
                    ) : (
                        <div className="divide-y divide-white/[0.06]">
                            {weekHistory.map((w) => (
                                <div key={w.week} className="p-4 flex flex-wrap items-center justify-between gap-3">
                                    <div>
                                        <p className="text-sm font-bold text-white">Week {w.week}</p>
                                        <p className="text-xs text-slate-400">
                                            Start: {w.startTime ? new Date(w.startTime).toLocaleString() : '—'} • End:{' '}
                                            {w.endTime ? new Date(w.endTime).toLocaleString() : 'In Progress'}
                                        </p>
                                    </div>
                                    <StatusBadge
                                        label={w.isFinalized ? 'Finalized' : 'Active'}
                                        variant={w.isFinalized ? 'green' : 'gold'}
                                        pulse={!w.isFinalized}
                                    />
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Team Detail Modal */}
            {selectedTeamRow && (
                <div
                    className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="bg-admin-card border border-white/10 rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-5 max-h-[85vh] overflow-y-auto">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <p className="text-[11px] font-bold uppercase tracking-wider text-admin-green">
                                    Rank #{selectedTeamRow.rank} • Season Breakdown
                                </p>
                                <h3 className="text-lg font-bold text-white">
                                    {selectedTeamRow.id} — {selectedTeamRow.name}
                                </h3>
                            </div>
                            <button
                                type="button"
                                onClick={() => setSelectedTeamRow(null)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>

                        <div className="grid grid-cols-3 gap-3">
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-[11px] text-slate-400">Finalized Total</p>
                                <p className="text-base font-bold text-white tabular-nums">
                                    {Number(selectedTeamRow.finalizedTotal || 0).toFixed(1)}
                                </p>
                            </div>
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-[11px] text-slate-400">Live Window</p>
                                <p className="text-base font-bold text-blue-300 tabular-nums">
                                    {Number(selectedTeamRow.livePoints || 0).toFixed(1)}
                                </p>
                            </div>
                            <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                <p className="text-[11px] text-slate-400">Grand Total</p>
                                <p className="text-base font-bold text-admin-green tabular-nums">
                                    {Number(selectedTeamRow.totalPoints || 0).toFixed(1)}
                                </p>
                            </div>
                        </div>

                        <div className="space-y-2">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">Weekly Totals</h4>
                            {Object.keys(selectedTeamRow.weeklyBreakdown || {}).length === 0 ? (
                                <p className="text-xs text-slate-400">No finalized weeks recorded yet.</p>
                            ) : (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                    {Object.entries(selectedTeamRow.weeklyBreakdown).map(([wk, pts]) => (
                                        <div key={wk} className="bg-admin-navy border border-white/10 rounded-xl px-3 py-2 flex justify-between text-xs">
                                            <span className="text-slate-400 capitalize">{wk}</span>
                                            <span className="font-bold text-white tabular-nums">{Number(pts).toFixed(1)}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="space-y-2">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                                Current Window Player Contributions
                            </h4>
                            {Object.keys(selectedTeamRow.playerWeekPoints || {}).length === 0 ? (
                                <p className="text-xs text-slate-400">No active live-window player breakdown available.</p>
                            ) : (
                                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                                    {Object.entries(selectedTeamRow.playerWeekPoints).map(([pid, stats]) => {
                                        const matchedPlayer = players.find((p) => String(p._id) === String(pid));
                                        return (
                                            <div
                                                key={pid}
                                                className="flex items-center justify-between text-xs bg-admin-navy border border-white/5 rounded-xl px-3 py-2"
                                            >
                                                <span className="font-semibold text-white">
                                                    {matchedPlayer?.name || pid}
                                                </span>
                                                <span className="tabular-nums text-emerald-300 font-bold">
                                                    {Number(stats?.total || 0).toFixed(1)} pts
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Week Confirmation Dialog */}
            <ConfirmDialog
                open={Boolean(confirmAction)}
                variant={confirmAction === 'START_WEEK' ? 'green' : confirmAction === 'FORCE_SKIP_AUDIT' ? 'danger' : 'gold'}
                title={
                    confirmAction === 'START_WEEK'
                        ? `Start Week ${currentWeek}?`
                        : confirmAction === 'FORCE_SKIP_AUDIT'
                        ? `Finalize Week ${currentWeek} Without Re-Auditing External Matches?`
                        : `Finalize Week ${currentWeek}?`
                }
                description={
                    confirmAction === 'START_WEEK'
                        ? 'This snapshots and locks every team’s current Playing XI and Captaincy for the new scoring window.'
                        : confirmAction === 'FORCE_SKIP_AUDIT'
                        ? `Live match audit failed earlier (${auditFailureMsg}). Proceeding with skipAudit=true will compute Week ${currentWeek} points strictly from already-saved match scores.`
                        : 'This audits matches in the active window, locks Week points for every team in this season, advances the week counter, and re-sums raw player points.'
                }
                confirmLabel={
                    confirmAction === 'START_WEEK'
                        ? `Start Week ${currentWeek}`
                        : confirmAction === 'FORCE_SKIP_AUDIT'
                        ? 'Finalize Using Saved Points'
                        : `Finalize Week ${currentWeek}`
                }
                loading={weekSubmitting}
                onConfirm={handleConfirmWeekAction}
                onCancel={() => setConfirmAction(null)}
            />
        </div>
    );
};

export default PointsLeaderboardPage;
