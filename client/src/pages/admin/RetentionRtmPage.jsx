import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Repeat,
    Lock,
    Unlock,
    Users,
    Shield,
    RefreshCw,
    AlertTriangle,
    ArrowLeft,
    Gavel
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import {
    getAdminSeasonDetail,
    getRetentionSummary,
    getRtmState
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import AdminRetentionPanel from '../../components/AdminRetentionPanel';
import RtmAuctionPanel from '../../components/RtmAuctionPanel';
import { toCr } from '../../utils/formatCurrency';

/**
 * Computes per-team RTM allocation breakdown without hiding server values.
 */
function computeTeamRtmBreakdown(team, maxRetentions, defaultBaseRtm) {
    const retainedCount = Array.isArray(team?.retainedPlayers) ? team.retainedPlayers.length : 0;
    const unusedRetention = Math.max(0, Number(maxRetentions || 0) - retainedCount);
    const baseRtm = Number(team?.baseRtmCards ?? defaultBaseRtm ?? 0);
    const bonusRtm = Number(team?.adminBonusRtmCards ?? 0);
    const usedRtm = Number(team?.usedRtmCards ?? 0);
    const computedAvailable = Math.max(0, baseRtm + unusedRetention + bonusRtm - usedRtm);
    const availableRtm = team?.remainingRtmCards !== undefined && team?.remainingRtmCards !== null
        ? Number(team.remainingRtmCards)
        : computedAvailable;

    return {
        retainedCount,
        unusedRetention,
        baseRtm,
        bonusRtm,
        usedRtm,
        availableRtm
    };
}

const RetentionRtmPage = () => {
    const { selectedParent, selectedSeason, selectedSeasonId, refreshContext } = useAdminContext();

    const [seasonDetail, setSeasonDetail] = useState(null);
    const [summary, setSummary] = useState(null);
    const [rtmState, setRtmState] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const activeSeason = seasonDetail || selectedSeason;
    const seasonNumber = Number(activeSeason?.seasonNumber ?? activeSeason?.season ?? 1);
    const isSeasonTwoPlus = seasonNumber >= 2;
    const isEndedOrClosed =
        activeSeason?.status === 'CLOSED' ||
        activeSeason?.status === 'ARCHIVED' ||
        activeSeason?.seasonPhase === 'SEASON_ENDED';

    const loadWorkspace = useCallback(async () => {
        if (!selectedSeasonId) {
            setSeasonDetail(null);
            setSummary(null);
            setRtmState(null);
            return;
        }
        setLoading(true);
        setError('');
        try {
            const detailRes = await getAdminSeasonDetail(selectedSeasonId);
            const sDoc = detailRes?.season || detailRes?.tournament || null;
            setSeasonDetail(sDoc);

            const resolvedNum = Number(sDoc?.seasonNumber ?? sDoc?.season ?? 1);
            if (resolvedNum >= 2) {
                const [sumRes, rtmRes] = await Promise.all([
                    getRetentionSummary(selectedSeasonId),
                    getRtmState(selectedSeasonId).catch(() => null)
                ]);
                setSummary(sumRes);
                setRtmState(rtmRes?.rtmState || null);
            } else {
                setSummary(null);
                setRtmState(null);
            }
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load retention workspace.');
        } finally {
            setLoading(false);
        }
    }, [selectedSeasonId]);

    useEffect(() => {
        loadWorkspace();
    }, [loadWorkspace]);

    const handleChildRetentionUpdated = useCallback(async () => {
        await Promise.all([loadWorkspace(), refreshContext(false)]);
    }, [loadWorkspace, refreshContext]);

    const retentionConfig = summary?.retentionConfig || activeSeason?.retentionConfig || {};
    const maxRetentions = Number(retentionConfig?.maxRetentions ?? 0);
    const baseRtmCards = Number(retentionConfig?.baseRtmCards ?? 0);
    const teams = useMemo(() => (Array.isArray(summary?.teams) ? summary.teams : []), [summary]);

    const metrics = useMemo(() => {
        return teams.reduce(
            (acc, team) => {
                const b = computeTeamRtmBreakdown(team, maxRetentions, baseRtmCards);
                acc.totalRetained += b.retainedCount;
                acc.totalAvailableRtm += b.availableRtm;
                acc.totalUsedRtm += b.usedRtm;
                acc.totalBonusRtm += b.bonusRtm;
                return acc;
            },
            { totalRetained: 0, totalAvailableRtm: 0, totalUsedRtm: 0, totalBonusRtm: 0 }
        );
    }, [teams, maxRetentions, baseRtmCards]);

    const tableRows = useMemo(() => {
        return teams.map((team) => {
            const breakdown = computeTeamRtmBreakdown(team, maxRetentions, baseRtmCards);
            return {
                _id: team._id || team.code,
                code: team.code,
                name: team.name,
                remainingPurse: team.remainingPurse,
                retentionCost: team.retentionCost || 0,
                retainedPlayers: team.retainedPlayers || [],
                rtmHistory: team.rtmHistory || [],
                ...breakdown
            };
        });
    }, [teams, maxRetentions, baseRtmCards]);

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={Repeat}
                title="No Child Season Selected"
                description="Choose a Parent Tournament and Child Season from the context bar above to manage Retention & RTM."
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green text-slate-950 text-xs font-bold hover:bg-emerald-400 transition-colors"
                    >
                        <ArrowLeft size={14} /> Browse Tournaments
                    </Link>
                }
            />
        );
    }

    if (loading && !seasonDetail) {
        return <LoadingState label="Loading Retention & RTM workspace..." />;
    }

    const rtmColumns = [
        {
            key: 'code',
            label: 'Franchise',
            render: (row) => (
                <div>
                    <p className="font-bold text-white text-xs">{row.code}</p>
                    <p className="text-[11px] text-slate-400">{row.name}</p>
                </div>
            )
        },
        {
            key: 'retainedCount',
            label: 'Retained Players',
            render: (row) => (
                <div className="space-y-1">
                    <span className="text-xs font-bold text-amber-300 tabular-nums">
                        {row.retainedCount} / {maxRetentions}
                    </span>
                    {row.retainedPlayers.length > 0 && (
                        <div className="flex flex-wrap gap-1 max-w-xs">
                            {row.retainedPlayers.map((rp, i) => (
                                <span
                                    key={rp.player?._id || i}
                                    className="px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[10px] text-slate-300 whitespace-nowrap"
                                >
                                    {rp.player?.name || 'Player'} ({toCr(rp.cost)})
                                </span>
                            ))}
                        </div>
                    )}
                </div>
            )
        },
        {
            key: 'retentionCost',
            label: 'Retention Spend',
            align: 'right',
            render: (row) => (
                <span className="font-semibold text-slate-200 tabular-nums">{toCr(row.retentionCost)}</span>
            )
        },
        {
            key: 'remainingPurse',
            label: 'Purse Left',
            align: 'right',
            render: (row) => (
                <span className="font-semibold text-emerald-300 tabular-nums">{toCr(row.remainingPurse)}</span>
            )
        },
        {
            key: 'baseRtm',
            label: 'Base',
            align: 'center',
            render: (row) => <span className="tabular-nums text-slate-300">{row.baseRtm}</span>
        },
        {
            key: 'unusedRetention',
            label: 'Unused Slot Bonus',
            align: 'center',
            render: (row) => <span className="tabular-nums text-blue-300">+{row.unusedRetention}</span>
        },
        {
            key: 'bonusRtm',
            label: 'Admin Bonus',
            align: 'center',
            render: (row) => <span className="tabular-nums text-purple-300">+{row.bonusRtm}</span>
        },
        {
            key: 'usedRtm',
            label: 'Used',
            align: 'center',
            render: (row) => <span className="tabular-nums text-slate-400">-{row.usedRtm}</span>
        },
        {
            key: 'availableRtm',
            label: 'Available RTM',
            align: 'right',
            render: (row) => (
                <span
                    className="inline-flex items-center px-2.5 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-extrabold text-xs tabular-nums"
                    title={`Available RTM = Base (${row.baseRtm}) + Unused Retention (${row.unusedRetention}) + Admin Bonus (${row.bonusRtm}) - Used (${row.usedRtm})`}
                >
                    {row.availableRtm}
                </span>
            )
        }
    ];

    return (
        <div className="space-y-6">
            {/* Header Banner */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        {selectedParent?.name && <StatusBadge label={selectedParent.name} variant="blue" />}
                        <StatusBadge
                            label={activeSeason?.seasonName || `Season ${seasonNumber}`}
                            variant={isSeasonTwoPlus ? 'green' : 'gold'}
                        />
                        {activeSeason?.seasonPhase && <StatusBadge phase={activeSeason.seasonPhase} />}
                        {isSeasonTwoPlus && (
                            <StatusBadge
                                label={summary?.retentionLocked ? 'Retention Locked' : 'Retention Open'}
                                variant={summary?.retentionLocked ? 'gold' : 'green'}
                            />
                        )}
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Retention &amp; RTM Operations</h2>
                    <p className="text-xs text-slate-400">
                        Season-isolated pre-auction retention limits, pricing slots, lock conversion, bonus RTM awards, and live RTM monitor.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={loadWorkspace}
                        disabled={loading}
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200 transition-colors"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        <span>Refresh</span>
                    </button>
                    <Link
                        to="/admin/auction"
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-xs font-semibold text-admin-green transition-colors"
                    >
                        <Gavel size={14} />
                        <span>Open Auction Stage</span>
                    </Link>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {isEndedOrClosed && (
                <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2.5">
                    <Lock size={16} className="shrink-0 text-amber-400" />
                    <span>
                        This season is <strong>{activeSeason?.status}</strong>. Retention and RTM states are preserved as read-only historical records.
                    </span>
                </div>
            )}

            {/* Season 1 N/A Notice */}
            {!isSeasonTwoPlus ? (
                <EmptyState
                    icon={Shield}
                    title="Retention & RTM Not Applicable to Season 1"
                    description={`"${activeSeason?.seasonName || 'Season 1'}" runs on legacy Season 1 collections where teams draft full squads fresh from the auction pool without carry-over retentions or RTM cards. Switch to a Season 2+ child season in the context bar to configure Retention & RTM.`}
                    action={
                        <div className="flex flex-wrap justify-center gap-3">
                            <Link
                                to={`/admin/seasons/${selectedSeasonId}`}
                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200"
                            >
                                Season Workspace
                            </Link>
                            <Link
                                to="/admin/auction"
                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green text-slate-950 text-xs font-bold"
                            >
                                Go to Auction Management
                            </Link>
                        </div>
                    }
                />
            ) : (
                <>
                    {/* KPI Cards */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <StatCard
                            label="Retention Status"
                            value={summary?.retentionLocked ? 'Locked' : 'Unlocked'}
                            subtext={
                                summary?.retentionConversionAppliedAt
                                    ? `Converted ${new Date(summary.retentionConversionAppliedAt).toLocaleString()}`
                                    : 'Selections & config editable before lock'
                            }
                            icon={summary?.retentionLocked ? Lock : Unlock}
                            accent={summary?.retentionLocked ? 'gold' : 'green'}
                        />
                        <StatCard
                            label="Retained Players"
                            value={metrics.totalRetained}
                            subtext={`Max ${maxRetentions} slot(s) per franchise (${retentionConfig?.pricingMode || 'Not configured'})`}
                            icon={Users}
                            accent="blue"
                        />
                        <StatCard
                            label="Available RTM Cards"
                            value={metrics.totalAvailableRtm}
                            subtext="Base + Unused Retention + Bonus - Used"
                            icon={Repeat}
                            accent="green"
                        />
                        <StatCard
                            label="Used / Bonus RTM"
                            value={`${metrics.totalUsedRtm} / +${metrics.totalBonusRtm}`}
                            subtext={`Base allocation: ${baseRtmCards} card(s) per team`}
                            icon={Shield}
                            accent="gold"
                        />
                    </div>

                    {/* Active or Recently Completed RTM Auction Monitor */}
                    {(rtmState?.active || (rtmState?.phase === 'COMPLETED' && rtmState?.winnerTeamCode)) && (
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                                    Live RTM Bid Decision Monitor
                                </h3>
                                <StatusBadge label={rtmState.phase} variant={rtmState.active ? 'gold' : 'green'} pulse={rtmState.active} />
                            </div>
                            <RtmAuctionPanel
                                tournamentId={selectedSeasonId}
                                rtmState={rtmState}
                                currentPlayer={rtmState.player}
                                teams={teams}
                                myTeamCode={null}
                                onCompletedRefresh={loadWorkspace}
                            />
                        </div>
                    )}

                    {/* Franchise-by-Franchise RTM Formula Breakdown */}
                    <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h3 className="text-base font-bold text-white">Team Retention &amp; RTM Allocation Breakdown</h3>
                                <p className="text-xs text-slate-400">
                                    Available RTM = Base ({baseRtmCards}) + Unused Retention Slots + Admin Bonus − Used RTM Cards.
                                </p>
                            </div>
                        </div>
                        <DataTable
                            columns={rtmColumns}
                            data={tableRows}
                            keyField="_id"
                            searchable
                            searchPlaceholder="Search franchise code or name..."
                            searchKeys={['code', 'name']}
                            loading={loading}
                            emptyTitle="No Season Teams Found"
                            emptyDescription="Seed teams into this child season before configuring retention & RTM."
                        />
                    </div>

                    {/* Reusable Admin Retention Controls (Config, Slot Prices, Lock & Convert, Bonus RTM, Audit Log) */}
                    <AdminRetentionPanel
                        tournament={{ ...activeSeason, season: seasonNumber }}
                        onRetentionUpdated={handleChildRetentionUpdated}
                    />
                </>
            )}
        </div>
    );
};

export default RetentionRtmPage;
