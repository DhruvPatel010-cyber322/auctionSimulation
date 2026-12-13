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
    ShieldAlert
} from 'lucide-react';
import { cn } from '../lib/utils';
import { toast } from 'react-hot-toast';
import { PageErrorState } from '../components/FormFeedback';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';

const STATUS_BADGE_MAP = {
    PENDING: 'bg-yellow-100 text-yellow-800 border-yellow-200',
    COUNTERED: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    COMPLETED: 'bg-green-100 text-green-800 border-green-200',
    ACCEPTED: 'bg-green-100 text-green-800 border-green-200',
    REJECTED: 'bg-red-100 text-red-800 border-red-200',
    CANCELLED: 'bg-gray-100 text-gray-700 border-gray-200',
    EXPIRED: 'bg-orange-100 text-orange-800 border-orange-200'
};

function roundCurrency(val) {
    return Math.round(Number(val || 0) * 10000) / 10000;
}

function formatPriceLabel(player) {
    if (Number(player?.soldPrice) === -1) return 'Traded';
    if (player?.soldPrice == null) return '₹0.00 Cr';
    return `₹${toCr(player.soldPrice)} Cr`;
}

function computeClientProjections({
    senderTeam,
    receiverTeam,
    offeredPlayers,
    requestedPlayers,
    payerSide,
    purseAmount,
    limits
}) {
    if (!senderTeam || !receiverTeam) return null;

    const rawAmount = purseAmount === '' || purseAmount === null || purseAmount === undefined ? 0 : Number(purseAmount);
    const hasInvalidAmount = !Number.isFinite(rawAmount) || rawAmount < 0;
    const amount = hasInvalidAmount ? 0 : roundCurrency(rawAmount);
    const senderSquad = Number(senderTeam.squadSize ?? senderTeam.playersBought?.length ?? 0);
    const receiverSquad = Number(receiverTeam.squadSize ?? receiverTeam.playersBought?.length ?? 0);
    const senderOS = Number(senderTeam.overseasCount ?? 0);
    const receiverOS = Number(receiverTeam.overseasCount ?? 0);

    const outOS = offeredPlayers.filter(p => Boolean(p.isOverseas)).length;
    const inOS = requestedPlayers.filter(p => Boolean(p.isOverseas)).length;

    const senderProjSquad = senderSquad - offeredPlayers.length + requestedPlayers.length;
    const receiverProjSquad = receiverSquad - requestedPlayers.length + offeredPlayers.length;
    const senderProjOS = senderOS - outOS + inOS;
    const receiverProjOS = receiverOS - inOS + outOS;

    const senderPurseDelta = payerSide === 'SENDER' ? -amount : payerSide === 'RECEIVER' ? amount : 0;
    const receiverPurseDelta = -senderPurseDelta;

    const senderPurse = roundCurrency(senderTeam.remainingPurse ?? 0);
    const receiverPurse = roundCurrency(receiverTeam.remainingPurse ?? 0);
    const senderProjPurse = roundCurrency(senderPurse + senderPurseDelta);
    const receiverProjPurse = roundCurrency(receiverPurse + receiverPurseDelta);

    const errors = [];
    if (offeredPlayers.length === 0) errors.push(`Select at least one player from ${senderTeam.code} to offer.`);
    if (requestedPlayers.length === 0) errors.push(`Select at least one player from ${receiverTeam.code} to request.`);
    if (senderTeam.id === receiverTeam.id) errors.push('Cannot trade with your own team.');
    if (hasInvalidAmount) errors.push('Purse adjustment must be a valid non-negative number.');
    if (amount > 0 && payerSide === 'NONE') errors.push('Choose which team pays the purse adjustment.');
    if (payerSide !== 'NONE' && (!hasInvalidAmount && amount <= 0)) errors.push('Enter a purse adjustment amount greater than 0.');

    const maxSquad = limits?.maxSquadSize ?? 25;
    const maxOS = limits?.maxOverseas ?? 8;
    const minSquad = limits?.minSquadSize ?? 0;
    const maxPurseCeiling = limits?.maxPurseCeiling != null ? Number(limits.maxPurseCeiling) : null;

    if (senderProjSquad > maxSquad) errors.push(`${senderTeam.code} exceeds max squad (${senderProjSquad}/${maxSquad}).`);
    if (receiverProjSquad > maxSquad) errors.push(`${receiverTeam.code} exceeds max squad (${receiverProjSquad}/${maxSquad}).`);
    if (minSquad > 0 && senderProjSquad < minSquad) errors.push(`${senderTeam.code} falls below min squad (${senderProjSquad}/${minSquad}).`);
    if (minSquad > 0 && receiverProjSquad < minSquad) errors.push(`${receiverTeam.code} falls below min squad (${receiverProjSquad}/${minSquad}).`);
    if (senderProjOS > maxOS) errors.push(`${senderTeam.code} exceeds overseas limit (${senderProjOS}/${maxOS}).`);
    if (receiverProjOS > maxOS) errors.push(`${receiverTeam.code} exceeds overseas limit (${receiverProjOS}/${maxOS}).`);
    if (senderProjPurse < 0) errors.push(`${senderTeam.code} does not have sufficient purse (needs ₹${amount} Cr).`);
    if (receiverProjPurse < 0) errors.push(`${receiverTeam.code} does not have sufficient purse (needs ₹${amount} Cr).`);
    if (maxPurseCeiling != null && senderProjPurse > maxPurseCeiling) {
        errors.push(`${senderTeam.code} exceeds max season purse ceiling (₹${senderProjPurse} Cr > ₹${maxPurseCeiling} Cr).`);
    }
    if (maxPurseCeiling != null && receiverProjPurse > maxPurseCeiling) {
        errors.push(`${receiverTeam.code} exceeds max season purse ceiling (₹${receiverProjPurse} Cr > ₹${maxPurseCeiling} Cr).`);
    }

    return {
        sender: {
            code: senderTeam.code,
            currentSquad: senderSquad,
            projectedSquad: senderProjSquad,
            currentOS: senderOS,
            projectedOS: senderProjOS,
            currentPurse: senderPurse,
            projectedPurse: senderProjPurse,
            deltaPurse: senderPurseDelta
        },
        receiver: {
            code: receiverTeam.code,
            currentSquad: receiverSquad,
            projectedSquad: receiverProjSquad,
            currentOS: receiverOS,
            projectedOS: receiverProjOS,
            currentPurse: receiverPurse,
            projectedPurse: receiverProjPurse,
            deltaPurse: receiverPurseDelta
        },
        errors,
        isValid: errors.length === 0
    };
}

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

    // Create Proposal State
    const [targetTeam, setTargetTeam] = useState(null);
    const [offerPlayers, setOfferPlayers] = useState([]);
    const [requestPlayers, setRequestPlayers] = useState([]);
    const [payerSide, setPayerSide] = useState('NONE');
    const [purseAmount, setPurseAmount] = useState('');
    const [tradeNote, setTradeNote] = useState('');
    const [submitting, setSubmitting] = useState(false);

    // Proposals & Completed History State
    const [activeTab, setActiveTab] = useState('CREATE');
    const [proposals, setProposals] = useState({ sent: [], received: [], completed: [] });
    const [actingProposalId, setActingProposalId] = useState(null);
    const [expandedHistoryIds, setExpandedHistoryIds] = useState({});

    // Counteroffer Modal / Editor State
    const [counteringProposal, setCounteringProposal] = useState(null);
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

    const refreshProposals = useCallback(async (teamId, pLimit = proposalLimit, cLimit = completedLimit) => {
        if (!teamId) return;
        try {
            const [propRes, compRes] = await Promise.all([
                getTradeProposals(teamId, { limit: pLimit }),
                getCompletedTrades({ limit: cLimit, paginated: 1 })
            ]);
            setProposals({
                sent: propRes?.sent || [],
                received: propRes?.received || [],
                completed: compRes?.trades || (Array.isArray(compRes) ? compRes : [])
            });
            if (typeof propRes?.isTradingOpen === 'boolean') {
                setIsTradingOpen(propRes.isTradingOpen);
            }
            if (typeof propRes?.isReadOnly === 'boolean') {
                setIsReadOnly(propRes.isReadOnly);
                if (propRes.seasonStatus) setSeasonStatus(propRes.seasonStatus);
                if (propRes.isReadOnly) setCounteringProposal(null);
            }
            if (propRes?.limits) {
                setLimits(propRes.limits);
            }
            setPaginationMeta({
                hasMoreSent: Boolean(propRes?.pagination?.hasMoreSent),
                hasMoreReceived: Boolean(propRes?.pagination?.hasMoreReceived),
                hasMoreCompleted: Boolean(compRes?.hasMore)
            });
        } catch (error) {
            console.error('Error fetching trade proposals:', error);
        }
    }, [proposalLimit, completedLimit]);

    const refreshTeamsAndProposals = useCallback(async (teamCodeOverride = null) => {
        const targetCode = teamCodeOverride || user?.code || user?.teamCode;
        const [stateData, teamsData] = await Promise.all([
            getAuctionStatus(),
            getTeams()
        ]);
        setIsTradingOpen(Boolean(stateData?.isTradingOpen));
        const readOnlyFlag = Boolean(
            stateData?.isReadOnly ||
            stateData?.tournamentStatus === 'CLOSED' ||
            stateData?.tournamentStatus === 'ARCHIVED' ||
            stateData?.seasonPhase === 'SEASON_ENDED'
        );
        setIsReadOnly(readOnlyFlag);
        if (stateData?.tournamentStatus) {
            setSeasonStatus(stateData.tournamentStatus);
        }
        setTeams(teamsData || []);
        if (targetCode) {
            const currentTeam = (teamsData || []).find(t => t.id === targetCode || t.code === targetCode);
            setMyTeam(currentTeam || null);
            if (currentTeam) {
                await refreshProposals(currentTeam.id);
            }
        }
    }, [user?.code, user?.teamCode, user?.seasonId, refreshProposals]);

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
                console.error('Error loading trade data:', error);
                const msg = extractApiError(error, 'Failed to load trade data').message;
                setLoadError(msg);
                toast.error(msg);
            } finally {
                setLoading(false);
            }
        };
        loadData();
    }, [user?.seasonId, refreshTeamsAndProposals]);

    // Season-scoped Socket.IO real-time synchronization with full cleanup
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

    const togglePlayerSelection = (player, currentList, setList) => {
        if (player.hasBeenTraded) {
            toast.error(`${player.name} has already been traded once this season.`);
            return;
        }
        const exists = currentList.some(p => p._id === player._id);
        if (exists) {
            setList(currentList.filter(p => p._id !== player._id));
        } else {
            setList([...currentList, player]);
        }
    };

    const createProjection = useMemo(() => {
        return computeClientProjections({
            senderTeam: myTeam,
            receiverTeam: targetTeam,
            offeredPlayers: offerPlayers,
            requestedPlayers: requestPlayers,
            payerSide,
            purseAmount: purseAmount === '' ? 0 : Number(purseAmount),
            limits
        });
    }, [myTeam, targetTeam, offerPlayers, requestPlayers, payerSide, purseAmount, limits]);

    const counterProjection = useMemo(() => {
        if (!counteringProposal || !myTeam) return null;
        const otherCode = counteringProposal.senderTeam?.code;
        const counterTargetTeam = teams.find(t => t.code === otherCode || String(t._id) === String(counteringProposal.senderTeam?._id));
        return computeClientProjections({
            senderTeam: myTeam,
            receiverTeam: counterTargetTeam,
            offeredPlayers: counterOfferPlayers,
            requestedPlayers: counterRequestPlayers,
            payerSide: counterPayerSide,
            purseAmount: counterPurseAmount === '' ? 0 : Number(counterPurseAmount),
            limits
        });
    }, [counteringProposal, myTeam, teams, counterOfferPlayers, counterRequestPlayers, counterPayerSide, counterPurseAmount, limits]);

    const handleCreateTrade = async () => {
        if (!createProjection?.isValid) {
            toast.error(createProjection?.errors?.[0] || 'Please fix trade validation issues before submitting.');
            return;
        }
        try {
            setSubmitting(true);
            await createTradeProposal({
                receiverTeamId: targetTeam._id,
                offerPlayerIds: offerPlayers.map(p => p._id),
                requestPlayerIds: requestPlayers.map(p => p._id),
                purseAdjustment: payerSide !== 'NONE'
                    ? { payerSide, amount: Number(purseAmount) }
                    : { payerSide: 'NONE', amount: 0 },
                note: tradeNote
            });
            toast.success('Trade proposal sent successfully!');
            setTargetTeam(null);
            setOfferPlayers([]);
            setRequestPlayers([]);
            setPayerSide('NONE');
            setPurseAmount('');
            setTradeNote('');
            await refreshProposals(myTeam.id);
            setActiveTab('SENT');
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to create trade proposal';
            toast.error(msg, { duration: 5000 });
        } finally {
            setSubmitting(false);
        }
    };

    const handleRespond = async (proposal, status) => {
        if (actingProposalId) return;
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
            const msg = error.response?.data?.message || `Failed to ${status.toLowerCase()} trade`;
            toast.error(msg, { duration: 5000 });
            await refreshProposals(myTeam.id);
        } finally {
            setActingProposalId(null);
        }
    };

    const handleCancelProposal = async (proposal) => {
        if (actingProposalId) return;
        try {
            setActingProposalId(proposal._id);
            await cancelTradeProposal(proposal._id, 'Cancelled by proposer');
            toast.success('Trade proposal cancelled.');
            await refreshProposals(myTeam.id);
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to cancel proposal');
            await refreshProposals(myTeam.id);
        } finally {
            setActingProposalId(null);
        }
    };

    const openCounterModal = (proposal) => {
        const otherCode = proposal.senderTeam?.code;
        const otherTeamObj = teams.find(t => t.code === otherCode || String(t._id) === String(proposal.senderTeam?._id));
        const myPool = myTeam?.playersBought || [];
        const theirPool = otherTeamObj?.playersBought || [];

        const initialOffer = (proposal.requestPlayers || [])
            .map(rp => myPool.find(mp => String(mp._id) === String(rp._id)))
            .filter(p => p && !p.hasBeenTraded);
        const initialRequest = (proposal.offerPlayers || [])
            .map(op => theirPool.find(tp => String(tp._id) === String(op._id)))
            .filter(p => p && !p.hasBeenTraded);

        const prevPurse = proposal.purseAdjustment || {};
        let flippedSide = 'NONE';
        if (prevPurse.payerSide === 'SENDER') flippedSide = 'RECEIVER';
        else if (prevPurse.payerSide === 'RECEIVER') flippedSide = 'SENDER';

        setCounteringProposal(proposal);
        setCounterOfferPlayers(initialOffer);
        setCounterRequestPlayers(initialRequest);
        setCounterPayerSide(prevPurse.amount > 0 ? flippedSide : 'NONE');
        setCounterPurseAmount(prevPurse.amount > 0 ? String(prevPurse.amount) : '');
        setCounterNote('');
    };

    const handleSubmitCounteroffer = async () => {
        if (!counteringProposal || !counterProjection?.isValid) {
            toast.error(counterProjection?.errors?.[0] || 'Invalid counteroffer terms.');
            return;
        }
        try {
            setCounterSubmitting(true);
            await counterTradeProposal(counteringProposal._id, {
                offerPlayerIds: counterOfferPlayers.map(p => p._id),
                requestPlayerIds: counterRequestPlayers.map(p => p._id),
                purseAdjustment: counterPayerSide !== 'NONE'
                    ? { payerSide: counterPayerSide, amount: Number(counterPurseAmount) }
                    : { payerSide: 'NONE', amount: 0 },
                note: counterNote,
                expectedVersion: counteringProposal.version
            });
            toast.success('Counteroffer submitted!');
            setCounteringProposal(null);
            await refreshProposals(myTeam.id);
            setActiveTab('SENT');
        } catch (error) {
            toast.error(error.response?.data?.message || 'Failed to submit counteroffer');
            await refreshProposals(myTeam.id);
        } finally {
            setCounterSubmitting(false);
        }
    };

    if (loading) {
        return <div className="p-10 text-center text-gray-400 font-bold animate-pulse">Loading Trade System...</div>;
    }

    if (loadError && teams.length === 0) {
        return (
            <div className="max-w-3xl mx-auto p-6">
                <PageErrorState
                    title="Failed to load Trade Center"
                    message={loadError}
                    onRetry={async () => {
                        setLoading(true);
                        setLoadError('');
                        try {
                            await refreshTeamsAndProposals();
                        } catch (err) {
                            setLoadError(extractApiError(err, 'Failed to load trade data').message);
                        } finally {
                            setLoading(false);
                        }
                    }}
                />
            </div>
        );
    }

    if (!myTeam || user?.role === 'admin') {
        return (
            <div className="flex-1 flex flex-col items-center justify-center text-gray-400 h-full p-10">
                <AlertTriangle size={48} className="mb-4 opacity-50 text-yellow-500" />
                <h2 className="text-2xl font-bold text-gray-700">Not Available</h2>
                <p className="mt-2 text-center max-w-md">
                    Only logged-in team owners can access the trading system. Admins can monitor trades inside the Admin Console.
                </p>
            </div>
        );
    }

    const otherTeams = teams.filter(t => t.id !== myTeam.id);
    const myPlayers = myTeam.playersBought || [];
    const targetPlayers = targetTeam ? (targetTeam.playersBought || []) : [];

    const formatPurseBanner = (proposal) => {
        const pa = proposal?.purseAdjustment;
        if (!pa || !pa.amount || pa.payerSide === 'NONE') return null;
        const payer = pa.payerTeamCode || (pa.payerSide === 'SENDER' ? proposal.senderTeam?.code : proposal.receiverTeam?.code);
        const receiver = pa.receiverTeamCode || (pa.payerSide === 'SENDER' ? proposal.receiverTeam?.code : proposal.senderTeam?.code);
        return `${payer} pays ${receiver} ₹${toCr(pa.amount)} Cr`;
    };

    const renderPlayerCard = (p, selectedList, setSelectedList, accentColor = 'blue') => {
        const isSelected = selectedList.some(sp => sp._id === p._id);
        const isLockedTraded = Boolean(p.hasBeenTraded);
        return (
            <div
                key={p._id}
                onClick={() => !isLockedTraded && togglePlayerSelection(p, selectedList, setSelectedList)}
                className={cn(
                    'p-3 rounded-xl border-2 transition-all flex items-center gap-3',
                    isLockedTraded
                        ? 'border-gray-100 bg-gray-50 opacity-60 cursor-not-allowed'
                        : 'cursor-pointer',
                    !isLockedTraded && isSelected && (accentColor === 'blue' ? 'border-blue-500 bg-blue-50' : 'border-emerald-500 bg-emerald-50'),
                    !isLockedTraded && !isSelected && 'border-gray-100 hover:border-gray-300 bg-white'
                )}
            >
                <div className="w-10 h-10 rounded-full bg-gray-200 overflow-hidden flex-shrink-0">
                    {p.image ? <img src={p.image} alt={p.name} className="w-full h-full object-cover" /> : <User className="w-full h-full p-2 text-gray-400" />}
                </div>
                <div className="flex-1 min-w-0">
                    <div className="font-bold text-sm truncate flex items-center gap-2">
                        <span>{p.name}</span>
                        {isLockedTraded && (
                            <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                                Traded Once
                            </span>
                        )}
                        {!isLockedTraded && p.acquiredVia === 'TRADE' && (
                            <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-purple-100 text-purple-700">
                                Acquired
                            </span>
                        )}
                    </div>
                    <div className="text-xs text-gray-500 flex justify-between items-center mt-1">
                        <span className="flex items-center gap-1">
                            {p.role} {p.isOverseas && <Plane size={10} className="text-blue-500" />}
                        </span>
                        <span className="font-mono font-bold text-gray-700">{formatPriceLabel(p)}</span>
                    </div>
                </div>
                {isSelected && <div className={accentColor === 'blue' ? 'text-blue-500' : 'text-emerald-600'}><Check size={20} className="stroke-[3]" /></div>}
            </div>
        );
    };

    const renderProjectionSummary = (proj) => {
        if (!proj) return null;
        return (
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3">
                <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
                    Projected Impact (Limits: Max {limits.maxSquadSize} Squad, Max {limits.maxOverseas} Overseas
                    {limits.minSquadSize > 0 ? `, Min ${limits.minSquadSize}` : ''})
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {[proj.sender, proj.receiver].map((side) => {
                        const squadInvalid = side.projectedSquad > limits.maxSquadSize || (limits.minSquadSize > 0 && side.projectedSquad < limits.minSquadSize);
                        const osInvalid = side.projectedOS > limits.maxOverseas;
                        const purseInvalid = side.projectedPurse < 0;
                        return (
                            <div key={side.code} className="bg-white rounded-xl border border-slate-200 p-3 space-y-1.5">
                                <div className="font-black text-gray-900">{side.code}</div>
                                <div className="flex justify-between">
                                    <span className="text-gray-500">Squad Size</span>
                                    <span className={cn('font-mono font-bold', squadInvalid ? 'text-red-600' : 'text-gray-900')}>
                                        {side.currentSquad} → {side.projectedSquad} / {limits.maxSquadSize}
                                    </span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-gray-500">Overseas</span>
                                    <span className={cn('font-mono font-bold', osInvalid ? 'text-red-600' : 'text-gray-900')}>
                                        {side.currentOS} → {side.projectedOS} / {limits.maxOverseas}
                                    </span>
                                </div>
                                <div className="flex justify-between">
                                    <span className="text-gray-500">Purse</span>
                                    <span className={cn('font-mono font-bold', purseInvalid ? 'text-red-600' : 'text-emerald-700')}>
                                        ₹{toCr(side.currentPurse)} → ₹{toCr(side.projectedPurse)} Cr
                                    </span>
                                </div>
                            </div>
                        );
                    })}
                </div>
                {proj.errors.length > 0 && (
                    <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-700 space-y-1">
                        {proj.errors.map((err, idx) => (
                            <div key={idx} className="flex items-start gap-1.5">
                                <ShieldAlert size={14} className="shrink-0 mt-0.5" />
                                <span>{err}</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        );
    };

    const currentListKey = activeTab.toLowerCase();
    const pendingReceivedCount = proposals.received.filter(p => p.status === 'PENDING').length;

    return (
        <div className="flex flex-col h-full bg-gray-50/50">
            {/* Header & Tabs */}
            <div className="bg-white border-b border-gray-200 shadow-sm p-4 md:px-8">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 max-w-6xl mx-auto">
                    <div>
                        <h1 className="text-2xl md:text-3xl font-black text-gray-900 flex items-center gap-3">
                            <ArrowLeftRight className="text-blue-600" />
                            Trade Hub
                        </h1>
                        <p className="text-gray-500 text-sm mt-1">
                            Propose swaps, counteroffers, and purse transfers. Each player may only be traded once per season.
                        </p>
                    </div>

                    <div className="flex bg-gray-100 p-1 rounded-xl overflow-x-auto whitespace-nowrap custom-scrollbar">
                        {['CREATE', 'RECEIVED', 'SENT', 'COMPLETED'].map(tab => (
                            <button
                                key={tab}
                                onClick={() => setActiveTab(tab)}
                                className={cn(
                                    'px-4 py-2 rounded-lg text-sm font-bold transition-all flex items-center gap-2',
                                    activeTab === tab
                                        ? 'bg-white text-gray-900 shadow-sm'
                                        : 'text-gray-500 hover:text-gray-700 hover:bg-gray-200/50'
                                )}
                            >
                                {tab === 'CREATE' && <ArrowLeftRight size={16} />}
                                {tab === 'RECEIVED' && (
                                    <span className="flex items-center gap-1">
                                        <Clock size={16} />
                                        Received
                                        {pendingReceivedCount > 0 && (
                                            <span className="bg-red-500 text-white text-[10px] px-1.5 py-0.5 rounded-full ml-1">
                                                {pendingReceivedCount}
                                            </span>
                                        )}
                                    </span>
                                )}
                                {tab === 'SENT' && <Send size={16} />}
                                {tab === 'COMPLETED' && <Check size={16} />}
                                {tab === 'CREATE' ? 'Create' : tab === 'SENT' ? 'Sent' : tab === 'COMPLETED' ? 'Completed' : ''}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* Main Content */}
            <div className="flex-1 overflow-y-auto p-4 md:p-8 custom-scrollbar">
                <div className="max-w-6xl mx-auto">
                    {/* READ-ONLY SEASON BANNER */}
                    {isReadOnly && (
                        <div className="mb-6 p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm flex items-center gap-3">
                            <Lock size={18} className="shrink-0 text-amber-600" />
                            <div>
                                <span className="font-bold">Read-Only Season ({seasonStatus}): </span>
                                This season has ended or been archived. Creating, accepting, countering, or cancelling trades is disabled; historical records remain accessible.
                            </div>
                        </div>
                    )}

                    {/* CREATE PROPOSAL TAB */}
                    {activeTab === 'CREATE' && (isReadOnly || !isTradingOpen) && (
                        <div className="bg-white rounded-3xl p-12 text-center border border-gray-200 shadow-sm">
                            <Lock size={56} className="mx-auto mb-4 text-gray-400" />
                            <h2 className="text-2xl font-black text-gray-800">
                                {isReadOnly ? 'Season Is Read-Only' : 'Trading Window Closed'}
                            </h2>
                            <p className="mt-2 text-gray-500 max-w-md mx-auto">
                                {isReadOnly
                                    ? 'This season has concluded. Trade proposals and squad changes are locked, while existing trade history remains viewable.'
                                    : 'The administrator has locked trading for this season. Existing proposals and history remain viewable.'}
                            </p>
                            <button
                                onClick={() => setActiveTab('COMPLETED')}
                                className="mt-6 px-6 py-2.5 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition-colors"
                            >
                                View Trade History
                            </button>
                        </div>
                    )}

                    {activeTab === 'CREATE' && !isReadOnly && isTradingOpen && (
                        <div className="space-y-6">
                            <div className="grid grid-cols-1 lg:grid-cols-7 gap-6 items-start">
                                {/* Left: My Team Players */}
                                <div className="lg:col-span-3 bg-white p-6 rounded-3xl shadow-sm border border-gray-100">
                                    <div className="mb-4 flex justify-between items-end">
                                        <div>
                                            <div className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-1">Step 1</div>
                                            <h3 className="text-xl font-bold text-gray-900">Your Offer ({myTeam.code})</h3>
                                        </div>
                                        <div className="text-sm font-bold text-blue-600">{offerPlayers.length} Selected</div>
                                    </div>
                                    <div className="space-y-2.5 max-h-[380px] overflow-y-auto custom-scrollbar pr-1">
                                        {myPlayers.length === 0 ? (
                                            <div className="text-center p-8 text-gray-400 font-medium">No players in squad.</div>
                                        ) : (
                                            myPlayers.map(p => renderPlayerCard(p, offerPlayers, setOfferPlayers, 'blue'))
                                        )}
                                    </div>
                                </div>

                                {/* Center: Purse Adjustment & Submit */}
                                <div className="lg:col-span-1 flex flex-col items-center justify-center py-4 lg:py-8">
                                    <div className="w-12 h-12 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center shadow-inner mb-3">
                                        <ArrowLeftRight size={22} />
                                    </div>
                                </div>

                                {/* Right: Target Team & Players */}
                                <div className="lg:col-span-3 bg-white p-6 rounded-3xl shadow-sm border border-gray-100">
                                    <div className="mb-4">
                                        <div className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-1">Step 2</div>
                                        <h3 className="text-xl font-bold text-gray-900 mb-3">Select Target Team</h3>
                                        <select
                                            className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl font-bold text-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                            value={targetTeam?.id || ''}
                                            onChange={(e) => {
                                                const team = otherTeams.find(t => t.id === e.target.value);
                                                setTargetTeam(team || null);
                                                setRequestPlayers([]);
                                            }}
                                        >
                                            <option value="">-- Choose Franchise --</option>
                                            {otherTeams.map(t => (
                                                <option key={t.id} value={t.id}>
                                                    {t.name} ({t.code} · Purse: ₹{toCr(t.remainingPurse)} Cr)
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {targetTeam && (
                                        <div>
                                            <div className="mb-3 mt-6 flex justify-between items-end">
                                                <div>
                                                    <div className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-1">Step 3</div>
                                                    <h3 className="text-xl font-bold text-gray-900">Request Players ({targetTeam.code})</h3>
                                                </div>
                                                <div className="text-sm font-bold text-emerald-600">{requestPlayers.length} Selected</div>
                                            </div>
                                            <div className="space-y-2.5 max-h-[300px] overflow-y-auto custom-scrollbar pr-1">
                                                {targetPlayers.length === 0 ? (
                                                    <div className="text-center p-6 text-gray-400 font-medium">This team has no players.</div>
                                                ) : (
                                                    targetPlayers.map(p => renderPlayerCard(p, requestPlayers, setRequestPlayers, 'emerald'))
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Step 4: Optional Purse Adjustment + Note + Projections */}
                            {targetTeam && (
                                <div className="bg-white p-6 rounded-3xl shadow-sm border border-gray-100 space-y-5">
                                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                                        <div>
                                            <div className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-1">Step 4 (Optional)</div>
                                            <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                                                <Coins size={18} className="text-amber-500" /> Purse Adjustment
                                            </h3>
                                        </div>

                                        <div className="flex flex-wrap gap-2">
                                            {[
                                                { key: 'NONE', label: 'No Cash Transfer' },
                                                { key: 'SENDER', label: `${myTeam.code} Pays ${targetTeam.code}` },
                                                { key: 'RECEIVER', label: `${targetTeam.code} Pays ${myTeam.code}` }
                                            ].map(opt => (
                                                <button
                                                    key={opt.key}
                                                    type="button"
                                                    onClick={() => {
                                                        setPayerSide(opt.key);
                                                        if (opt.key === 'NONE') setPurseAmount('');
                                                    }}
                                                    className={cn(
                                                        'px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors',
                                                        payerSide === opt.key
                                                            ? 'bg-blue-600 text-white border-blue-600'
                                                            : 'bg-gray-50 text-gray-700 border-gray-200 hover:bg-gray-100'
                                                    )}
                                                >
                                                    {opt.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        {payerSide !== 'NONE' && (
                                            <div>
                                                <label className="block text-xs font-bold text-gray-600 mb-1">
                                                    Purse Amount (₹ Crores)
                                                </label>
                                                <input
                                                    type="number"
                                                    min="0"
                                                    step="0.05"
                                                    value={purseAmount}
                                                    onChange={(e) => setPurseAmount(e.target.value)}
                                                    placeholder="e.g. 2.5"
                                                    className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-mono font-bold"
                                                />
                                            </div>
                                        )}
                                        <div className={payerSide === 'NONE' ? 'md:col-span-2' : ''}>
                                            <label className="block text-xs font-bold text-gray-600 mb-1">
                                                Proposal Note (Optional)
                                            </label>
                                            <input
                                                type="text"
                                                value={tradeNote}
                                                onChange={(e) => setTradeNote(e.target.value)}
                                                placeholder="Message to franchise owner..."
                                                className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm"
                                            />
                                        </div>
                                    </div>

                                    {renderProjectionSummary(createProjection)}

                                    <div className="flex justify-end">
                                        <button
                                            type="button"
                                            onClick={handleCreateTrade}
                                            disabled={submitting || !createProjection?.isValid}
                                            className="px-6 py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white rounded-xl font-bold flex items-center gap-2 transition-colors shadow-sm"
                                        >
                                            <Send size={17} />
                                            <span>{submitting ? 'Sending...' : 'Propose Trade'}</span>
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* LIST TABS (RECEIVED, SENT, COMPLETED) */}
                    {(activeTab === 'SENT' || activeTab === 'RECEIVED' || activeTab === 'COMPLETED') && (
                        <div className="space-y-4">
                            {proposals[currentListKey].length === 0 ? (
                                <div className="bg-white rounded-3xl p-12 text-center border border-gray-100 shadow-sm">
                                    {activeTab === 'COMPLETED'
                                        ? <Check size={48} className="mx-auto text-green-300 mb-4" />
                                        : <ArrowLeftRight size={48} className="mx-auto text-gray-300 mb-4" />}
                                    <h3 className="text-xl font-bold text-gray-500">No {activeTab.toLowerCase()} trades</h3>
                                </div>
                            ) : (
                                proposals[currentListKey].map(proposal => {
                                    const isActing = actingProposalId === proposal._id;
                                    const purseText = formatPurseBanner(proposal);
                                    const history = proposal.counterOfferHistory || [];
                                    const showHistory = Boolean(expandedHistoryIds[proposal._id]);
                                    const badgeStyle = STATUS_BADGE_MAP[proposal.status] || 'bg-gray-100 text-gray-700';

                                    // Compute live projection for PENDING Received proposals
                                    let receivedImpact = null;
                                    if (proposal.status === 'PENDING' && activeTab === 'RECEIVED' && myTeam) {
                                        const senderObj = teams.find(t => String(t._id) === String(proposal.senderTeam?._id) || t.code === proposal.senderTeam?.code);
                                        if (senderObj) {
                                            receivedImpact = computeClientProjections({
                                                senderTeam: senderObj,
                                                receiverTeam: myTeam,
                                                offeredPlayers: proposal.offerPlayers || [],
                                                requestedPlayers: proposal.requestPlayers || [],
                                                payerSide: proposal.purseAdjustment?.payerSide || 'NONE',
                                                purseAmount: proposal.purseAdjustment?.amount || 0,
                                                limits
                                            });
                                        }
                                    }

                                    return (
                                        <div key={proposal._id} className="bg-white rounded-3xl p-6 shadow-sm border border-gray-200 space-y-4">
                                            {/* Top Metadata Row */}
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                                                    <span className="font-mono font-bold bg-gray-100 px-2 py-0.5 rounded">
                                                        v{proposal.version || 1}
                                                    </span>
                                                    {proposal.parentTradeId && (
                                                        <span className="bg-indigo-50 text-indigo-700 font-semibold px-2 py-0.5 rounded">
                                                            Counteroffer
                                                        </span>
                                                    )}
                                                    {purseText && (
                                                        <span className="bg-amber-50 text-amber-800 border border-amber-200 font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1">
                                                            <Coins size={12} /> {purseText}
                                                        </span>
                                                    )}
                                                    <span>
                                                        {proposal.completedAt || proposal.acceptedAt
                                                            ? `Completed: ${new Date(proposal.completedAt || proposal.acceptedAt).toLocaleString()}`
                                                            : `Updated: ${new Date(proposal.updatedAt || proposal.createdAt).toLocaleString()}`}
                                                    </span>
                                                </div>

                                                <span className={cn('px-3 py-1 rounded-lg font-bold text-xs border', badgeStyle)}>
                                                    {proposal.status}
                                                </span>
                                            </div>

                                            {/* Exchanged Players */}
                                            <div className="flex flex-col md:flex-row items-center gap-6">
                                                <div className="flex-1 w-full bg-blue-50/50 p-4 rounded-2xl border border-blue-100/50">
                                                    <div className="text-sm font-black text-blue-600 mb-3 uppercase tracking-wider">
                                                        {proposal.senderTeam?.name || proposal.senderTeam?.code || 'Sender'} Offers
                                                    </div>
                                                    <div className="flex flex-col gap-2">
                                                        {(proposal.offerPlayers || []).map(p => (
                                                            <div key={p._id} className="bg-white p-3 rounded-xl border border-gray-100 shadow-sm flex justify-between items-center">
                                                                <div>
                                                                    <div className="font-bold text-sm text-gray-900">{p.name}</div>
                                                                    <div className="text-[10px] text-gray-500 font-medium uppercase mt-0.5">
                                                                        {p.role} {p.isOverseas && '(OS)'}
                                                                    </div>
                                                                </div>
                                                                <div className="font-mono font-bold text-sm text-gray-700 bg-gray-50 px-2 py-1 rounded-md">
                                                                    {formatPriceLabel(p)}
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>

                                                <div className="flex-shrink-0 flex items-center justify-center w-10 h-10 rounded-full bg-gray-100 text-gray-500 rotate-90 md:rotate-0">
                                                    <ArrowLeftRight size={18} />
                                                </div>

                                                <div className="flex-1 w-full bg-indigo-50/50 p-4 rounded-2xl border border-indigo-100/50">
                                                    <div className="text-sm font-black text-indigo-600 mb-3 uppercase tracking-wider">
                                                        {proposal.receiverTeam?.name || proposal.receiverTeam?.code || 'Receiver'} Sends
                                                    </div>
                                                    <div className="flex flex-col gap-2">
                                                        {(proposal.requestPlayers || []).map(p => (
                                                            <div key={p._id} className="bg-white p-3 rounded-xl border border-gray-100 shadow-sm flex justify-between items-center">
                                                                <div>
                                                                    <div className="font-bold text-sm text-gray-900">{p.name}</div>
                                                                    <div className="text-[10px] text-gray-500 font-medium uppercase mt-0.5">
                                                                        {p.role} {p.isOverseas && '(OS)'}
                                                                    </div>
                                                                </div>
                                                                <div className="font-mono font-bold text-sm text-gray-700 bg-gray-50 px-2 py-1 rounded-md">
                                                                    {formatPriceLabel(p)}
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            </div>

                                            {proposal.note && (
                                                <div className="text-xs text-gray-600 bg-gray-50 px-3 py-2 rounded-xl border border-gray-100">
                                                    <span className="font-bold text-gray-700">Note: </span>{proposal.note}
                                                </div>
                                            )}

                                            {proposal.cancellationReason && (
                                                <div className="text-xs text-red-700 bg-red-50 px-3 py-2 rounded-xl border border-red-100">
                                                    <span className="font-bold">Cancellation Reason: </span>{proposal.cancellationReason}
                                                </div>
                                            )}

                                            {/* Live Impact Preview on Pending Received */}
                                            {receivedImpact && renderProjectionSummary(receivedImpact)}

                                            {/* Counteroffer History Accordion */}
                                            {history.length > 0 && (
                                                <div className="border-t border-gray-100 pt-3">
                                                    <button
                                                        type="button"
                                                        onClick={() => setExpandedHistoryIds(prev => ({ ...prev, [proposal._id]: !prev[proposal._id] }))}
                                                        className="text-xs font-bold text-gray-600 hover:text-gray-900 flex items-center gap-1.5"
                                                    >
                                                        <History size={14} />
                                                        <span>Counteroffer History ({history.length} version{history.length > 1 ? 's' : ''})</span>
                                                        {showHistory ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                                    </button>
                                                    {showHistory && (
                                                        <div className="mt-3 space-y-2">
                                                            {history.map(h => (
                                                                <div key={h.version} className="bg-gray-50 border border-gray-200 rounded-xl p-3 text-xs flex flex-col gap-1">
                                                                    <div className="flex justify-between font-bold text-gray-800">
                                                                        <span>v{h.version}: {h.proposedByCode} → {h.toTeamCode}</span>
                                                                        <span className="text-gray-400">{new Date(h.createdAt).toLocaleString()}</span>
                                                                    </div>
                                                                    <div className="text-gray-600">
                                                                        Offered: {(h.offerPlayerSummaries || []).map(x => x.name).join(', ') || `${h.offerPlayers?.length || 0} player(s)`}
                                                                        {' · '}
                                                                        Requested: {(h.requestPlayerSummaries || []).map(x => x.name).join(', ') || `${h.requestPlayers?.length || 0} player(s)`}
                                                                        {h.purseAdjustment?.amount > 0 && (
                                                                            <span className="text-amber-700 font-semibold">
                                                                                {' · '}Purse: {h.purseAdjustment.payerTeamCode} pays ₹{toCr(h.purseAdjustment.amount)} Cr
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    {h.note && <div className="text-gray-500 italic">"{h.note}"</div>}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            {/* Actions Row */}
                                            {proposal.status === 'PENDING' && activeTab === 'RECEIVED' && !isReadOnly && (
                                                <div className="flex flex-wrap gap-2.5 justify-end pt-2 border-t border-gray-100">
                                                    <button
                                                        type="button"
                                                        disabled={isActing || !isTradingOpen || isReadOnly || Boolean(receivedImpact && !receivedImpact.isValid)}
                                                        onClick={() => handleRespond(proposal, 'ACCEPTED')}
                                                        className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 text-white rounded-xl text-sm font-bold flex items-center gap-1.5"
                                                    >
                                                        <Check size={16} />
                                                        <span>{isActing ? 'Processing...' : 'Accept Trade'}</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={isActing || !isTradingOpen || isReadOnly}
                                                        onClick={() => openCounterModal(proposal)}
                                                        className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-300 text-white rounded-xl text-sm font-bold flex items-center gap-1.5"
                                                    >
                                                        <ArrowLeftRight size={16} />
                                                        <span>Counteroffer</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={isActing || !isTradingOpen || isReadOnly}
                                                        onClick={() => handleRespond(proposal, 'REJECTED')}
                                                        className="px-4 py-2 bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 disabled:opacity-50 rounded-xl text-sm font-bold flex items-center gap-1.5"
                                                    >
                                                        <X size={16} />
                                                        <span>Reject</span>
                                                    </button>
                                                </div>
                                            )}

                                            {proposal.status === 'PENDING' && activeTab === 'SENT' && !isReadOnly && (
                                                <div className="flex justify-end pt-2 border-t border-gray-100">
                                                    <button
                                                        type="button"
                                                        disabled={isActing || !isTradingOpen || isReadOnly}
                                                        onClick={() => handleCancelProposal(proposal)}
                                                        className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 disabled:opacity-50 rounded-xl text-sm font-bold flex items-center gap-1.5"
                                                    >
                                                        <Ban size={15} />
                                                        <span>{isActing ? 'Cancelling...' : 'Cancel Proposal'}</span>
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })
                            )}

                            {/* Load More Pagination */}
                            {((activeTab === 'SENT' && paginationMeta.hasMoreSent) ||
                                (activeTab === 'RECEIVED' && paginationMeta.hasMoreReceived)) && (
                                <div className="flex justify-center pt-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const next = proposalLimit + 20;
                                            setProposalLimit(next);
                                            refreshProposals(myTeam.id, next, completedLimit);
                                        }}
                                        className="px-5 py-2 bg-white border border-gray-200 rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-50"
                                    >
                                        Load More Proposals
                                    </button>
                                </div>
                            )}

                            {activeTab === 'COMPLETED' && paginationMeta.hasMoreCompleted && (
                                <div className="flex justify-center pt-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const next = completedLimit + 20;
                                            setCompletedLimit(next);
                                            refreshProposals(myTeam.id, proposalLimit, next);
                                        }}
                                        className="px-5 py-2 bg-white border border-gray-200 rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-50"
                                    >
                                        Load More History
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* COUNTEROFFER MODAL */}
            {counteringProposal && (() => {
                const otherCode = counteringProposal.senderTeam?.code;
                const otherTeamObj = teams.find(t => t.code === otherCode || String(t._id) === String(counteringProposal.senderTeam?._id));
                const theirPool = otherTeamObj?.playersBought || [];

                return (
                    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
                        <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
                            <div className="flex items-center justify-between border-b border-gray-100 pb-4">
                                <div>
                                    <h3 className="text-xl font-black text-gray-900">
                                        Counteroffer to {otherCode} (Replacing v{counteringProposal.version || 1})
                                    </h3>
                                    <p className="text-xs text-gray-500 mt-0.5">
                                        Adjust offered players, requested players, or purse cash transfer.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setCounteringProposal(null)}
                                    className="p-2 rounded-xl hover:bg-gray-100 text-gray-500"
                                >
                                    <X size={20} />
                                </button>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <div className="text-xs font-bold uppercase text-gray-500 mb-2">
                                        Your Offer ({myTeam.code}) — {counterOfferPlayers.length} selected
                                    </div>
                                    <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                                        {myPlayers.map(p => renderPlayerCard(p, counterOfferPlayers, setCounterOfferPlayers, 'blue'))}
                                    </div>
                                </div>
                                <div>
                                    <div className="text-xs font-bold uppercase text-gray-500 mb-2">
                                        Request from {otherCode} — {counterRequestPlayers.length} selected
                                    </div>
                                    <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                                        {theirPool.map(p => renderPlayerCard(p, counterRequestPlayers, setCounterRequestPlayers, 'emerald'))}
                                    </div>
                                </div>
                            </div>

                            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 space-y-3">
                                <div className="flex flex-wrap gap-2">
                                    {[
                                        { key: 'NONE', label: 'No Cash Transfer' },
                                        { key: 'SENDER', label: `${myTeam.code} Pays ${otherCode}` },
                                        { key: 'RECEIVER', label: `${otherCode} Pays ${myTeam.code}` }
                                    ].map(opt => (
                                        <button
                                            key={opt.key}
                                            type="button"
                                            onClick={() => {
                                                setCounterPayerSide(opt.key);
                                                if (opt.key === 'NONE') setCounterPurseAmount('');
                                            }}
                                            className={cn(
                                                'px-3 py-1.5 rounded-xl text-xs font-bold border',
                                                counterPayerSide === opt.key
                                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                                    : 'bg-white text-gray-700 border-gray-200'
                                            )}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {counterPayerSide !== 'NONE' && (
                                        <input
                                            type="number"
                                            min="0"
                                            step="0.05"
                                            value={counterPurseAmount}
                                            onChange={(e) => setCounterPurseAmount(e.target.value)}
                                            placeholder="Amount (₹ Cr)"
                                            className="p-2.5 bg-white border border-gray-200 rounded-xl text-sm font-mono font-bold"
                                        />
                                    )}
                                    <input
                                        type="text"
                                        value={counterNote}
                                        onChange={(e) => setCounterNote(e.target.value)}
                                        placeholder="Counteroffer note (optional)..."
                                        className="p-2.5 bg-white border border-gray-200 rounded-xl text-sm"
                                    />
                                </div>
                            </div>

                            {renderProjectionSummary(counterProjection)}

                            <div className="flex justify-end gap-3 pt-2 border-t border-gray-100">
                                <button
                                    type="button"
                                    onClick={() => setCounteringProposal(null)}
                                    className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-xl text-sm font-bold"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={counterSubmitting || !counterProjection?.isValid}
                                    onClick={handleSubmitCounteroffer}
                                    className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-gray-300 text-white rounded-xl text-sm font-bold flex items-center gap-2"
                                >
                                    <Send size={15} />
                                    <span>{counterSubmitting ? 'Submitting...' : 'Send Counteroffer'}</span>
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}
        </div>
    );
};

export default TradePage;
