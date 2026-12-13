import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    BarChart3,
    Lock,
    CheckCircle2,
    RefreshCw,
    AlertTriangle,
    ArrowLeft,
    CalendarClock,
    Eye
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import TeamLogo from '../../components/TeamLogo';
import {
    getAdminSeasonDetail,
    getSeasonPointsTable,
    getPlayers,
    adminStartWeek,
    adminFinalizeWeek
} from '../../services/api';
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import Tabs from '../../components/admin/Tabs';
import DetailDrawer from '../../components/admin/DetailDrawer';
import ConfirmDialog from '../../components/admin/ConfirmDialog';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import { cn } from '../../lib/utils';

const PointsLeaderboardPage = () => {
    const { selectedSeason, selectedSeasonId, refreshContext } = useAdminContext();

    const [seasonDetail, setSeasonDetail] = useState(null);
    const [pointsTable, setPointsTable] = useState([]);
    const [currentWeek, setCurrentWeek] = useState(1);
    const [isWeekActive, setIsWeekActive] = useState(false);
    const [players, setPlayers] = useState([]);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState(null);

    const [activeTab, setActiveTab] = useState('LEADERBOARD');
    const [selectedWeekFilter, setSelectedWeekFilter] = useState('TOTAL');
    const [iplTeamFilter, setIplTeamFilter] = useState('ALL');
    const [roleFilter, setRoleFilter] = useState('ALL');

    const [selectedTeamRow, setSelectedTeamRow] = useState(null);
    const [confirmAction, setConfirmAction] = useState(null);
    const [weekSubmitting, setWeekSubmitting] = useState(false);
    const [auditFailureMsg, setAuditFailureMsg] = useState('');

    const activeSeason = seasonDetail || selectedSeason;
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
                    message: res.message || `Week ${res.week || currentWeek} started and Playing XI locked.`
                });
                setConfirmAction(null);
            } else if (confirmAction === 'FINALIZE_WEEK') {
                const res = await adminFinalizeWeek(selectedSeasonId);
                setFeedback({
                    success: true,
                    message: res.message || `Week ${res.finalizedWeek} finalized cleanly.`
                });
                setConfirmAction(null);
            } else if (confirmAction === 'FORCE_SKIP_AUDIT') {
                const res = await adminFinalizeWeek(selectedSeasonId, {
                    skipAudit: true,
                    reason: 'Admin opted to finalize using saved match points after audit error'
                });
                setFeedback({
                    success: true,
                    message: res.message || `Week ${res.finalizedWeek} finalized using saved match data.`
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
                title="No Season Selected"
                description="Choose a tournament and season above to manage scoring and view standings."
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

    if (loading && !seasonDetail) {
        return <LoadingState label="Loading Points & Leaderboard..." />;
    }

    const leaderboardColumns = [
        {
            key: 'rank',
            label: 'Rank',
            numeric: true,
            render: (row) => (
                <span
                    className={cn(
                        'inline-flex items-center justify-center w-6 h-6 rounded-md text-xs font-semibold tabular-nums',
                        row.rank === 1
                            ? 'bg-amber-50 text-[#D97706] border border-amber-200'
                            : row.rank <= 4
                            ? 'bg-emerald-50 text-[#059669] border border-emerald-200'
                            : 'bg-slate-100 text-[#64748B]'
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
                    <TeamLogo
                        code={row.id}
                        src={row.logo}
                        className="w-7 h-7 rounded object-contain border border-[#E2E8F0] p-0.5 shrink-0"
                        fallbackClassName="w-7 h-7 rounded bg-[#F8FAFC] border border-[#E2E8F0] text-[10px] font-semibold text-[#111827] shrink-0"
                    />
                    <div>
                        <p className="font-medium text-[#111827]">{row.id}</p>
                        <p className="text-xs text-[#64748B]">{row.name}</p>
                    </div>
                </div>
            )
        },
        {
            key: 'playing11Count',
            label: 'XI',
            align: 'center',
            render: (row) => (
                <StatusBadge
                    label={`${row.playing11Count ?? 0}/11`}
                    variant={(row.playing11Count || 0) === 11 ? 'green' : 'gold'}
                />
            )
        },
        ...(selectedWeekFilter === 'TOTAL'
            ? [
                  {
                      key: 'livePoints',
                      label: 'Weekly (Live)',
                      align: 'right',
                      numeric: true,
                      render: (row) => (
                          <span className="text-[#2563EB] font-medium">
                              {Number(row.livePoints || 0).toFixed(1)}
                          </span>
                      )
                  }
              ]
            : [
                  {
                      key: 'selectedWeekPoints',
                      label: `Week ${selectedWeekFilter}`,
                      align: 'right',
                      numeric: true,
                      render: (row) => (
                          <span className="font-semibold text-[#D97706]">
                              {Number(row.selectedWeekPoints || 0).toFixed(1)}
                          </span>
                      )
                  }
              ]),
        {
            key: 'totalPoints',
            label: 'Total Points',
            align: 'right',
            numeric: true,
            render: (row) => (
                <span className="font-semibold text-[#059669]">
                    {Number(row.totalPoints || 0).toFixed(1)}
                </span>
            )
        },
        {
            key: 'actions',
            label: '',
            align: 'right',
            render: (row) => (
                <button
                    type="button"
                    onClick={(e) => {
                        e.stopPropagation();
                        setSelectedTeamRow(row);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#059669] hover:text-[#047857]"
                >
                    <Eye size={13} /> Breakdown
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
                    <p className="font-medium text-[#111827]">{row.name}</p>
                    <p className="text-xs text-[#64748B]">
                        {row.orgIPLTeam26 || 'IPL'} · {row.role || 'Player'}
                    </p>
                </div>
            )
        },
        {
            key: 'status',
            label: 'Status',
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
            numeric: true,
            render: (row) => <span className="text-[#64748B]">{row.matchesScored}</span>
        },
        {
            key: 'battingPts',
            label: 'Bat',
            align: 'right',
            numeric: true,
            render: (row) => <span className="text-[#64748B]">{row.battingPts.toFixed(1)}</span>
        },
        {
            key: 'bowlingPts',
            label: 'Bowl',
            align: 'right',
            numeric: true,
            render: (row) => <span className="text-[#64748B]">{row.bowlingPts.toFixed(1)}</span>
        },
        {
            key: 'fieldingPts',
            label: 'Field',
            align: 'right',
            numeric: true,
            render: (row) => <span className="text-[#64748B]">{row.fieldingPts.toFixed(1)}</span>
        },
        {
            key: 'totalPts',
            label: 'Raw Points',
            align: 'right',
            numeric: true,
            render: (row) => <span className="font-semibold text-[#059669]">{row.totalPts.toFixed(1)}</span>
        }
    ];

    const tabs = [
        { id: 'LEADERBOARD', label: 'Standings', count: sortedLeaderboard.length },
        { id: 'PLAYERS', label: 'Player Points', count: sortedPlayers.length },
        { id: 'WEEKS', label: 'Week History', count: weekHistory.length }
    ];

    return (
        <div className="space-y-6">
            <PageHeader
                title="Points & Leaderboard"
                description={`Current scoring window: Week ${currentWeek} · ${weekHistory.filter((w) => w.isFinalized).length} week(s) finalized`}
                badge={
                    <StatusBadge
                        label={isWeekActive ? `Week ${currentWeek} Active` : `Week ${currentWeek} Idle`}
                        variant={isWeekActive ? 'gold' : 'neutral'}
                        pulse={isWeekActive}
                    />
                }
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setConfirmAction('START_WEEK')}
                            disabled={weekSubmitting || isEndedOrClosed}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] disabled:opacity-40 text-[#111827] text-sm font-medium"
                        >
                            <Lock size={14} /> Start Week {currentWeek}
                        </button>
                        <button
                            type="button"
                            onClick={() => setConfirmAction('FINALIZE_WEEK')}
                            disabled={weekSubmitting || !isWeekActive || isEndedOrClosed}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium"
                        >
                            <CheckCircle2 size={14} /> Finalize Week {currentWeek}
                        </button>
                        <button
                            type="button"
                            onClick={loadPointsWorkspace}
                            disabled={loading}
                            className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"
                            title="Refresh"
                        >
                            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        </button>
                    </div>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-4 rounded-lg border text-xs font-medium flex flex-wrap items-center justify-between gap-3',
                        feedback.success
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-[#DC2626]'
                    )}
                >
                    <div className="flex items-center gap-2">
                        {feedback.success ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                        <span>{feedback.message}</span>
                    </div>
                    {!feedback.success && auditFailureMsg && isWeekActive && !isEndedOrClosed && (
                        <button
                            type="button"
                            onClick={() => setConfirmAction('FORCE_SKIP_AUDIT')}
                            className="px-3 py-1.5 rounded bg-[#DC2626] hover:bg-red-700 text-white text-xs font-medium"
                        >
                            Retry Using Saved Points
                        </button>
                    )}
                </div>
            )}

            {isEndedOrClosed && (
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
                    <Lock size={14} className="shrink-0" />
                    <span>Historical read-only season. Final standings and weekly breakdowns remain readable.</span>
                </div>
            )}

            <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

            {activeTab === 'LEADERBOARD' && (
                <DataTable
                    columns={leaderboardColumns}
                    data={sortedLeaderboard}
                    keyField="id"
                    searchable
                    searchPlaceholder="Search franchise code or name..."
                    searchKeys={['id', 'name']}
                    loading={loading}
                    onRowClick={(row) => setSelectedTeamRow(row)}
                    headerActions={
                        availableWeekNumbers.length > 0 && (
                            <select
                                value={selectedWeekFilter}
                                onChange={(e) => setSelectedWeekFilter(e.target.value)}
                                className="h-9 px-3 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                            >
                                <option value="TOTAL">Overall Season Total</option>
                                {availableWeekNumbers.map((w) => (
                                    <option key={w} value={String(w)}>
                                        Week {w} Only
                                    </option>
                                ))}
                            </select>
                        )
                    }
                    emptyTitle="No Standings Available"
                    emptyDescription="Teams will appear here once franchises exist in this season."
                />
            )}

            {activeTab === 'PLAYERS' && (
                <DataTable
                    columns={playerColumns}
                    data={sortedPlayers}
                    keyField="_id"
                    searchable
                    searchPlaceholder="Search player or IPL team..."
                    searchKeys={['name', 'orgIPLTeam26', 'role', 'status']}
                    loading={loading}
                    headerActions={
                        <div className="flex flex-wrap items-center gap-2">
                            <select
                                value={iplTeamFilter}
                                onChange={(e) => setIplTeamFilter(e.target.value)}
                                className="h-9 px-2.5 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                            >
                                <option value="ALL">All IPL Teams</option>
                                {iplTeamsList.map((t) => (
                                    <option key={t} value={t}>{t}</option>
                                ))}
                            </select>
                            <select
                                value={roleFilter}
                                onChange={(e) => setRoleFilter(e.target.value)}
                                className="h-9 px-2.5 rounded-lg bg-white border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                            >
                                <option value="ALL">All Roles</option>
                                {rolesList.map((r) => (
                                    <option key={r} value={r}>{r}</option>
                                ))}
                            </select>
                        </div>
                    }
                    emptyTitle="No Season Players Found"
                    emptyDescription="Seed or add players to inspect raw fantasy points."
                />
            )}

            {activeTab === 'WEEKS' && (
                <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
                    {weekHistory.length === 0 ? (
                        <EmptyState
                            icon={CalendarClock}
                            title="No Weeks Recorded Yet"
                            description="Click Start Week above to open the first scoring window."
                            className="border-0"
                        />
                    ) : (
                        <div className="divide-y divide-[#E2E8F0]">
                            {weekHistory.map((w) => (
                                <div key={w.week} className="p-4 flex flex-wrap items-center justify-between gap-3">
                                    <div>
                                        <p className="text-sm font-medium text-[#111827]">Week {w.week}</p>
                                        <p className="text-xs text-[#64748B]">
                                            Start: {w.startTime ? new Date(w.startTime).toLocaleString() : '—'} · End:{' '}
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

            {/* Team Scoring Breakdown Drawer */}
            <DetailDrawer
                open={Boolean(selectedTeamRow)}
                title={selectedTeamRow ? `${selectedTeamRow.id} — ${selectedTeamRow.name}` : 'Team Breakdown'}
                subtitle={selectedTeamRow ? `Rank #${selectedTeamRow.rank}` : ''}
                onClose={() => setSelectedTeamRow(null)}
            >
                {selectedTeamRow && (
                    <div className="space-y-5">
                        <div className="grid grid-cols-3 gap-3">
                            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-3">
                                <p className="text-xs text-[#64748B]">Finalized</p>
                                <p className="text-base font-semibold text-[#111827] tabular-nums mt-0.5">
                                    {Number(selectedTeamRow.finalizedTotal || 0).toFixed(1)}
                                </p>
                            </div>
                            <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-3">
                                <p className="text-xs text-[#64748B]">Live Week</p>
                                <p className="text-base font-semibold text-[#2563EB] tabular-nums mt-0.5">
                                    {Number(selectedTeamRow.livePoints || 0).toFixed(1)}
                                </p>
                            </div>
                            <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                                <p className="text-xs text-[#059669]">Grand Total</p>
                                <p className="text-base font-semibold text-[#059669] tabular-nums mt-0.5">
                                    {Number(selectedTeamRow.totalPoints || 0).toFixed(1)}
                                </p>
                            </div>
                        </div>

                        <div className="space-y-2">
                            <h4 className="text-xs font-semibold text-[#64748B]">Weekly Totals</h4>
                            {Object.keys(selectedTeamRow.weeklyBreakdown || {}).length === 0 ? (
                                <p className="text-xs text-[#64748B]">No finalized weeks recorded yet.</p>
                            ) : (
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                                    {Object.entries(selectedTeamRow.weeklyBreakdown).map(([wk, pts]) => (
                                        <div key={wk} className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-2 flex justify-between text-xs">
                                            <span className="text-[#64748B] capitalize">{wk}</span>
                                            <span className="font-semibold text-[#111827] tabular-nums">{Number(pts).toFixed(1)}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="space-y-2">
                            <h4 className="text-xs font-semibold text-[#64748B]">
                                Current Window Player Contributions
                            </h4>
                            {Object.keys(selectedTeamRow.playerWeekPoints || {}).length === 0 ? (
                                <p className="text-xs text-[#64748B]">No live-window player breakdown available.</p>
                            ) : (
                                <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0] max-h-60 overflow-y-auto">
                                    {Object.entries(selectedTeamRow.playerWeekPoints).map(([pid, stats]) => {
                                        const matchedPlayer = players.find((p) => String(p._id) === String(pid));
                                        return (
                                            <div key={pid} className="flex items-center justify-between text-xs px-3.5 py-2.5">
                                                <span className="font-medium text-[#111827]">{matchedPlayer?.name || pid}</span>
                                                <span className="tabular-nums text-[#059669] font-semibold">
                                                    {Number(stats?.total || 0).toFixed(1)} pts
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                )}
            </DetailDrawer>

            <ConfirmDialog
                open={Boolean(confirmAction)}
                variant={confirmAction === 'START_WEEK' ? 'green' : confirmAction === 'FORCE_SKIP_AUDIT' ? 'danger' : 'gold'}
                title={
                    confirmAction === 'START_WEEK'
                        ? `Start Week ${currentWeek}?`
                        : confirmAction === 'FORCE_SKIP_AUDIT'
                        ? `Finalize Week ${currentWeek} Using Saved Points?`
                        : `Finalize Week ${currentWeek}?`
                }
                description={
                    confirmAction === 'START_WEEK'
                        ? 'Snapshots and locks every team’s current Playing XI and Captaincy for the new scoring window.'
                        : confirmAction === 'FORCE_SKIP_AUDIT'
                        ? `Live audit failed earlier (${auditFailureMsg}). Proceeding with skipAudit=true uses already-saved match scores.`
                        : 'Audits matches, locks Week points for every team in this season, advances the week, and re-sums raw totals.'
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
