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
import { useSocket } from '../../context/SocketContext';
import {
    getAdminSeasonDetail,
    getRetentionSummary,
    getRtmState
} from '../../services/api';
import PageHeader from '../../components/admin/PageHeader';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import DataTable from '../../components/admin/DataTable';
import Tabs from '../../components/admin/Tabs';
import EmptyState from '../../components/admin/EmptyState';
import LoadingState from '../../components/admin/LoadingState';
import AdminRetentionPanel from '../../components/AdminRetentionPanel';
import RtmAuctionPanel from '../../components/RtmAuctionPanel';
import { toCr } from '../../utils/formatCurrency';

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
    const { selectedSeason, selectedSeasonId, refreshContext } = useAdminContext();
    const { socket } = useSocket();

    const [seasonDetail, setSeasonDetail] = useState(null);
    const [summary, setSummary] = useState(null);
    const [rtmState, setRtmState] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [activeTab, setActiveTab] = useState('OVERVIEW');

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

    useEffect(() => {
        if (!socket || !selectedSeasonId) return;
        socket.emit('season:join_admin_room', selectedSeasonId);

        const handleRetentionEvent = (payload) => {
            if (payload?.seasonId && String(payload.seasonId) !== String(selectedSeasonId)) return;
            loadWorkspace();
        };

        socket.on('retention:submitted', handleRetentionEvent);
        socket.on('retention:updated', handleRetentionEvent);
        socket.on('retention:locked', handleRetentionEvent);
        socket.on('rtm:cards_updated', handleRetentionEvent);

        return () => {
            socket.off('retention:submitted', handleRetentionEvent);
            socket.off('retention:updated', handleRetentionEvent);
            socket.off('retention:locked', handleRetentionEvent);
            socket.off('rtm:cards_updated', handleRetentionEvent);
        };
    }, [socket, selectedSeasonId, loadWorkspace]);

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
                retentionSubmitted: Boolean(team.retentionSubmitted),
                retentionSubmittedAt: team.retentionSubmittedAt || null,
                retentionStatus: team.retentionStatus || (team.retentionSubmitted ? 'SUBMITTED' : 'NOT_SUBMITTED'),
                retentionStatusLabel: team.retentionStatusLabel || (team.retentionSubmitted ? 'Final retention submitted' : 'Not submitted'),
                rtmHistory: team.rtmHistory || [],
                ...breakdown
            };
        });
    }, [teams, maxRetentions, baseRtmCards]);

    if (!selectedSeasonId) {
        return (
            <EmptyState
                icon={Repeat}
                title="No Season Selected"
                description="Choose a tournament and season from the header to manage Retention & RTM."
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
        return <LoadingState label="Loading Retention & RTM..." />;
    }

    const rtmColumns = [
        {
            key: 'code',
            label: 'Franchise',
            render: (row) => (
                <div>
                    <p className="font-semibold text-[#111827]">{row.code}</p>
                    <p className="text-xs text-[#64748B]">{row.name}</p>
                </div>
            )
        },
        {
            key: 'retentionStatus',
            label: 'Decision Status',
            render: (row) => {
                const variant = row.retentionStatus === 'SUBMITTED'
                    ? 'green'
                    : row.retentionStatus === 'CLOSED'
                        ? 'gold'
                        : row.retentionStatus === 'LEGACY_PARTIAL'
                            ? 'gold'
                            : 'neutral';
                return (
                    <div className="space-y-1">
                        <StatusBadge label={row.retentionStatusLabel} variant={variant} />
                        {row.retentionSubmittedAt && (
                            <p className="text-[11px] text-[#64748B] tabular-nums">
                                {new Date(row.retentionSubmittedAt).toLocaleString()}
                            </p>
                        )}
                    </div>
                );
            }
        },
        {
            key: 'retainedCount',
            label: 'Retained',
            render: (row) => (
                <div className="space-y-1">
                    <span className="text-sm font-medium text-[#111827] tabular-nums">
                        {row.retainedCount} / {maxRetentions}
                    </span>
                    {row.retainedPlayers.length > 0 && (
                        <div className="flex flex-wrap gap-1 max-w-xs">
                            {row.retainedPlayers.map((rp, i) => (
                                <span
                                    key={rp.player?._id || i}
                                    className="px-2 py-0.5 rounded bg-[#F8FAFC] border border-[#E2E8F0] text-[11px] text-[#111827]"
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
            numeric: true,
            render: (row) => <span className="text-[#111827]">{toCr(row.retentionCost)}</span>
        },
        {
            key: 'remainingPurse',
            label: 'Purse Left',
            align: 'right',
            numeric: true,
            render: (row) => <span className="font-medium text-[#059669]">{toCr(row.remainingPurse)}</span>
        },
        {
            key: 'rtmBreakdown',
            label: 'RTM Breakdown',
            render: (row) => (
                <div className="text-[11px] tabular-nums space-y-0.5 whitespace-nowrap">
                    <div className="text-[#111827]">
                        <span className="text-[#64748B]">Base:</span> <strong>{row.baseRtm}</strong>
                        <span className="mx-1.5 text-[#CBD5E1]">|</span>
                        <span className="text-[#2563EB]">Unused: +{row.unusedRetention}</span>
                    </div>
                    <div className="text-[#111827]">
                        <span className="text-[#D97706]">Bonus: +{row.bonusRtm}</span>
                        <span className="mx-1.5 text-[#CBD5E1]">|</span>
                        <span className="text-[#64748B]">Used: -{row.usedRtm}</span>
                    </div>
                </div>
            )
        },
        {
            key: 'availableRtm',
            label: 'Available RTM',
            align: 'right',
            numeric: true,
            render: (row) => (
                <StatusBadge label={row.availableRtm} variant="green" />
            )
        }
    ];

    const tabs = [
        { id: 'OVERVIEW', label: 'Team Retention & RTM', count: tableRows.length },
        { id: 'CONFIGURATION', label: 'Rules & Locks' }
    ];

    return (
        <div className="space-y-6">
            <PageHeader
                title="Retention & RTM"
                description={
                    isSeasonTwoPlus
                        ? `Max ${maxRetentions} retentions · Base ${baseRtmCards} RTM · Pricing: ${retentionConfig?.pricingMode || 'Unconfigured'}`
                        : 'Legacy Season 1 full-auction configuration'
                }
                badge={
                    isSeasonTwoPlus && (
                        <StatusBadge
                            label={summary?.retentionLocked ? 'Locked' : 'Open'}
                            variant={summary?.retentionLocked ? 'gold' : 'green'}
                        />
                    )
                }
                actions={
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={loadWorkspace}
                            disabled={loading}
                            className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"
                            title="Refresh"
                        >
                            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        </button>
                        <Link
                            to="/admin/auction"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium"
                        >
                            <Gavel size={14} /> Live Auction
                        </Link>
                    </div>
                }
            />

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {isEndedOrClosed && (
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
                    <Lock size={14} className="shrink-0" />
                    <span>Historical read-only season. Retention and RTM records are preserved permanently.</span>
                </div>
            )}

            {!isSeasonTwoPlus ? (
                <EmptyState
                    icon={Shield}
                    title="Retention & RTM Unavailable in Season 1"
                    description="Season 1 drafts complete fresh squads without carry-over retentions or RTM cards. Switch to a Season 2+ edition to manage Retention & RTM."
                    action={
                        <Link
                            to="/admin/auction"
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] text-white text-sm font-medium"
                        >
                            Open Live Auction
                        </Link>
                    }
                />
            ) : (
                <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <StatCard
                            label="Status"
                            value={summary?.retentionLocked ? 'Locked' : 'Unlocked'}
                            subtext={
                                summary?.summaryStats
                                    ? `${summary.summaryStats.submittedCount}/${summary.summaryStats.totalCount} teams submitted`
                                    : (summary?.retentionLocked ? 'Ready for auction' : 'Editable before lock')
                            }
                            icon={summary?.retentionLocked ? Lock : Unlock}
                            accent={summary?.retentionLocked ? 'gold' : 'green'}
                        />
                        <StatCard
                            label="Retained Players"
                            value={metrics.totalRetained}
                            subtext={`Max ${maxRetentions} per team`}
                            icon={Users}
                            accent="blue"
                        />
                        <StatCard
                            label="Available RTM Cards"
                            value={metrics.totalAvailableRtm}
                            subtext="Base + Unused + Bonus - Used"
                            icon={Repeat}
                            accent="green"
                        />
                        <StatCard
                            label="Used / Bonus RTM"
                            value={`${metrics.totalUsedRtm} / +${metrics.totalBonusRtm}`}
                            subtext={`Base: ${baseRtmCards} per team`}
                            icon={Shield}
                            accent="neutral"
                        />
                    </div>

                    {(rtmState?.active || (rtmState?.phase === 'COMPLETED' && rtmState?.winnerTeamCode)) && (
                        <RtmAuctionPanel
                            tournamentId={selectedSeasonId}
                            rtmState={rtmState}
                            currentPlayer={rtmState.player}
                            teams={teams}
                            myTeamCode={null}
                            onCompletedRefresh={loadWorkspace}
                        />
                    )}

                    <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

                    {activeTab === 'OVERVIEW' && (
                        <DataTable
                            columns={rtmColumns}
                            data={tableRows}
                            keyField="_id"
                            searchable
                            searchPlaceholder="Search franchise code or name..."
                            searchKeys={['code', 'name']}
                            loading={loading}
                            emptyTitle="No Season Teams Found"
                            emptyDescription="Seed teams into this child season before configuring retention."
                        />
                    )}

                    {activeTab === 'CONFIGURATION' && (
                        <AdminRetentionPanel
                            tournament={{ ...activeSeason, season: seasonNumber }}
                            onRetentionUpdated={handleChildRetentionUpdated}
                        />
                    )}
                </>
            )}
        </div>
    );
};

export default RetentionRtmPage;
