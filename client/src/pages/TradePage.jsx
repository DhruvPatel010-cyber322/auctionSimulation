import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import {
    getTeams,
    getAuctionStatus,
    createTradeProposal,
    getTradeProposals,
    getCompletedTrades,
    respondTradeProposal,
    counterTradeProposal,
    cancelTradeProposal
} from '../services/api';
import { toCr } from '../utils/formatCurrency';
import {
    TRADE_MODES,
    TRADE_MODE_META,
    computeClientProjections,
    inferTradeMode,
    getTradeStructureLabel,
    filterTradeRoster,
    formatTradePlayerPrice,
    getTeamTradeRoster,
    resolveIsPlayerOverseas
} from '../utils/tradeProjection';
import {
    TRADE_STEPS,
    getVisibleTradeSteps,
    getStepLabel,
    getNextTradeStep,
    getPrevTradeStep,
    canAdvanceTradeStep,
    buildTradeStepSummary
} from '../utils/tradeStepper';
import {
    ArrowLeftRight,
    Check,
    X,
    Clock,
    AlertTriangle,
    Send,
    User,
    Plane,
    Lock,
    Ban,
    Coins,
    History,
    ChevronDown,
    ChevronUp,
    ShieldAlert,
    Search,
    CheckCircle2
} from 'lucide-react';
import { cn } from '../lib/utils';
import { toast } from 'react-hot-toast';
import TeamLogo from '../components/TeamLogo';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

const STATUS_BADGE_MAP = {
    PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
    COUNTERED: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    COMPLETED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    ACCEPTED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    REJECTED: 'bg-red-100 text-red-800 border-red-200',
    CANCELLED: 'bg-slate-100 text-slate-700 border-slate-200',
    EXPIRED: 'bg-orange-100 text-orange-800 border-orange-200'
};

const ROLE_FILTERS = [
    { id: 'ALL', label: 'All Roles' },
    { id: 'BAT', label: 'Batsmen' },
    { id: 'BOWL', label: 'Bowlers' },
    { id: 'AR', label: 'All-Rounders' },
    { id: 'WK', label: 'Wicketkeepers' }
];

const NATIONALITY_FILTERS = [
    { id: 'ALL', label: 'All' },
    { id: 'DOMESTIC', label: 'Indian' },
    { id: 'OVERSEAS', label: 'Overseas' }
];

const RosterPickerPanel = ({ title, roster = [], selected = [], onToggle, accent = 'emerald', emptyHint }) => {
    const [search, setSearch] = useState('');
    const [roleFilter, setRoleFilter] = useState('ALL');
    const [nationality, setNationality] = useState('ALL');

    const filtered = useMemo(
        () => filterTradeRoster(roster, { search, role: roleFilter, nationality }),
        [roster, search, roleFilter, nationality]
    );

    const selectedIds = useMemo(() => new Set(selected.map((p) => String(p._id))), [selected]);
    const borderSelected = accent === 'emerald' ? 'border-emerald-500 bg-emerald-50/70' : 'border-blue-500 bg-blue-50/70';

    return (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <h4 className="font-bold text-slate-900 text-sm">{title}</h4>
                <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 tabular-nums">
                    {selected.length} selected
                </span>
            </div>

            <div className="space-y-2">
                <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                        type="text"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search player name or role..."
                        className="w-full h-9 pl-8 pr-3 rounded-lg border border-slate-200 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-500"
                    />
                </div>
                <div className="grid grid-cols-2 gap-2 sm:hidden">
                    <select
                        aria-label="Filter by role"
                        value={roleFilter}
                        onChange={(e) => setRoleFilter(e.target.value)}
                        className="h-9 px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700"
                    >
                        {ROLE_FILTERS.map((rf) => (
                            <option key={rf.id} value={rf.id}>{rf.label}</option>
                        ))}
                    </select>
                    <select
                        aria-label="Filter by nationality"
                        value={nationality}
                        onChange={(e) => setNationality(e.target.value)}
                        className="h-9 px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700"
                    >
                        {NATIONALITY_FILTERS.map((nf) => (
                            <option key={nf.id} value={nf.id}>{nf.label === 'All' ? 'All Origins' : nf.label}</option>
                        ))}
                    </select>
                </div>
                <div className="hidden sm:flex flex-wrap gap-1.5">
                    {ROLE_FILTERS.map((rf) => (
                        <button
                            key={rf.id}
                            type="button"
                            onClick={() => setRoleFilter(rf.id)}
                            className={cn(
                                'px-2 py-1 rounded-md text-[11px] font-semibold border transition-colors',
                                roleFilter === rf.id
                                    ? 'bg-slate-900 text-white border-slate-900'
                                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:text-slate-900'
                            )}
                        >
                            {rf.label}
                        </button>
                    ))}
                    {NATIONALITY_FILTERS.map((nf) => (
                        <button
                            key={nf.id}
                            type="button"
                            onClick={() => setNationality(nf.id)}
                            className={cn(
                                'px-2 py-1 rounded-md text-[11px] font-semibold border transition-colors',
                                nationality === nf.id
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:text-slate-900'
                            )}
                        >
                            {nf.label}
                        </button>
                    ))}
                </div>
            </div>

            {filtered.length === 0 ? (
                <div className="text-center text-xs text-slate-500 py-8 space-y-2">
                    <p>
                        {roster.length === 0
                            ? emptyHint || 'No players in this franchise squad for this season.'
                            : `No players match your active filters (${roster.length} in squad).`}
                    </p>
                    {roster.length > 0 && (search || roleFilter !== 'ALL' || nationality !== 'ALL') && (
                        <button
                            type="button"
                            onClick={() => {
                                setSearch('');
                                setRoleFilter('ALL');
                                setNationality('ALL');
                            }}
                            className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold"
                        >
                            Reset Filters
                        </button>
                    )}
                </div>
            ) : (
                <div className="max-h-72 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
                    {filtered.map((p) => {
                        const isSelected = selectedIds.has(String(p._id));
                        const locked = Boolean(p.hasBeenTraded);
                        const isOS = resolveIsPlayerOverseas(p);
                        return (
                            <button
                                key={p._id}
                                type="button"
                                onClick={() => onToggle(p)}
                                disabled={locked}
                                className={cn(
                                    'w-full text-left flex items-center justify-between gap-3 p-3 rounded-xl border transition-all',
                                    locked
                                        ? 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                                        : isSelected
                                        ? borderSelected
                                        : 'bg-white border-slate-200 hover:border-slate-300'
                                )}
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div
                                        className={cn(
                                            'w-5 h-5 rounded-md border flex items-center justify-center shrink-0',
                                            isSelected ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-300 bg-white'
                                        )}
                                    >
                                        {isSelected && <Check size={12} />}
                                    </div>
                                    <div className="min-w-0">
                                        <p className="font-semibold text-xs sm:text-sm text-slate-900 truncate">{p.name}</p>
                                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                            <span>{p.role || 'Player'}</span>
                                            {isOS && (
                                                <span className="inline-flex items-center gap-0.5 text-blue-600 font-semibold">
                                                    · <Plane size={10} /> OS
                                                </span>
                                            )}
                                            {p.isInPlaying11 && (
                                                <span className="text-amber-700 font-semibold">· In XI</span>
                                            )}
                                            {locked && (
                                                <span className="inline-flex items-center gap-0.5 text-red-600 font-semibold">
                                                    · <Lock size={10} /> Already Traded (1 per season)
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                <span className="text-xs font-bold text-slate-700 tabular-nums shrink-0">
                                    {formatTradePlayerPrice(p)}
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

const ProjectionSummaryCard = ({ projection }) => {
    if (!projection) return null;
    const renderRow = (side) => (
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900 text-sm">{side.code}</span>
                {side.deltaPurse !== 0 && (
                    <span
                        className={cn(
                            'text-xs font-bold tabular-nums px-2 py-0.5 rounded-full',
                            side.deltaPurse > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'
                        )}
                    >
                        {side.deltaPurse > 0 ? `+₹${toCr(side.deltaPurse)} Cr` : `-₹${toCr(Math.abs(side.deltaPurse))} Cr`}
                    </span>
                )}
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div>
                    <p className="text-[10px] text-slate-500 font-semibold uppercase">Purse</p>
                    <p className="font-bold text-slate-900">
                        ₹{toCr(side.currentPurse)} →{' '}
                        <span className={side.projectedPurse < 0 ? 'text-red-600' : 'text-emerald-700'}>
                            ₹{toCr(side.projectedPurse)} Cr
                        </span>
                    </p>
                </div>
                <div>
                    <p className="text-[10px] text-slate-500 font-semibold uppercase">Squad</p>
                    <p className="font-bold text-slate-900">
                        {side.currentSquad} → {side.projectedSquad}
                    </p>
                </div>
                <div>
                    <p className="text-[10px] text-slate-500 font-semibold uppercase">Overseas</p>
                    <p className="font-bold text-slate-900">
                        {side.currentOS} → {side.projectedOS}
                    </p>
                </div>
            </div>
        </div>
    );

    return (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {renderRow(projection.sender)}
            {renderRow(projection.receiver)}
        </div>
    );
};

const TradePage = () => {
    const { user } = useAuth();
    const { socket } = useSocket();

    const [teams, setTeams] = useState([]);
    const [myTeam, setMyTeam] = useState(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [isTradingOpen, setIsTradingOpen] = useState(false);
    const [isReadOnly, setIsReadOnly] = useState(false);
    const [seasonStatus, setSeasonStatus] = useState('ACTIVE');
    const [limits, setLimits] = useState({ maxSquadSize: 25, maxOverseas: 8, minSquadSize: 0, maxPurseCeiling: null });

    // Guided Create Proposal State
    const [targetTeam, setTargetTeam] = useState(null);
    const [tradeMode, setTradeMode] = useState(TRADE_MODES.EXCHANGE);
    const [offerPlayers, setOfferPlayers] = useState([]);
    const [requestPlayers, setRequestPlayers] = useState([]);
    const [payerSide, setPayerSide] = useState('NONE');
    const [purseAmount, setPurseAmount] = useState('');
    const [tradeNote, setTradeNote] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [mobileStep, setMobileStep] = useState(TRADE_STEPS.PARTNER_AND_MODE);
    const [stepError, setStepError] = useState('');
    const [createConfirmOpen, setCreateConfirmOpen] = useState(false);

    // Proposals, Confirmations & Completed History State
    const [activeTab, setActiveTab] = useState('CREATE');
    const [proposals, setProposals] = useState({ sent: [], received: [], completed: [] });
    const [proposalError, setProposalError] = useState('');
    const [actingProposalId, setActingProposalId] = useState(null);
    const [expandedHistoryIds, setExpandedHistoryIds] = useState({});
    const [acceptConfirmTarget, setAcceptConfirmTarget] = useState(null);
    const [rejectConfirmTarget, setRejectConfirmTarget] = useState(null);
    const [cancelConfirmTarget, setCancelConfirmTarget] = useState(null);

    // Counteroffer Modal State
    const [counteringProposal, setCounteringProposal] = useState(null);
    const [counterMode, setCounterMode] = useState(TRADE_MODES.EXCHANGE);
    const [counterOfferPlayers, setCounterOfferPlayers] = useState([]);
    const [counterRequestPlayers, setCounterRequestPlayers] = useState([]);
    const [counterPayerSide, setCounterPayerSide] = useState('NONE');
    const [counterPurseAmount, setCounterPurseAmount] = useState('');
    const [counterNote, setCounterNote] = useState('');
    const [counterSubmitting, setCounterSubmitting] = useState(false);

    // Pagination state
    const [proposalLimit, setProposalLimit] = useState(20);
    const [completedLimit, setCompletedLimit] = useState(20);
    const [paginationMeta, setPaginationMeta] = useState({ hasMoreSent: false, hasMoreReceived: false, hasMoreCompleted: false });

    const refreshProposals = useCallback(
        async (teamId, pLimit = proposalLimit, cLimit = completedLimit) => {
            if (!teamId) return;
            try {
                setProposalError('');
                const [propRes, compRes] = await Promise.all([
                    getTradeProposals(teamId, { limit: pLimit }),
                    getCompletedTrades({ limit: cLimit, paginated: 1 })
                ]);
                setProposals({
                    sent: propRes?.sent || [],
                    received: propRes?.received || [],
                    completed: compRes?.trades || (Array.isArray(compRes) ? compRes : [])
                });
                if (typeof propRes?.isTradingOpen === 'boolean') setIsTradingOpen(propRes.isTradingOpen);
                if (typeof propRes?.isReadOnly === 'boolean') {
                    setIsReadOnly(propRes.isReadOnly);
                    if (propRes.seasonStatus) setSeasonStatus(propRes.seasonStatus);
                    if (propRes.isReadOnly) setCounteringProposal(null);
                }
                if (propRes?.limits) setLimits(propRes.limits);
                setPaginationMeta({
                    hasMoreSent: Boolean(propRes?.pagination?.hasMoreSent),
                    hasMoreReceived: Boolean(propRes?.pagination?.hasMoreReceived),
                    hasMoreCompleted: Boolean(compRes?.hasMore)
                });
            } catch (error) {
                console.error('Error fetching trade proposals:', error);
                setProposalError(extractApiError(error, 'Failed to load trade proposals.').message);
            }
        },
        [proposalLimit, completedLimit]
    );

    const refreshTeamsAndProposals = useCallback(
        async (teamCodeOverride = null) => {
            const seasonId = user?.seasonId || null;
            const targetCode = String(teamCodeOverride || user?.code || user?.teamCode || '').trim().toUpperCase();
            const [stateData, teamsData] = await Promise.all([getAuctionStatus(seasonId), getTeams(seasonId)]);
            setIsTradingOpen(Boolean(stateData?.isTradingOpen));
            const readOnlyFlag = Boolean(
                stateData?.isReadOnly ||
                    stateData?.tournamentStatus === 'CLOSED' ||
                    stateData?.tournamentStatus === 'ARCHIVED' ||
                    stateData?.seasonPhase === 'SEASON_ENDED'
            );
            setIsReadOnly(readOnlyFlag);
            if (stateData?.tournamentStatus) setSeasonStatus(stateData.tournamentStatus);
            const normalizedTeams = Array.isArray(teamsData) ? teamsData : [];
            setTeams(normalizedTeams);
            if (targetCode) {
                const currentTeam = normalizedTeams.find(
                    (t) =>
                        String(t.code || '').trim().toUpperCase() === targetCode ||
                        String(t.id || '').trim().toUpperCase() === targetCode
                );
                setMyTeam(currentTeam || null);
                if (currentTeam) {
                    await refreshProposals(currentTeam.code || currentTeam.id);
                }
            }
        },
        [user?.code, user?.teamCode, user?.seasonId, refreshProposals]
    );

    useEffect(() => {
        setTargetTeam(null);
        setOfferPlayers([]);
        setRequestPlayers([]);
        setPayerSide('NONE');
        setPurseAmount('');
        setTradeNote('');
        setCounteringProposal(null);

        const loadData = async () => {
            try {
                setLoading(true);
                setLoadError('');
                await retryReadOperation(() => refreshTeamsAndProposals());
            } catch (error) {
                const msg = extractApiError(error, 'Failed to load trade data').message;
                setLoadError(msg);
                toast.error(msg);
            } finally {
                setLoading(false);
            }
        };
        loadData();
    }, [user?.seasonId, refreshTeamsAndProposals]);

    useEffect(() => {
        if (!socket || !myTeam?.id) return;

        const isSameSeason = (payload) => {
            if (!payload?.seasonId || !user?.seasonId) return true;
            return String(payload.seasonId) === String(user.seasonId);
        };

        const handleTradingStatus = (payload) => {
            if (!isSameSeason(payload)) return;
            setIsTradingOpen(Boolean(payload?.isOpen));
        };

        const handleProposalChanged = (payload) => {
            if (!isSameSeason(payload)) return;
            refreshProposals(myTeam.id);
        };

        const handleTradeCompleted = async (payload) => {
            if (!isSameSeason(payload)) return;
            await refreshTeamsAndProposals(myTeam.id);
        };

        const handleAuctionSync = (payload) => {
            if (!isSameSeason(payload)) return;
            if (typeof payload?.isReadOnly === 'boolean') {
                setIsReadOnly(payload.isReadOnly);
                if (payload.isReadOnly) setCounteringProposal(null);
            }
            if (typeof payload?.isTradingOpen === 'boolean') {
                setIsTradingOpen(payload.isTradingOpen);
            }
        };

        socket.on('trading:status', handleTradingStatus);
        socket.on('trade:proposed', handleProposalChanged);
        socket.on('trade:countered', handleProposalChanged);
        socket.on('trade:rejected', handleProposalChanged);
        socket.on('trade:cancelled', handleProposalChanged);
        socket.on('trade:expired', handleProposalChanged);
        socket.on('trade:completed', handleTradeCompleted);
        socket.on('auction:sync', handleAuctionSync);

        return () => {
            socket.off('trading:status', handleTradingStatus);
            socket.off('trade:proposed', handleProposalChanged);
            socket.off('trade:countered', handleProposalChanged);
            socket.off('trade:rejected', handleProposalChanged);
            socket.off('trade:cancelled', handleProposalChanged);
            socket.off('trade:expired', handleProposalChanged);
            socket.off('trade:completed', handleTradeCompleted);
            socket.off('auction:sync', handleAuctionSync);
        };
    }, [socket, myTeam?.id, user?.seasonId, refreshProposals, refreshTeamsAndProposals]);

    const handleModeChange = (nextMode) => {
        setTradeMode(nextMode);
        setStepError('');
        if (nextMode === TRADE_MODES.BUY) {
            setOfferPlayers([]);
            setPayerSide('SENDER');
        } else if (nextMode === TRADE_MODES.SELL) {
            setRequestPlayers([]);
            setPayerSide('RECEIVER');
        } else if (nextMode === TRADE_MODES.EXCHANGE) {
            setPayerSide('NONE');
            setPurseAmount('');
            if (mobileStep === TRADE_STEPS.PURSE) {
                setMobileStep(TRADE_STEPS.REVIEW);
            }
        } else if (nextMode === TRADE_MODES.EXCHANGE_WITH_PURSE && payerSide === 'NONE') {
            setPayerSide('SENDER');
        }
    };

    const handleCounterModeChange = (nextMode) => {
        setCounterMode(nextMode);
        if (nextMode === TRADE_MODES.BUY) {
            setCounterOfferPlayers([]);
            setCounterPayerSide('SENDER');
        } else if (nextMode === TRADE_MODES.SELL) {
            setCounterRequestPlayers([]);
            setCounterPayerSide('RECEIVER');
        } else if (nextMode === TRADE_MODES.EXCHANGE) {
            setCounterPayerSide('NONE');
            setCounterPurseAmount('');
        } else if (nextMode === TRADE_MODES.EXCHANGE_WITH_PURSE && counterPayerSide === 'NONE') {
            setCounterPayerSide('SENDER');
        }
    };

    const togglePlayerSelection = (player, currentList, setList) => {
        if (player.hasBeenTraded) {
            toast.error(`${player.name} has already been traded once this season.`);
            return;
        }
        const pid = String(player._id);
        const exists = currentList.some((p) => String(p._id) === pid);
        setList(exists ? currentList.filter((p) => String(p._id) !== pid) : [...currentList, player]);
    };

    const selectedTargetTeam = useMemo(() => {
        if (!targetTeam) return null;
        const targetCode = String(targetTeam.code || targetTeam.id || '').trim().toUpperCase();
        return (
            teams.find(
                (t) =>
                    (targetTeam._id && String(t._id) === String(targetTeam._id)) ||
                    (targetCode && String(t.code || t.id || '').trim().toUpperCase() === targetCode)
            ) || targetTeam
        );
    }, [teams, targetTeam]);

    const counterTargetTeam = useMemo(() => {
        if (!counteringProposal) return null;
        const otherCode = String(counteringProposal.senderTeam?.code || counteringProposal.senderTeamCode || '')
            .trim()
            .toUpperCase();
        return (
            teams.find(
                (t) =>
                    (counteringProposal.senderTeam?._id && String(t._id) === String(counteringProposal.senderTeam._id)) ||
                    (otherCode && String(t.code || t.id || '').trim().toUpperCase() === otherCode)
            ) || null
        );
    }, [counteringProposal, teams]);

    const myRoster = useMemo(() => getTeamTradeRoster(myTeam), [myTeam]);
    const targetRoster = useMemo(() => getTeamTradeRoster(selectedTargetTeam), [selectedTargetTeam]);
    const counterTargetRoster = useMemo(() => getTeamTradeRoster(counterTargetTeam), [counterTargetTeam]);

    const createProjection = useMemo(
        () =>
            computeClientProjections({
                mode: tradeMode,
                senderTeam: myTeam,
                receiverTeam: selectedTargetTeam,
                offeredPlayers: offerPlayers,
                requestedPlayers: requestPlayers,
                payerSide,
                purseAmount,
                limits
            }),
        [tradeMode, myTeam, selectedTargetTeam, offerPlayers, requestPlayers, payerSide, purseAmount, limits]
    );

    const counterProjection = useMemo(
        () =>
            computeClientProjections({
                mode: counterMode,
                senderTeam: myTeam,
                receiverTeam: counterTargetTeam,
                offeredPlayers: counterOfferPlayers,
                requestedPlayers: counterRequestPlayers,
                payerSide: counterPayerSide,
                purseAmount: counterPurseAmount,
                limits
            }),
        [counterMode, myTeam, counterTargetTeam, counterOfferPlayers, counterRequestPlayers, counterPayerSide, counterPurseAmount, limits]
    );

    const handleCreateTrade = async () => {
        if (!createProjection?.isValid || !selectedTargetTeam) {
            toast.error(createProjection?.errors?.[0] || 'Please fix trade validation issues before submitting.');
            return;
        }
        try {
            setSubmitting(true);
            await createTradeProposal({
                receiverTeamId: selectedTargetTeam._id,
                offerPlayerIds: offerPlayers.map((p) => p._id),
                requestPlayerIds: requestPlayers.map((p) => p._id),
                purseAdjustment:
                    createProjection.effectivePayerSide !== 'NONE' && createProjection.effectiveAmount > 0
                        ? { payerSide: createProjection.effectivePayerSide, amount: createProjection.effectiveAmount }
                        : { payerSide: 'NONE', amount: 0 },
                note: tradeNote
            });
            toast.success('Trade proposal sent successfully!');
            setCreateConfirmOpen(false);
            setMobileStep(TRADE_STEPS.PARTNER_AND_MODE);
            setStepError('');
            setTargetTeam(null);
            setOfferPlayers([]);
            setRequestPlayers([]);
            setPayerSide('NONE');
            setPurseAmount('');
            setTradeNote('');
            await refreshProposals(myTeam.id);
            setActiveTab('SENT');
        } catch (error) {
            toast.error(extractApiError(error, 'Failed to create trade proposal').message, { duration: 5000 });
        } finally {
            setSubmitting(false);
        }
    };

    const handleRespondConfirmed = async (proposal, status) => {
        if (actingProposalId || !proposal) return;
        try {
            setActingProposalId(proposal._id);
            await respondTradeProposal(proposal._id, status, proposal.version);
            toast.success(`Trade ${status === 'ACCEPTED' ? 'completed' : 'rejected'} successfully!`);
            if (status === 'ACCEPTED') {
                await refreshTeamsAndProposals(myTeam.id);
            } else {
                await refreshProposals(myTeam.id);
            }
        } catch (error) {
            toast.error(extractApiError(error, `Failed to ${status.toLowerCase()} trade`).message, { duration: 5000 });
            await refreshProposals(myTeam.id);
        } finally {
            setActingProposalId(null);
            setAcceptConfirmTarget(null);
            setRejectConfirmTarget(null);
        }
    };

    const handleCancelConfirmed = async (proposal) => {
        if (actingProposalId || !proposal) return;
        try {
            setActingProposalId(proposal._id);
            await cancelTradeProposal(proposal._id, 'Cancelled by proposer');
            toast.success('Trade proposal cancelled.');
            await refreshProposals(myTeam.id);
        } catch (error) {
            toast.error(extractApiError(error, 'Failed to cancel proposal').message);
        } finally {
            setActingProposalId(null);
            setCancelConfirmTarget(null);
        }
    };

    const openCounterModal = (proposal) => {
        if (!myTeam) return;
        const otherCode = String(proposal.senderTeam?.code || proposal.senderTeamCode || '').trim().toUpperCase();
        const otherTeam = teams.find(
            (t) =>
                String(t.code || t.id || '').trim().toUpperCase() === otherCode ||
                (proposal.senderTeam?._id && String(t._id) === String(proposal.senderTeam._id))
        );
        const myRosterById = new Map(
            getTeamTradeRoster(myTeam)
                .filter((p) => !p.hasBeenTraded)
                .map((p) => [String(p._id), p])
        );
        const otherRosterById = new Map(
            getTeamTradeRoster(otherTeam)
                .filter((p) => !p.hasBeenTraded)
                .map((p) => [String(p._id), p])
        );

        const initialOffer = (proposal.requestPlayers || [])
            .map((p) => myRosterById.get(String(p?._id || p?.playerId || p)))
            .filter(Boolean);
        const initialRequest = (proposal.offerPlayers || [])
            .map((p) => otherRosterById.get(String(p?._id || p?.playerId || p)))
            .filter(Boolean);

        const pa = proposal.purseAdjustment;
        let flippedSide = 'NONE';
        let amt = '';
        if (pa && Number(pa.amount) > 0 && pa.payerSide !== 'NONE') {
            flippedSide = pa.payerSide === 'SENDER' ? 'RECEIVER' : 'SENDER';
            amt = String(pa.amount);
        }

        const detectedMode = inferTradeMode(initialOffer, initialRequest, { payerSide: flippedSide, amount: Number(amt || 0) });
        setCounterMode(detectedMode);
        setCounterOfferPlayers(initialOffer);
        setCounterRequestPlayers(initialRequest);
        setCounterPayerSide(flippedSide);
        setCounterPurseAmount(amt);
        setCounterNote('');
        setCounteringProposal(proposal);
    };

    const handleSubmitCounter = async () => {
        if (!counteringProposal || !counterProjection?.isValid) {
            toast.error(counterProjection?.errors?.[0] || 'Fix counteroffer errors before sending.');
            return;
        }
        try {
            setCounterSubmitting(true);
            await counterTradeProposal(counteringProposal._id, {
                offerPlayerIds: counterOfferPlayers.map((p) => p._id),
                requestPlayerIds: counterRequestPlayers.map((p) => p._id),
                purseAdjustment:
                    counterProjection.effectivePayerSide !== 'NONE' && counterProjection.effectiveAmount > 0
                        ? { payerSide: counterProjection.effectivePayerSide, amount: counterProjection.effectiveAmount }
                        : { payerSide: 'NONE', amount: 0 },
                note: counterNote,
                expectedVersion: counteringProposal.version
            });
            toast.success('Counteroffer submitted!');
            setCounteringProposal(null);
            await refreshProposals(myTeam.id);
        } catch (error) {
            toast.error(extractApiError(error, 'Failed to submit counteroffer').message, { duration: 5000 });
            await refreshProposals(myTeam.id);
        } finally {
            setCounterSubmitting(false);
        }
    };

    const renderPursePill = (pa, senderCode, receiverCode) => {
        if (!pa || !(pa.amount > 0) || pa.payerSide === 'NONE') return null;
        const payer = pa.payerSide === 'SENDER' ? senderCode : receiverCode;
        const payee = pa.payerSide === 'SENDER' ? receiverCode : senderCode;
        return (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200 tabular-nums">
                <Coins size={12} /> {payer} pays {payee} ₹{toCr(pa.amount)} Cr
            </span>
        );
    };

    const renderPlayerSideList = (playersList = [], emptyLabel) => {
        if (!playersList.length) {
            return (
                <div className="p-3 rounded-xl bg-slate-50 border border-dashed border-slate-200 text-xs text-slate-500 italic">
                    {emptyLabel}
                </div>
            );
        }
        return (
            <div className="space-y-1.5">
                {playersList.map((p) => (
                    <div
                        key={p._id}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs"
                    >
                        <div className="min-w-0">
                            <span className="font-bold text-slate-900">{p.name}</span>
                            <span className="text-slate-500 ml-1.5">
                                ({p.role}
                                {p.isOverseas ? ', OS' : ''})
                            </span>
                        </div>
                        <span className="font-semibold text-slate-700 tabular-nums shrink-0">{formatTradePlayerPrice(p)}</span>
                    </div>
                ))}
            </div>
        );
    };

    const renderHistoryTimeline = (proposal) => {
        const history = proposal.counterOfferHistory || [];
        if (history.length === 0) return null;
        const isExpanded = Boolean(expandedHistoryIds[proposal._id]);
        return (
            <div className="mt-3 pt-3 border-t border-slate-100">
                <button
                    type="button"
                    onClick={() => setExpandedHistoryIds((prev) => ({ ...prev, [proposal._id]: !prev[proposal._id] }))}
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900"
                >
                    <History size={13} />
                    <span>Negotiation History ({history.length})</span>
                    {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
                {isExpanded && (
                    <div className="mt-2 space-y-2 pl-3 border-l-2 border-slate-200">
                        {history.map((entry) => (
                            <div key={entry.version} className="text-xs bg-slate-50 rounded-xl p-3 space-y-1">
                                <div className="flex justify-between font-bold text-slate-800">
                                    <span>
                                        v{entry.version}: {entry.proposedByCode} → {entry.toTeamCode}
                                    </span>
                                    <span className="text-slate-400 font-normal">
                                        {new Date(entry.createdAt).toLocaleString()}
                                    </span>
                                </div>
                                <div className="text-slate-600">
                                    Offers:{' '}
                                    {(entry.offerPlayerSummaries || []).map((x) => x.name).join(', ') || 'Purse only (0 players)'}{' '}
                                    | Requests:{' '}
                                    {(entry.requestPlayerSummaries || []).map((x) => x.name).join(', ') || 'Purse only (0 players)'}
                                </div>
                                {entry.purseAdjustment?.amount > 0 && entry.purseAdjustment?.payerSide !== 'NONE' && (
                                    <div className="text-amber-700 font-semibold">
                                        Purse: {entry.purseAdjustment.payerTeamCode || entry.purseAdjustment.payerSide} pays ₹
                                        {toCr(entry.purseAdjustment.amount)} Cr
                                    </div>
                                )}
                                {entry.note && <div className="text-slate-500 italic">&ldquo;{entry.note}&rdquo;</div>}
                            </div>
                        ))}
                    </div>
                )}
            </div>
        );
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center min-h-[60vh]">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-emerald-600" />
            </div>
        );
    }

    if (loadError) {
        return <PageErrorState title="Could not load Trade Desk" message={loadError} onRetry={() => refreshTeamsAndProposals()} />;
    }

    if (!myTeam) {
        return (
            <div className="max-w-xl mx-auto mt-16 p-8 bg-white rounded-3xl border border-slate-200 text-center space-y-3">
                <User size={40} className="mx-auto text-slate-400" />
                <h2 className="text-xl font-bold text-slate-900">Trade Desk Available for Team Owners</h2>
                <p className="text-sm text-slate-500">Spectators can follow completed deals from the League Table and Team pages.</p>
            </div>
        );
    }

    const otherTeams = teams.filter(
        (t) => String(t.code || t.id || '').toUpperCase() !== String(myTeam.code || myTeam.id || '').toUpperCase()
    );
    const hasPlayingXIStarterOut = offerPlayers.some((p) => p.isInPlaying11);
    const visibleSteps = getVisibleTradeSteps(tradeMode);
    const stepDraftState = {
        selectedTargetTeam,
        tradeMode,
        myTeamCode: myTeam.code,
        offerPlayers,
        requestPlayers,
        payerSide,
        purseAmount
    };
    const activeStepIdx = visibleSteps.indexOf(mobileStep);
    const effectiveMobileStep = activeStepIdx === -1 ? visibleSteps[0] : mobileStep;
    const isLastMobileStep = effectiveMobileStep === TRADE_STEPS.REVIEW;
    const isFirstMobileStep = effectiveMobileStep === TRADE_STEPS.PARTNER_AND_MODE;

    const handleAdvanceStep = () => {
        const check = canAdvanceTradeStep(effectiveMobileStep, stepDraftState);
        if (!check.ok) {
            setStepError(check.message);
            return;
        }
        setStepError('');
        setMobileStep(getNextTradeStep(effectiveMobileStep, tradeMode));
    };

    const handleBackStep = () => {
        setStepError('');
        setMobileStep(getPrevTradeStep(effectiveMobileStep, tradeMode));
    };

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 pb-16 space-y-6">
            {/* Header & Status Card */}
            <div className="bg-white rounded-2xl p-5 sm:p-6 shadow-sm border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">Trade Window</h1>
                        <span
                            className={cn(
                                'px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider border',
                                isReadOnly
                                    ? 'bg-slate-100 text-slate-700 border-slate-300'
                                    : isTradingOpen
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-red-50 text-red-700 border-red-200'
                            )}
                        >
                            {isReadOnly ? `Historical (${seasonStatus})` : isTradingOpen ? 'Window Open' : 'Window Closed'}
                        </span>
                    </div>
                    <p className="text-xs sm:text-sm text-slate-500 mt-1">
                        Single-player buys/sales with purse compensation, multi-player swaps, and live limit checks. Each player may only be traded once per season.
                    </p>
                </div>

                <div className="grid grid-cols-3 gap-2 sm:gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200 text-center shrink-0">
                    <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">Your Purse</p>
                        <p className="text-sm sm:text-base font-black text-emerald-700 tabular-nums">
                            ₹{toCr(myTeam.remainingPurse)} Cr
                        </p>
                    </div>
                    <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">Squad</p>
                        <p className="text-sm sm:text-base font-black text-slate-900 tabular-nums">
                            {myTeam.squadSize ?? 0}/{limits.maxSquadSize}
                        </p>
                    </div>
                    <div>
                        <p className="text-[10px] font-bold uppercase text-slate-400">Overseas</p>
                        <p className="text-sm sm:text-base font-black text-slate-900 tabular-nums">
                            {myTeam.overseasCount ?? 0}/{limits.maxOverseas}
                        </p>
                    </div>
                </div>
            </div>

            {isReadOnly && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3">
                    <ShieldAlert size={18} className="text-amber-700 shrink-0 mt-0.5" />
                    <p className="text-xs sm:text-sm text-amber-800">
                        This season is <strong>{seasonStatus}</strong>. Trade history remains available in read-only mode; new proposals and responses are disabled.
                    </p>
                </div>
            )}

            {proposalError && (
                <div className="bg-red-50 border border-red-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs sm:text-sm font-medium text-red-700 flex items-center gap-2">
                        <AlertTriangle size={16} className="shrink-0" />
                        <span>{proposalError}</span>
                    </p>
                    <button
                        type="button"
                        onClick={() => myTeam && refreshProposals(myTeam.code || myTeam.id)}
                        className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold text-red-700 hover:bg-red-100"
                    >
                        Retry
                    </button>
                </div>
            )}

            {/* Navigation Tabs */}
            <div className="grid grid-cols-2 sm:flex gap-2 bg-white p-1.5 rounded-2xl border border-slate-200 w-full sm:w-fit shadow-sm">
                {[
                    { id: 'CREATE', label: 'Propose Trade', badge: null },
                    { id: 'RECEIVED', label: 'Incoming', badge: proposals.received.filter((t) => t.status === 'PENDING').length },
                    { id: 'SENT', label: 'Sent', badge: proposals.sent.filter((t) => t.status === 'PENDING').length },
                    { id: 'COMPLETED', label: 'Completed', badge: proposals.completed.length }
                ].map((tab) => (
                    <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={cn(
                            'px-4 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors',
                            activeTab === tab.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                        )}
                    >
                        <span>{tab.label}</span>
                        {tab.badge > 0 && (
                            <span
                                className={cn(
                                    'px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums',
                                    activeTab === tab.id ? 'bg-emerald-500 text-white' : 'bg-slate-200 text-slate-700'
                                )}
                            >
                                {tab.badge}
                            </span>
                        )}
                    </button>
                ))}
            </div>

            {/* PROPOSE TRADE GUIDED FLOW */}
            {activeTab === 'CREATE' && (
                <div className="space-y-4 sm:space-y-6">
                    {!isTradingOpen && !isReadOnly && (
                        <div className="p-3 sm:p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 text-xs sm:text-sm flex items-center gap-2">
                            <Lock size={15} className="shrink-0" />
                            <span>Trading window is closed. You can preview trade impacts, but sending requires an open window.</span>
                        </div>
                    )}

                    {/* Mobile Stepper Progress Bar */}
                    <div className="md:hidden bg-white rounded-2xl border border-slate-200 p-2 shadow-sm">
                        <div className="flex items-center gap-1">
                            {visibleSteps.map((stepNum, idx) => {
                                const isCurrent = stepNum === effectiveMobileStep;
                                const isCompleted = idx < visibleSteps.indexOf(effectiveMobileStep);
                                return (
                                    <button
                                        key={stepNum}
                                        type="button"
                                        onClick={() => {
                                            if (isCompleted || isCurrent) {
                                                setStepError('');
                                                setMobileStep(stepNum);
                                            }
                                        }}
                                        disabled={!isCompleted && !isCurrent}
                                        className={cn(
                                            'flex-1 min-w-0 py-1.5 px-1 rounded-xl text-[10px] font-bold transition-colors flex flex-col items-center gap-0.5',
                                            isCurrent
                                                ? 'bg-emerald-600 text-white'
                                                : isCompleted
                                                ? 'bg-emerald-50 text-emerald-800'
                                                : 'bg-slate-50 text-slate-400'
                                        )}
                                    >
                                        <span className="tabular-nums leading-none">
                                            {isCompleted ? '✓' : idx + 1}
                                        </span>
                                        <span className="truncate leading-none">{getStepLabel(stepNum)}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Collapsed Completed Step Summaries (Mobile Only) */}
                    {visibleSteps.filter((s) => visibleSteps.indexOf(s) < visibleSteps.indexOf(effectiveMobileStep)).length > 0 && (
                        <div className="md:hidden space-y-1.5">
                            {visibleSteps
                                .filter((s) => visibleSteps.indexOf(s) < visibleSteps.indexOf(effectiveMobileStep))
                                .map((s) => (
                                    <button
                                        key={s}
                                        type="button"
                                        onClick={() => {
                                            setStepError('');
                                            setMobileStep(s);
                                        }}
                                        className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-left"
                                    >
                                        <span className="text-[11px] font-semibold text-slate-700 truncate">
                                            <span className="text-emerald-700 font-bold mr-1.5">{getStepLabel(s)}:</span>
                                            {buildTradeStepSummary(s, stepDraftState)}
                                        </span>
                                        <span className="text-[10px] font-bold text-emerald-700 shrink-0">Edit</span>
                                    </button>
                                ))}
                        </div>
                    )}

                    {/* Step 1: Select Franchise Partner & Trade Type (Mobile combined; Desktop stacked) */}
                    <div className={cn('space-y-4 sm:space-y-6', effectiveMobileStep === TRADE_STEPS.PARTNER_AND_MODE ? 'block' : 'hidden md:block')}>
                        <section className="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-5 space-y-3 shadow-sm">
                            <div className="flex items-center justify-between">
                                <h2 className="text-sm font-bold text-slate-900">1. Choose Franchise Partner</h2>
                                {selectedTargetTeam && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setTargetTeam(null);
                                            setRequestPlayers([]);
                                            setMobileStep(TRADE_STEPS.PARTNER_AND_MODE);
                                        }}
                                        className="text-xs font-semibold text-slate-500 hover:text-slate-900"
                                    >
                                        Change Team
                                    </button>
                                )}
                            </div>
                            {/* Mobile compact logo+code grid */}
                            <div className="grid grid-cols-5 gap-1.5 sm:hidden">
                                {otherTeams.map((team) => {
                                    const isSel =
                                        selectedTargetTeam &&
                                        String(selectedTargetTeam.code || selectedTargetTeam.id).toUpperCase() ===
                                            String(team.code || team.id).toUpperCase();
                                    return (
                                        <button
                                            key={team.id}
                                            type="button"
                                            onClick={() => {
                                                setTargetTeam(team);
                                                setRequestPlayers([]);
                                                setStepError('');
                                            }}
                                            className={cn(
                                                'p-2 rounded-xl border flex flex-col items-center gap-1 transition-all',
                                                isSel
                                                    ? 'border-emerald-500 bg-emerald-50 ring-1 ring-emerald-500'
                                                    : 'border-slate-200 bg-white'
                                            )}
                                        >
                                            <TeamLogo
                                                team={team}
                                                className="w-7 h-7 object-contain"
                                                fallbackClassName="w-7 h-7 rounded-full bg-slate-800 text-white text-[9px] font-bold"
                                            />
                                            <span className="text-[10px] font-black text-slate-900 leading-none">{team.code}</span>
                                        </button>
                                    );
                                })}
                            </div>
                            {/* Tablet/Desktop rich cards */}
                            <div className="hidden sm:grid sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                                {otherTeams.map((team) => {
                                    const isSel =
                                        selectedTargetTeam &&
                                        String(selectedTargetTeam.code || selectedTargetTeam.id).toUpperCase() ===
                                            String(team.code || team.id).toUpperCase();
                                    const teamRoster = getTeamTradeRoster(team);
                                    const tradeableCount = teamRoster.filter((p) => !p.hasBeenTraded).length;
                                    return (
                                        <button
                                            key={team.id}
                                            type="button"
                                            onClick={() => {
                                                setTargetTeam(team);
                                                setRequestPlayers([]);
                                                setStepError('');
                                            }}
                                            className={cn(
                                                'p-3 rounded-xl border text-left transition-all flex items-center gap-2.5',
                                                isSel
                                                    ? 'border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500'
                                                    : 'border-slate-200 hover:border-slate-300 bg-white'
                                            )}
                                        >
                                            <TeamLogo
                                                team={team}
                                                className="w-8 h-8 object-contain shrink-0"
                                                fallbackClassName="w-8 h-8 rounded-full bg-slate-800 text-white text-[10px] font-bold shrink-0"
                                            />
                                            <div className="min-w-0">
                                                <p className="font-bold text-xs text-slate-900 truncate">{team.code}</p>
                                                <p className="text-[11px] text-emerald-700 font-semibold tabular-nums">
                                                    ₹{toCr(team.remainingPurse)} Cr
                                                </p>
                                                <p className="text-[10px] text-slate-400">
                                                    {team.squadSize ?? 0}/{limits.maxSquadSize} · {tradeableCount} avail
                                                </p>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </section>

                        {selectedTargetTeam && (
                            <section className="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-5 space-y-2.5 shadow-sm">
                                <div className="flex items-center justify-between gap-2">
                                    <h2 className="text-sm font-bold text-slate-900">2. Select Trade Structure</h2>
                                    <span className="sm:hidden text-[11px] font-bold text-emerald-700 tabular-nums">
                                        {selectedTargetTeam.code}: ₹{toCr(selectedTargetTeam.remainingPurse)} Cr
                                    </span>
                                </div>
                                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-2.5">
                                    {TRADE_MODE_META.map((m) => {
                                        const active = tradeMode === m.id;
                                        return (
                                            <button
                                                key={m.id}
                                                type="button"
                                                onClick={() => handleModeChange(m.id)}
                                                className={cn(
                                                    'p-2.5 sm:p-3.5 rounded-xl border text-left transition-all',
                                                    active
                                                        ? 'border-emerald-600 bg-emerald-50/70 ring-1 ring-emerald-600'
                                                        : 'border-slate-200 hover:border-slate-300 bg-white'
                                                )}
                                            >
                                                <div className="flex items-center justify-between gap-1 mb-0.5 sm:mb-1">
                                                    <span className="font-bold text-xs sm:text-sm text-slate-900 truncate">{m.title}</span>
                                                    {active && <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />}
                                                </div>
                                                <p className="text-[10px] sm:text-[11px] text-slate-500 line-clamp-2">{m.subtitle}</p>
                                            </button>
                                        );
                                    })}
                                </div>
                            </section>
                        )}
                    </div>

                    {selectedTargetTeam && (
                        <>
                            {/* Step 2 (Mobile) / Step 3 (Desktop): Pick Players */}
                            <section className={cn('space-y-3', effectiveMobileStep === TRADE_STEPS.PLAYERS ? 'block' : 'hidden md:block')}>
                                <div
                                    className={cn(
                                        'grid gap-3 sm:gap-4',
                                        tradeMode === TRADE_MODES.BUY || tradeMode === TRADE_MODES.SELL
                                            ? 'grid-cols-1'
                                            : 'grid-cols-1 lg:grid-cols-2'
                                    )}
                                >
                                    {tradeMode !== TRADE_MODES.BUY && (
                                        <RosterPickerPanel
                                            key={`my-roster-${myTeam.code || myTeam.id}`}
                                            title={`Select from ${myTeam.code} (${tradeMode === TRADE_MODES.SELL ? 'Selling' : 'Offering'})`}
                                            roster={myRoster}
                                            selected={offerPlayers}
                                            onToggle={(p) => {
                                                setStepError('');
                                                togglePlayerSelection(p, offerPlayers, setOfferPlayers);
                                            }}
                                            accent="emerald"
                                            emptyHint="No players in your squad for this season yet."
                                        />
                                    )}

                                    {tradeMode !== TRADE_MODES.SELL && (
                                        <RosterPickerPanel
                                            key={`partner-roster-${selectedTargetTeam.code || selectedTargetTeam.id}`}
                                            title={`Select from ${selectedTargetTeam.code} (${tradeMode === TRADE_MODES.BUY ? 'Buying' : 'Requesting'})`}
                                            roster={targetRoster}
                                            selected={requestPlayers}
                                            onToggle={(p) => {
                                                setStepError('');
                                                togglePlayerSelection(p, requestPlayers, setRequestPlayers);
                                            }}
                                            accent="blue"
                                            emptyHint={`No players in ${selectedTargetTeam.code}'s squad for this season yet.`}
                                        />
                                    )}
                                </div>
                            </section>

                            {/* Step 3 (Mobile) / Step 4 (Desktop): Purse Compensation (auto-skipped for EXCHANGE) */}
                            {tradeMode !== TRADE_MODES.EXCHANGE && (
                                <section
                                    className={cn(
                                        'bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-3 shadow-sm',
                                        effectiveMobileStep === TRADE_STEPS.PURSE ? 'block' : 'hidden md:block'
                                    )}
                                >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                                            <Coins size={16} className="text-amber-600" />
                                            Purse Compensation (in Crores)
                                        </h2>
                                        <span className="text-xs font-semibold text-slate-500">
                                            {tradeMode === TRADE_MODES.BUY
                                                ? `${myTeam.code} pays ${selectedTargetTeam.code}`
                                                : tradeMode === TRADE_MODES.SELL
                                                ? `${selectedTargetTeam.code} pays ${myTeam.code}`
                                                : 'Choose who adds purse funds'}
                                        </span>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                                        {tradeMode === TRADE_MODES.EXCHANGE_WITH_PURSE && (
                                            <div className="md:col-span-5">
                                                <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">
                                                    Paying Franchise
                                                </label>
                                                <select
                                                    value={payerSide}
                                                    onChange={(e) => setPayerSide(e.target.value)}
                                                    className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs sm:text-sm font-semibold text-slate-900 bg-white"
                                                >
                                                    <option value="SENDER">{myTeam.code} pays {selectedTargetTeam.code}</option>
                                                    <option value="RECEIVER">{selectedTargetTeam.code} pays {myTeam.code}</option>
                                                </select>
                                            </div>
                                        )}

                                        <div className={tradeMode === TRADE_MODES.EXCHANGE_WITH_PURSE ? 'md:col-span-7' : 'md:col-span-12'}>
                                            <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">
                                                Amount (₹ Cr)
                                            </label>
                                            <div className="flex flex-wrap items-center gap-2">
                                                <input
                                                    type="number"
                                                    step="0.25"
                                                    min="0.25"
                                                    value={purseAmount}
                                                    onChange={(e) => {
                                                        setStepError('');
                                                        setPurseAmount(e.target.value);
                                                    }}
                                                    placeholder="e.g. 2.50"
                                                    className="w-32 sm:w-36 h-10 px-3 rounded-xl border border-slate-200 text-sm font-bold text-slate-900 tabular-nums focus:outline-none focus:border-emerald-500"
                                                />
                                                {[0.5, 1, 2, 5].map((preset) => (
                                                    <button
                                                        key={preset}
                                                        type="button"
                                                        onClick={() => {
                                                            setStepError('');
                                                            setPurseAmount(String(preset));
                                                        }}
                                                        className="px-2.5 sm:px-3 h-10 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-bold text-slate-700 tabular-nums"
                                                    >
                                                        ₹{preset} Cr
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                </section>
                            )}

                            {/* Step 4 (Mobile) / Step 5 (Desktop): Impact Review & Confirm */}
                            <section
                                className={cn(
                                    'bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-4 shadow-sm',
                                    effectiveMobileStep === TRADE_STEPS.REVIEW ? 'block' : 'hidden md:block'
                                )}
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <h2 className="text-sm font-bold text-slate-900">Review Before Sending</h2>
                                    <span className="text-xs font-semibold text-slate-500">
                                        {myTeam.code} ↔ {selectedTargetTeam.code}
                                    </span>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:hidden">
                                    <div>
                                        <p className="text-[11px] font-bold text-red-600 uppercase mb-1">
                                            You Send ({offerPlayers.length})
                                        </p>
                                        {renderPlayerSideList(offerPlayers, 'No outgoing players')}
                                    </div>
                                    <div>
                                        <p className="text-[11px] font-bold text-emerald-700 uppercase mb-1">
                                            You Receive ({requestPlayers.length})
                                        </p>
                                        {renderPlayerSideList(requestPlayers, 'No incoming players')}
                                    </div>
                                </div>

                                <ProjectionSummaryCard projection={createProjection} />

                                {hasPlayingXIStarterOut && (
                                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                                        <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                                        <span>
                                            Note: One or more players you are trading out are currently in your active Playing XI. Once accepted, update your Playing XI selection cleanly.
                                        </span>
                                    </div>
                                )}

                                {createProjection?.errors?.length > 0 && (
                                    <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 space-y-1">
                                        {createProjection.errors.map((err, i) => (
                                            <p key={i} className="text-xs font-semibold text-red-700 flex items-center gap-1.5">
                                                <AlertTriangle size={13} className="shrink-0" /> {err}
                                            </p>
                                        ))}
                                    </div>
                                )}

                                <div className="flex flex-col sm:flex-row gap-3">
                                    <input
                                        type="text"
                                        value={tradeNote}
                                        onChange={(e) => setTradeNote(e.target.value)}
                                        maxLength={240}
                                        placeholder="Optional pitch or rationale to partner team..."
                                        className="flex-1 h-11 px-3.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-emerald-500"
                                    />
                                    <button
                                        type="button"
                                        disabled={!isTradingOpen || isReadOnly || submitting || !createProjection?.isValid}
                                        onClick={() => setCreateConfirmOpen(true)}
                                        className="h-11 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-sm inline-flex items-center justify-center gap-2 shrink-0 transition-colors"
                                    >
                                        <Send size={15} />
                                        <span>{submitting ? 'Sending...' : 'Review & Send'}</span>
                                    </button>
                                </div>
                            </section>
                        </>
                    )}

                    {/* Mobile Inline Step Error & Back/Continue Footer */}
                    <div className="md:hidden space-y-2 pt-1">
                        {stepError && (
                            <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2 flex items-center gap-1.5">
                                <AlertTriangle size={13} className="shrink-0" /> {stepError}
                            </p>
                        )}
                        {!isLastMobileStep ? (
                            <div className="flex items-center gap-2">
                                {!isFirstMobileStep && (
                                    <button
                                        type="button"
                                        onClick={handleBackStep}
                                        className="h-11 px-4 rounded-xl border border-slate-200 bg-white text-slate-700 font-bold text-xs"
                                    >
                                        Back
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={handleAdvanceStep}
                                    className="flex-1 h-11 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-sm"
                                >
                                    Continue to {getStepLabel(getNextTradeStep(effectiveMobileStep, tradeMode))}
                                </button>
                            </div>
                        ) : (
                            !isFirstMobileStep && (
                                <button
                                    type="button"
                                    onClick={handleBackStep}
                                    className="w-full h-10 rounded-xl border border-slate-200 bg-white text-slate-700 font-bold text-xs"
                                >
                                    Back to {getStepLabel(getPrevTradeStep(effectiveMobileStep, tradeMode))}
                                </button>
                            )
                        )}
                    </div>
                </div>
            )}

            {/* INCOMING PROPOSALS TAB */}
            {activeTab === 'RECEIVED' && (
                <div className="space-y-4">
                    {proposals.received.length === 0 ? (
                        <div className="p-12 bg-white rounded-2xl border border-slate-200 text-center text-slate-500 text-sm">
                            No incoming trade proposals right now.
                        </div>
                    ) : (
                        proposals.received.map((t) => {
                            const isPending = t.status === 'PENDING';
                            const isBusy = actingProposalId === t._id;
                            return (
                                <div key={t._id} className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-4">
                                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-bold text-slate-900 text-sm">
                                                From {t.senderTeam?.code || t.senderTeamCode}
                                            </span>
                                            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-bold">
                                                {getTradeStructureLabel(t)}
                                            </span>
                                            <span className="text-[11px] text-slate-400">v{t.version || 1}</span>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            {renderPursePill(t.purseAdjustment, t.senderTeam?.code, t.receiverTeam?.code)}
                                            <span
                                                className={cn(
                                                    'px-2.5 py-0.5 rounded-full text-[11px] font-bold border uppercase',
                                                    STATUS_BADGE_MAP[t.status] || 'bg-slate-100'
                                                )}
                                            >
                                                {t.status}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div>
                                            <p className="text-xs font-bold text-emerald-700 uppercase mb-1.5">
                                                You Receive ({(t.offerPlayers || []).length})
                                            </p>
                                            {renderPlayerSideList(t.offerPlayers, 'No players received — check purse compensation above')}
                                        </div>
                                        <div>
                                            <p className="text-xs font-bold text-red-600 uppercase mb-1.5">
                                                You Send ({(t.requestPlayers || []).length})
                                            </p>
                                            {renderPlayerSideList(t.requestPlayers, 'No players requested — check purse payment above')}
                                        </div>
                                    </div>

                                    {t.note && <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-xl italic">&ldquo;{t.note}&rdquo;</p>}

                                    {isPending && !isReadOnly && (
                                        <div className="flex flex-wrap items-center gap-2 pt-2">
                                            <button
                                                type="button"
                                                disabled={!isTradingOpen || isBusy}
                                                onClick={() => setAcceptConfirmTarget(t)}
                                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5"
                                            >
                                                <Check size={15} /> Review &amp; Accept
                                            </button>
                                            <button
                                                type="button"
                                                disabled={!isTradingOpen || isBusy}
                                                onClick={() => openCounterModal(t)}
                                                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5"
                                            >
                                                <ArrowLeftRight size={15} /> Counteroffer
                                            </button>
                                            <button
                                                type="button"
                                                disabled={isBusy}
                                                onClick={() => setRejectConfirmTarget(t)}
                                                className="px-4 py-2 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5"
                                            >
                                                <X size={15} /> Reject
                                            </button>
                                        </div>
                                    )}

                                    {renderHistoryTimeline(t)}
                                </div>
                            );
                        })
                    )}
                    {paginationMeta.hasMoreReceived && (
                        <button
                            type="button"
                            onClick={() => {
                                const nextLim = proposalLimit + 20;
                                setProposalLimit(nextLim);
                                refreshProposals(myTeam.id, nextLim, completedLimit);
                            }}
                            className="w-full py-2.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50"
                        >
                            Load More Incoming
                        </button>
                    )}
                </div>
            )}

            {/* SENT PROPOSALS TAB */}
            {activeTab === 'SENT' && (
                <div className="space-y-4">
                    {proposals.sent.length === 0 ? (
                        <div className="p-12 bg-white rounded-2xl border border-slate-200 text-center text-slate-500 text-sm">
                            You have not sent any trade proposals yet.
                        </div>
                    ) : (
                        proposals.sent.map((t) => (
                            <div key={t._id} className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-bold text-slate-900 text-sm">To {t.receiverTeam?.code || t.receiverTeamCode}</span>
                                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-bold">
                                            {getTradeStructureLabel(t)}
                                        </span>
                                        <span className="text-[11px] text-slate-400">v{t.version || 1}</span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {renderPursePill(t.purseAdjustment, t.senderTeam?.code, t.receiverTeam?.code)}
                                        <span
                                            className={cn(
                                                'px-2.5 py-0.5 rounded-full text-[11px] font-bold border uppercase',
                                                STATUS_BADGE_MAP[t.status] || 'bg-slate-100'
                                            )}
                                        >
                                            {t.status}
                                        </span>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div>
                                        <p className="text-xs font-bold text-slate-500 uppercase mb-1.5">
                                            You Offered ({(t.offerPlayers || []).length})
                                        </p>
                                        {renderPlayerSideList(t.offerPlayers, 'No players offered — purse transfer')}
                                    </div>
                                    <div>
                                        <p className="text-xs font-bold text-slate-500 uppercase mb-1.5">
                                            You Requested ({(t.requestPlayers || []).length})
                                        </p>
                                        {renderPlayerSideList(t.requestPlayers, 'No players requested — purse compensation')}
                                    </div>
                                </div>

                                {t.status === 'PENDING' && !isReadOnly && (
                                    <button
                                        type="button"
                                        disabled={actingProposalId === t._id}
                                        onClick={() => setCancelConfirmTarget(t)}
                                        className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-red-50 text-slate-700 hover:text-red-700 text-xs font-bold inline-flex items-center gap-1.5"
                                    >
                                        <Ban size={14} /> Withdraw Proposal
                                    </button>
                                )}

                                {renderHistoryTimeline(t)}
                            </div>
                        ))
                    )}
                </div>
            )}

            {/* COMPLETED TRADES TAB */}
            {activeTab === 'COMPLETED' && (
                <div className="space-y-4">
                    {proposals.completed.length === 0 ? (
                        <div className="p-12 bg-white rounded-2xl border border-slate-200 text-center text-slate-500 text-sm">
                            No completed trades recorded in this season yet.
                        </div>
                    ) : (
                        proposals.completed.map((t) => (
                            <div key={t._id} className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-4">
                                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-bold text-slate-900 text-sm">
                                            {t.senderTeam?.code || t.senderTeamCode} ↔ {t.receiverTeam?.code || t.receiverTeamCode}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[11px] font-bold">
                                            {getTradeStructureLabel(t)}
                                        </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {renderPursePill(t.purseAdjustment, t.senderTeam?.code, t.receiverTeam?.code)}
                                        <span className="text-xs text-slate-400 flex items-center gap-1">
                                            <Clock size={12} /> {new Date(t.completedAt || t.createdAt).toLocaleDateString()}
                                        </span>
                                    </div>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div>
                                        <p className="text-xs font-bold text-slate-500 uppercase mb-1.5">
                                            From {t.senderTeam?.code || t.senderTeamCode}
                                        </p>
                                        {renderPlayerSideList(t.offerPlayers, 'No players transferred (purse-backed deal)')}
                                    </div>
                                    <div>
                                        <p className="text-xs font-bold text-slate-500 uppercase mb-1.5">
                                            From {t.receiverTeam?.code || t.receiverTeamCode}
                                        </p>
                                        {renderPlayerSideList(t.requestPlayers, 'No players transferred (purse-backed deal)')}
                                    </div>
                                </div>
                            </div>
                        ))
                    )}
                    {paginationMeta.hasMoreCompleted && (
                        <button
                            type="button"
                            onClick={() => {
                                const nextLim = completedLimit + 20;
                                setCompletedLimit(nextLim);
                                refreshProposals(myTeam.id, proposalLimit, nextLim);
                            }}
                            className="w-full py-2.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50"
                        >
                            Load More Completed Deals
                        </button>
                    )}
                </div>
            )}

            {/* COUNTEROFFER MODAL */}
            {counteringProposal && !isReadOnly && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-4">
                    <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200">
                        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                            <div>
                                <h3 className="text-base sm:text-lg font-bold text-slate-900">
                                    Counteroffer to {counteringProposal.senderTeam?.code} (v{counteringProposal.version || 1})
                                </h3>
                                <p className="text-xs text-slate-500">
                                    Switch structure or adjust players and purse compensation freely.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setCounteringProposal(null)}
                                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="p-5 overflow-y-auto space-y-4">
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                {TRADE_MODE_META.map((m) => (
                                    <button
                                        key={m.id}
                                        type="button"
                                        onClick={() => handleCounterModeChange(m.id)}
                                        className={cn(
                                            'p-2.5 rounded-xl border text-left text-xs font-bold transition-colors',
                                            counterMode === m.id
                                                ? 'border-indigo-600 bg-indigo-50 text-indigo-900'
                                                : 'border-slate-200 text-slate-700 hover:border-slate-300'
                                        )}
                                    >
                                        {m.shortLabel}
                                    </button>
                                ))}
                            </div>

                            <div
                                className={cn(
                                    'grid gap-4',
                                    counterMode === TRADE_MODES.BUY || counterMode === TRADE_MODES.SELL
                                        ? 'grid-cols-1'
                                        : 'grid-cols-1 md:grid-cols-2'
                                )}
                            >
                                {counterMode !== TRADE_MODES.BUY && (
                                    <RosterPickerPanel
                                        key={`counter-my-${myTeam.code || myTeam.id}`}
                                        title={`Your Players (${myTeam.code})`}
                                        roster={myRoster}
                                        selected={counterOfferPlayers}
                                        onToggle={(p) => togglePlayerSelection(p, counterOfferPlayers, setCounterOfferPlayers)}
                                        accent="emerald"
                                        emptyHint="No players in your squad for this season."
                                    />
                                )}
                                {counterMode !== TRADE_MODES.SELL && (
                                    <RosterPickerPanel
                                        key={`counter-partner-${counterTargetTeam?.code || counterTargetTeam?.id || 'other'}`}
                                        title={`Their Players (${counterTargetTeam?.code || ''})`}
                                        roster={counterTargetRoster}
                                        selected={counterRequestPlayers}
                                        onToggle={(p) => togglePlayerSelection(p, counterRequestPlayers, setCounterRequestPlayers)}
                                        accent="blue"
                                        emptyHint={`No players in ${counterTargetTeam?.code || 'opponent'}'s squad for this season.`}
                                    />
                                )}
                            </div>

                            {counterMode !== TRADE_MODES.EXCHANGE && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                                    {counterMode === TRADE_MODES.EXCHANGE_WITH_PURSE && (
                                        <div>
                                            <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">
                                                Paying Team
                                            </label>
                                            <select
                                                value={counterPayerSide}
                                                onChange={(e) => setCounterPayerSide(e.target.value)}
                                                className="w-full h-9 px-3 rounded-lg border border-slate-200 text-xs font-semibold bg-white"
                                            >
                                                <option value="SENDER">{myTeam.code} pays</option>
                                                <option value="RECEIVER">{counterTargetTeam?.code} pays</option>
                                            </select>
                                        </div>
                                    )}
                                    <div className={counterMode === TRADE_MODES.EXCHANGE_WITH_PURSE ? '' : 'sm:col-span-2'}>
                                        <label className="block text-[11px] font-bold text-slate-500 uppercase mb-1">
                                            Purse Compensation (₹ Cr)
                                        </label>
                                        <input
                                            type="number"
                                            step="0.25"
                                            min="0.25"
                                            value={counterPurseAmount}
                                            onChange={(e) => setCounterPurseAmount(e.target.value)}
                                            className="w-full h-9 px-3 rounded-lg border border-slate-200 text-sm font-bold bg-white tabular-nums"
                                        />
                                    </div>
                                </div>
                            )}

                            <ProjectionSummaryCard projection={counterProjection} />

                            {counterProjection?.errors?.length > 0 && (
                                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 space-y-1">
                                    {counterProjection.errors.map((err, i) => (
                                        <p key={i} className="font-semibold">
                                            {err}
                                        </p>
                                    ))}
                                </div>
                            )}

                            <input
                                type="text"
                                value={counterNote}
                                onChange={(e) => setCounterNote(e.target.value)}
                                placeholder="Optional counteroffer note..."
                                maxLength={240}
                                className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs sm:text-sm"
                            />
                        </div>

                        <div className="px-5 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setCounteringProposal(null)}
                                className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={counterSubmitting || !counterProjection?.isValid}
                                onClick={handleSubmitCounter}
                                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-bold"
                            >
                                {counterSubmitting ? 'Submitting...' : 'Submit Counteroffer'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* CREATE PROPOSAL CONFIRMATION DIALOG */}
            <ConfirmDialog
                open={createConfirmOpen}
                title="Confirm Trade Proposal"
                description={
                    selectedTargetTeam
                        ? `Send this proposal to ${selectedTargetTeam.code}? Sending ${offerPlayers.length} player(s) and requesting ${requestPlayers.length} player(s)${
                              createProjection?.effectiveAmount > 0
                                  ? ` with ₹${toCr(createProjection.effectiveAmount)} Cr purse adjustment (${
                                        createProjection.effectivePayerSide === 'SENDER' ? myTeam.code : selectedTargetTeam.code
                                    } pays)`
                                  : ''
                          }.`
                        : ''
                }
                confirmLabel="Send Proposal"
                variant="green"
                loading={submitting}
                onConfirm={handleCreateTrade}
                onCancel={() => !submitting && setCreateConfirmOpen(false)}
            />

            {/* ACCEPT TRADE CONFIRMATION DIALOG */}
            <ConfirmDialog
                open={Boolean(acceptConfirmTarget)}
                title="Confirm Trade Execution"
                description={
                    acceptConfirmTarget
                        ? `You are about to finalize a ${getTradeStructureLabel(acceptConfirmTarget)} with ${
                              acceptConfirmTarget.senderTeam?.code || acceptConfirmTarget.senderTeamCode
                          }. Receiving ${(acceptConfirmTarget.offerPlayers || []).length} player(s) and sending ${
                              (acceptConfirmTarget.requestPlayers || []).length
                          } player(s)${
                              acceptConfirmTarget.purseAdjustment?.amount > 0
                                  ? ` with ₹${toCr(acceptConfirmTarget.purseAdjustment.amount)} Cr purse adjustment`
                                  : ''
                          }. Traded players cannot be traded again this season and are removed from active Playing XI.`
                        : ''
                }
                confirmLabel="Confirm & Execute Trade"
                variant="green"
                loading={Boolean(actingProposalId)}
                onConfirm={() => handleRespondConfirmed(acceptConfirmTarget, 'ACCEPTED')}
                onCancel={() => setAcceptConfirmTarget(null)}
            />

            {/* REJECT CONFIRMATION DIALOG */}
            <ConfirmDialog
                open={Boolean(rejectConfirmTarget)}
                title="Reject Trade Proposal?"
                description={`Decline this proposal from ${
                    rejectConfirmTarget?.senderTeam?.code || rejectConfirmTarget?.senderTeamCode || 'partner'
                }?`}
                confirmLabel="Reject Proposal"
                variant="danger"
                loading={Boolean(actingProposalId)}
                onConfirm={() => handleRespondConfirmed(rejectConfirmTarget, 'REJECTED')}
                onCancel={() => setRejectConfirmTarget(null)}
            />

            {/* WITHDRAW PROPOSAL CONFIRMATION DIALOG */}
            <ConfirmDialog
                open={Boolean(cancelConfirmTarget)}
                title="Withdraw Sent Proposal?"
                description={`Cancel your pending trade proposal to ${
                    cancelConfirmTarget?.receiverTeam?.code || cancelConfirmTarget?.receiverTeamCode || 'partner'
                }?`}
                confirmLabel="Withdraw Proposal"
                variant="danger"
                loading={Boolean(actingProposalId)}
                onConfirm={() => handleCancelConfirmed(cancelConfirmTarget)}
                onCancel={() => setCancelConfirmTarget(null)}
            />
        </div>
    );
};

export default TradePage;
