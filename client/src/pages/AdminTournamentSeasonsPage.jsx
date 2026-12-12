import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
    ArrowLeft,
    Trophy,
    Plus,
    Edit2,
    Eye,
    Settings,
    Trash2,
    AlertCircle,
    CheckCircle2,
    Calendar,
    Key,
    X as XIcon,
    ChevronDown,
    ChevronUp
} from 'lucide-react';
import {
    getAdminParentTournamentDetail,
    createAdminChildSeason,
    deleteAdminSeason
} from '../services/api';
import { useAdminContext } from '../components/admin/AdminContext';
import StatusBadge from '../components/admin/StatusBadge';
import DataTable from '../components/admin/DataTable';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import EmptyState from '../components/admin/EmptyState';
import LoadingState from '../components/admin/LoadingState';
import EditParentTournamentModal from '../components/EditParentTournamentModal';
import EditTournamentModal from '../components/EditTournamentModal';
import { formatDisplayDate } from '../utils/seasonStatus';

const AdminTournamentSeasonsPage = () => {
    const { id: parentTournamentId } = useParams();
    const navigate = useNavigate();
    const { refreshContext } = useAdminContext();

    const [parentTournament, setParentTournament] = useState(null);
    const [seasons, setSeasons] = useState([]);
    const [autoMatchStatus, setAutoMatchStatus] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    // Create Child Season Form State
    const [showCreateForm, setShowCreateForm] = useState(false);
    const [seasonNumber, setSeasonNumber] = useState('1');
    const [seasonName, setSeasonName] = useState('');
    const [seasonYear, setSeasonYear] = useState(String(new Date().getFullYear()));
    const [description, setDescription] = useState('');
    const [accessCode, setAccessCode] = useState('');
    const [selectionMode, setSelectionMode] = useState('USER_CHOICE');
    const [playerSelectionMode, setPlayerSelectionMode] = useState('ALL_ACTIVE');
    const [previousSeasonId, setPreviousSeasonId] = useState('');
    const [maxRetentions, setMaxRetentions] = useState('3');
    const [baseRtmCards, setBaseRtmCards] = useState('2');
    const [pricingMode, setPricingMode] = useState('PREDEFINED_SLOTS');
    const [slotPrices, setSlotPrices] = useState(['16', '14', '12']);
    const [initialPurse, setInitialPurse] = useState('120');
    const [maxSquadSize, setMaxSquadSize] = useState('25');
    const [maxOverseas, setMaxOverseas] = useState('8');
    const [bidDuration, setBidDuration] = useState('30');
    const [transitionDuration, setTransitionDuration] = useState('5');
    const [creating, setCreating] = useState(false);

    // Modals
    const [showEditParent, setShowEditParent] = useState(false);
    const [editingSeason, setEditingSeason] = useState(null);
    const [viewingSeason, setViewingSeason] = useState(null);
    const [deletingSeason, setDeletingSeason] = useState(null);
    const [deleting, setDeleting] = useState(false);

    const loadDetail = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await getAdminParentTournamentDetail(parentTournamentId, true);
            const parent = res.tournament;
            const list = res.seasons || [];
            setParentTournament(parent);
            setSeasons(list);
            setAutoMatchStatus(res.autoMatchStatus || null);
            setSelectionMode(parent?.config?.defaultSelectionMode || 'USER_CHOICE');
            setInitialPurse(String(parent?.config?.defaultPurse ?? 120));
            setMaxSquadSize(String(parent?.config?.maxSquadSize ?? 25));
            setMaxOverseas(String(parent?.config?.maxOverseas ?? 8));
            setBidDuration(String(parent?.config?.bidDuration ?? 30));
            setTransitionDuration(String(parent?.config?.transitionDuration ?? 5));

            const maxNum = list.reduce((acc, s) => Math.max(acc, Number(s.seasonNumber ?? s.season ?? 0)), 0);
            const suggested = maxNum + 1;
            setSeasonNumber(String(suggested));
            setSeasonName(`Season ${suggested}`);
            if (list.length === 0) setShowCreateForm(true);

            const prior = list.filter((s) => Number(s.seasonNumber ?? s.season ?? 1) < suggested && !s.nextSeasonId);
            if (prior.length === 1) {
                setPreviousSeasonId(String(prior[0]._id));
            } else {
                setPreviousSeasonId('');
            }
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to load tournament seasons.');
        } finally {
            setLoading(false);
        }
    }, [parentTournamentId]);

    useEffect(() => {
        loadDetail();
    }, [loadDetail]);

    const handleCreateSeason = async (e) => {
        e.preventDefault();
        setError('');
        setSuccessMsg('');

        const sNum = Number(seasonNumber);
        if (!Number.isInteger(sNum) || sNum < 1) {
            return setError('Season number must be an integer >= 1.');
        }

        const purseVal = Number(initialPurse);
        const squadVal = Number(maxSquadSize);
        const osVal = Number(maxOverseas);
        const bidSec = Number(bidDuration);
        const transitionSec = Number(transitionDuration);

        if (initialPurse === '' || !Number.isFinite(purseVal) || purseVal <= 0) {
            return setError('Initial purse must be greater than 0 Crore.');
        }
        if (maxSquadSize === '' || !Number.isInteger(squadVal) || squadVal < 1) {
            return setError('Max squad size must be a whole number >= 1.');
        }
        if (maxOverseas === '' || !Number.isInteger(osVal) || osVal < 0 || osVal > squadVal) {
            return setError('Max overseas players must be between 0 and max squad size.');
        }
        if (bidDuration === '' || !Number.isInteger(bidSec) || bidSec < 1) {
            return setError('Bid duration must be a whole number >= 1 second.');
        }
        if (transitionDuration === '' || !Number.isInteger(transitionSec) || transitionSec < 0) {
            return setError('Auto transition delay must be a whole number >= 0 seconds.');
        }

        const payload = {
            seasonNumber: sNum,
            seasonName: seasonName.trim() || `Season ${sNum}`,
            seasonYear: seasonYear ? Number(seasonYear) : undefined,
            description: description.trim(),
            accessCode: accessCode.trim() || undefined,
            selectionMode,
            playerSelectionMode,
            previousSeasonId: previousSeasonId || null,
            auctionConfig: {
                defaultPurse: purseVal,
                maxSquadSize: squadVal,
                maxOverseas: osVal,
                bidDuration: bidSec,
                transitionDuration: transitionSec
            }
        };

        if (sNum >= 2) {
            const maxRet = Number(maxRetentions);
            const baseRtm = Number(baseRtmCards);
            if (!Number.isInteger(maxRet) || maxRet < 0) {
                return setError('Max retentions must be a non-negative integer.');
            }
            if (!Number.isInteger(baseRtm) || baseRtm < 0) {
                return setError('Base RTM cards must be a non-negative integer.');
            }
            if (pricingMode !== 'PREDEFINED_SLOTS' && pricingMode !== 'PREVIOUS_PRICE') {
                return setError('Please select a retention pricing mode.');
            }
            const parsedPrices = [];
            if (pricingMode === 'PREDEFINED_SLOTS' && maxRet > 0) {
                if (slotPrices.length < maxRet) {
                    return setError(`Please specify prices for all ${maxRet} retention slots.`);
                }
                for (let i = 0; i < maxRet; i++) {
                    const p = Number(slotPrices[i]);
                    if (!Number.isFinite(p) || p <= 0) {
                        return setError(`Slot ${i + 1} price must be > 0.`);
                    }
                    parsedPrices.push(p);
                }
            }
            payload.retentionConfig = {
                maxRetentions: maxRet,
                baseRtmCards: baseRtm,
                pricingMode,
                predefinedSlotPrices: parsedPrices
            };
        }

        setCreating(true);
        try {
            const res = await createAdminChildSeason(parentTournamentId, payload);
            setSuccessMsg(
                `${res.message || 'Season created'} Access Code: ${res.season?.accessCode || 'Generated'}`
            );
            setDescription('');
            setAccessCode('');
            await loadDetail();
            await refreshContext(true);
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to create season.');
        } finally {
            setCreating(false);
        }
    };

    const handleConfirmDeleteSeason = async () => {
        if (!deletingSeason?._id) return;
        setDeleting(true);
        setError('');
        setSuccessMsg('');
        try {
            await deleteAdminSeason(deletingSeason._id);
            setSuccessMsg(`Season ${deletingSeason.seasonNumber ?? deletingSeason.season} deleted cleanly.`);
            setDeletingSeason(null);
            await loadDetail();
            await refreshContext(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to delete season.');
        } finally {
            setDeleting(false);
        }
    };

    const eligiblePriorSiblings = useMemo(
        () => seasons.filter((s) => Number(s.seasonNumber ?? s.season ?? 1) < Number(seasonNumber)),
        [seasons, seasonNumber]
    );

    const columns = useMemo(
        () => [
            {
                key: 'seasonName',
                label: 'Season',
                render: (s) => {
                    const sNum = s.seasonNumber ?? s.season ?? 1;
                    return (
                        <div className="flex items-center gap-2.5">
                            <span className="px-2 py-0.5 rounded-lg bg-admin-navy border border-white/10 text-[11px] font-bold text-admin-green tabular-nums">
                                S{sNum}
                            </span>
                            <div>
                                <div className="font-semibold text-white flex items-center gap-1.5">
                                    <span>{s.seasonName || `Season ${sNum}`}</span>
                                    {s.seasonYear && (
                                        <span className="text-xs text-slate-400 tabular-nums">({s.seasonYear})</span>
                                    )}
                                </div>
                                {s.endedAt && (
                                    <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                                        <Calendar size={10} /> Ended {formatDisplayDate(s.endedAt)}
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                }
            },
            {
                key: 'accessCode',
                label: 'Access Code',
                render: (s) => (
                    <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-admin-green">
                        <Key size={11} /> {s.accessCode}
                    </span>
                )
            },
            {
                key: 'seasonPhase',
                label: 'Admin Phase',
                render: (s) => {
                    const eff = s.effectiveStatus || {};
                    return (
                        <StatusBadge
                            phase={eff.displayKey || s.seasonPhase || 'NOT_STARTED'}
                            pulse={Boolean(eff.isLive)}
                        />
                    );
                }
            },
            {
                key: 'status',
                label: 'Lifecycle',
                render: (s) => <StatusBadge lifecycle={s.status || 'OPEN'} />
            },
            {
                key: 'matchStatus',
                label: 'Auto Match Feed',
                render: () =>
                    autoMatchStatus?.available ? (
                        <StatusBadge
                            label={autoMatchStatus.derivedMatchStatus}
                            variant={autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE' ? 'danger' : 'green'}
                            pulse={autoMatchStatus.derivedMatchStatus === 'TOURNAMENT LIVE'}
                        />
                    ) : (
                        <StatusBadge label="Unavailable" variant="neutral" />
                    )
            },
            {
                key: 'links',
                label: 'Sibling Links',
                render: (s) => (
                    <div className="text-[11px] text-slate-400 space-y-0.5">
                        <div>Prev: {s.previousSeason ? `S${s.previousSeason.seasonNumber} (${s.previousSeason.seasonName || 'Season'})` : '—'}</div>
                        <div>Next: {s.nextSeason ? `S${s.nextSeason.seasonNumber} (${s.nextSeason.seasonName || 'Season'})` : '—'}</div>
                    </div>
                )
            },
            {
                key: 'storage',
                label: 'Storage',
                render: (s) =>
                    s.usesLegacyCollections || s.isDefaultLegacy ? (
                        <StatusBadge label="Legacy S1" variant="gold" />
                    ) : (
                        <StatusBadge label="Isolated" variant="blue" />
                    )
            },
            {
                key: 'actions',
                label: 'Actions',
                align: 'right',
                render: (s) => (
                    <div className="inline-flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setViewingSeason(s)}
                            className="px-2.5 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-xs font-semibold inline-flex items-center gap-1"
                        >
                            <Eye size={12} /> View
                        </button>
                        <button
                            type="button"
                            onClick={() => setEditingSeason(s)}
                            className="px-2.5 py-1.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 text-amber-300 text-xs font-semibold inline-flex items-center gap-1"
                        >
                            <Edit2 size={12} /> Edit
                        </button>
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/seasons/${s._id}`)}
                            className="px-2.5 py-1.5 rounded-xl bg-admin-green/15 hover:bg-admin-green/25 border border-admin-green/30 text-admin-green text-xs font-semibold inline-flex items-center gap-1"
                        >
                            <Settings size={12} /> Workspace
                        </button>
                        {!(s.usesLegacyCollections || s.isDefaultLegacy) && s.status !== 'CLOSED' && s.status !== 'ARCHIVED' && (
                            <button
                                type="button"
                                onClick={() => setDeletingSeason(s)}
                                className="p-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 text-red-300 inline-flex items-center"
                                title="Delete unstarted isolated season"
                            >
                                <Trash2 size={13} />
                            </button>
                        )}
                    </div>
                )
            }
        ],
        [autoMatchStatus, navigate]
    );

    if (loading) {
        return <LoadingState fullScreen label="Loading tournament seasons..." />;
    }

    if (!parentTournament) {
        return (
            <EmptyState
                icon={Trophy}
                title="Parent tournament not found"
                description={error || 'The requested tournament could not be loaded.'}
                action={
                    <Link
                        to="/admin/tournaments"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-admin-green/15 border border-admin-green/30 text-admin-green text-xs font-semibold"
                    >
                        <ArrowLeft size={14} /> Back to Tournament Directory
                    </Link>
                }
            />
        );
    }

    return (
        <div className="space-y-6">
            {/* A. Parent Tournament Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-4 min-w-0">
                    <Link
                        to="/admin/tournaments"
                        className="p-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white shrink-0"
                        title="Back to Tournament Directory"
                    >
                        <ArrowLeft size={18} />
                    </Link>

                    {parentTournament.logo ? (
                        <img
                            src={parentTournament.logo}
                            alt={parentTournament.name}
                            className="w-12 h-12 rounded-2xl object-cover border border-white/10 shrink-0"
                        />
                    ) : (
                        <div className="w-12 h-12 rounded-2xl bg-admin-navy border border-white/10 flex items-center justify-center text-admin-gold shrink-0">
                            <Trophy size={22} />
                        </div>
                    )}

                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge label="Parent Tournament" variant="blue" />
                            <StatusBadge
                                label={parentTournament.status || 'ACTIVE'}
                                variant={
                                    (parentTournament.status || 'ACTIVE') === 'ACTIVE'
                                        ? 'green'
                                        : parentTournament.status === 'INACTIVE'
                                        ? 'gold'
                                        : 'neutral'
                                }
                            />
                        </div>
                        <h2 className="text-xl sm:text-2xl font-bold text-white mt-1.5 truncate">
                            {parentTournament.name}
                        </h2>
                        {parentTournament.description && (
                            <p className="text-xs text-slate-400 mt-1">{parentTournament.description}</p>
                        )}
                        <p className="text-[11px] text-slate-400 mt-1.5 tabular-nums">
                            Default Purse: ₹{parentTournament.config?.defaultPurse ?? 120} Cr · Max Squad:{' '}
                            {parentTournament.config?.maxSquadSize ?? 25} · Max Overseas:{' '}
                            {parentTournament.config?.maxOverseas ?? 8} · Mode:{' '}
                            {parentTournament.config?.defaultSelectionMode || 'USER_CHOICE'}
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => setShowEditParent(true)}
                        className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                        <Edit2 size={14} /> Edit Parent Tournament
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowCreateForm((v) => !v)}
                        className="px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                        <Plus size={15} />
                        <span>Create Child Season</span>
                        {showCreateForm ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertCircle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs font-semibold flex items-center gap-2">
                    <CheckCircle2 size={16} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* C. Create Child Season Collapsible Panel */}
            {showCreateForm && (
                <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-xl bg-admin-green/15 border border-admin-green/30 flex items-center justify-center text-admin-green">
                                <Plus size={18} />
                            </div>
                            <div>
                                <h3 className="text-base font-bold text-white">
                                    Create Season inside {parentTournament.name}
                                </h3>
                                <p className="text-xs text-slate-400">
                                    Each season is provisioned with isolated teams, player pool, auction state, and leaderboard.
                                </p>
                            </div>
                        </div>
                    </div>

                    <form onSubmit={handleCreateSeason} className="space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                            <div>
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Season Number *
                                </label>
                                <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={seasonNumber}
                                    onChange={(e) => setSeasonNumber(e.target.value)}
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold tabular-nums"
                                    required
                                />
                            </div>
                            <div className="lg:col-span-2">
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Season Name
                                </label>
                                <input
                                    type="text"
                                    value={seasonName}
                                    onChange={(e) => setSeasonName(e.target.value)}
                                    placeholder={`e.g. Season ${seasonNumber} (${seasonYear})`}
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-medium"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Year
                                </label>
                                <input
                                    type="number"
                                    min="2000"
                                    max="2100"
                                    value={seasonYear}
                                    onChange={(e) => setSeasonYear(e.target.value)}
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white tabular-nums"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Access Code (Optional)
                                </label>
                                <input
                                    type="text"
                                    value={accessCode}
                                    onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
                                    placeholder="Auto-generated if blank"
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Previous Season (Same Tournament)
                                </label>
                                <select
                                    value={previousSeasonId}
                                    onChange={(e) => setPreviousSeasonId(e.target.value)}
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                                >
                                    <option value="">None (Fresh Season / Auto if 1 prior)</option>
                                    {eligiblePriorSiblings.map((s) => (
                                        <option key={s._id} value={s._id}>
                                            S{s.seasonNumber ?? s.season} — {s.seasonName || `Season ${s.seasonNumber ?? s.season}`}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Selection Mode
                                </label>
                                <select
                                    value={selectionMode}
                                    onChange={(e) => setSelectionMode(e.target.value)}
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                                >
                                    <option value="USER_CHOICE">USER_CHOICE</option>
                                    <option value="ADMIN_ASSIGN">ADMIN_ASSIGN</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Description (Optional)
                                </label>
                                <input
                                    type="text"
                                    value={description}
                                    onChange={(e) => setDescription(e.target.value)}
                                    placeholder="Season notes..."
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                    Player Pool Source (Global Player Master)
                                </label>
                                <select
                                    value={playerSelectionMode}
                                    onChange={(e) => setPlayerSelectionMode(e.target.value)}
                                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                                >
                                    <option value="ALL_ACTIVE">Seed All Active Global Players (Default)</option>
                                    <option value="EMPTY">Start Empty — Select Global Players in Season Pool</option>
                                </select>
                            </div>
                        </div>

                        <div className="p-4 rounded-2xl bg-admin-navy-light border border-white/[0.08] space-y-3">
                            <p className="text-xs font-bold text-admin-green uppercase tracking-wider">
                                Season Auction &amp; Squad Configuration (Inherits Parent Defaults)
                            </p>
                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                                <div>
                                    <label className="block text-[10px] text-slate-400 uppercase mb-1">Initial Purse (₹ Cr)</label>
                                    <input
                                        type="number"
                                        min="1"
                                        step="any"
                                        value={initialPurse}
                                        onChange={(e) => setInitialPurse(e.target.value)}
                                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] text-slate-400 uppercase mb-1">Max Squad (Players)</label>
                                    <input
                                        type="number"
                                        min="1"
                                        step="1"
                                        value={maxSquadSize}
                                        onChange={(e) => setMaxSquadSize(e.target.value)}
                                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] text-slate-400 uppercase mb-1">Max Overseas</label>
                                    <input
                                        type="number"
                                        min="0"
                                        step="1"
                                        value={maxOverseas}
                                        onChange={(e) => setMaxOverseas(e.target.value)}
                                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] text-slate-400 uppercase mb-1">Bid Duration (sec)</label>
                                    <input
                                        type="number"
                                        min="1"
                                        step="1"
                                        value={bidDuration}
                                        onChange={(e) => setBidDuration(e.target.value)}
                                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[10px] text-slate-400 uppercase mb-1">Auto Next Delay (sec)</label>
                                    <input
                                        type="number"
                                        min="0"
                                        step="1"
                                        value={transitionDuration}
                                        onChange={(e) => setTransitionDuration(e.target.value)}
                                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                    />
                                </div>
                            </div>
                        </div>

                        {Number(seasonNumber) >= 2 && (
                            <div className="p-4 rounded-2xl bg-admin-navy-light border border-white/[0.08] space-y-3">
                                <p className="text-xs font-bold text-admin-gold uppercase tracking-wider">
                                    Season {seasonNumber} Retention & RTM Configuration
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                    <div>
                                        <label className="block text-[10px] text-slate-400 uppercase mb-1">Max Retentions</label>
                                        <input
                                            type="number"
                                            min="0"
                                            step="1"
                                            value={maxRetentions}
                                            onChange={(e) => {
                                                setMaxRetentions(e.target.value);
                                                const c = Number.parseInt(e.target.value, 10);
                                                if (Number.isInteger(c) && c >= 0 && c <= 15) {
                                                    setSlotPrices((prev) => Array.from({ length: c }, (_, i) => prev[i] ?? '10'));
                                                }
                                            }}
                                            className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[10px] text-slate-400 uppercase mb-1">Base RTM Cards</label>
                                        <input
                                            type="number"
                                            min="0"
                                            step="1"
                                            value={baseRtmCards}
                                            onChange={(e) => setBaseRtmCards(e.target.value)}
                                            className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[10px] text-slate-400 uppercase mb-1">Pricing Mode</label>
                                        <select
                                            value={pricingMode}
                                            onChange={(e) => setPricingMode(e.target.value)}
                                            className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white"
                                        >
                                            <option value="PREDEFINED_SLOTS">PREDEFINED_SLOTS</option>
                                            <option value="PREVIOUS_PRICE">PREVIOUS_PRICE</option>
                                        </select>
                                    </div>
                                </div>
                                {pricingMode === 'PREDEFINED_SLOTS' && Number(maxRetentions) > 0 && (
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                        {Array.from({ length: Number(maxRetentions) }, (_, idx) => (
                                            <input
                                                key={idx}
                                                type="number"
                                                min="0.05"
                                                step="0.05"
                                                value={slotPrices[idx] ?? ''}
                                                onChange={(e) => {
                                                    const next = [...slotPrices];
                                                    next[idx] = e.target.value;
                                                    setSlotPrices(next);
                                                }}
                                                placeholder={`Slot ${idx + 1} (₹ Cr)`}
                                                className="bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-sm text-white tabular-nums"
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setShowCreateForm(false)}
                                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={creating}
                                className="px-5 py-2.5 rounded-xl bg-admin-green hover:bg-emerald-600 disabled:opacity-50 text-slate-950 text-xs font-bold inline-flex items-center gap-2"
                            >
                                <Plus size={15} />
                                {creating ? 'Creating & Seeding...' : `Create Season ${seasonNumber}`}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* B. Child Season Directory */}
            <DataTable
                columns={columns}
                data={seasons}
                searchable
                searchPlaceholder={`Search seasons inside ${parentTournament.name}...`}
                searchKeys={['seasonName', 'accessCode', 'seasonPhase', 'status']}
                emptyTitle={`No seasons yet under ${parentTournament.name}`}
                emptyDescription="Create Season 1 above to launch the first edition of this tournament."
            />

            {showEditParent && (
                <EditParentTournamentModal
                    tournament={parentTournament}
                    onClose={() => setShowEditParent(false)}
                    onSaved={async () => {
                        await loadDetail();
                        await refreshContext(true);
                    }}
                />
            )}

            {editingSeason && (
                <EditTournamentModal
                    tournament={editingSeason}
                    parentTournament={parentTournament}
                    siblingSeasons={seasons}
                    onClose={() => setEditingSeason(null)}
                    onSaved={async () => {
                        await loadDetail();
                        await refreshContext(true);
                    }}
                />
            )}

            {viewingSeason && (
                <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-admin-card border border-white/10 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
                        <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
                            <h3 className="text-lg font-bold text-white">Season Details</h3>
                            <button
                                type="button"
                                onClick={() => setViewingSeason(null)}
                                className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>
                        <div className="space-y-2.5 text-xs">
                            <div className="flex justify-between">
                                <span className="text-slate-400">Parent Tournament</span>
                                <span className="font-semibold text-white">{parentTournament.name}</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-slate-400">Season Name</span>
                                <span className="font-semibold text-white">
                                    {viewingSeason.seasonName || `Season ${viewingSeason.seasonNumber ?? 1}`}
                                </span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-slate-400">Season Number</span>
                                <span className="font-semibold text-admin-green tabular-nums">
                                    Season {viewingSeason.seasonNumber ?? viewingSeason.season ?? 1}
                                </span>
                            </div>
                            <div className="flex justify-between items-center">
                                <span className="text-slate-400">Phase</span>
                                <StatusBadge phase={viewingSeason.seasonPhase || 'NOT_STARTED'} />
                            </div>
                            <div className="flex justify-between items-center">
                                <span className="text-slate-400">Lifecycle Status</span>
                                <StatusBadge lifecycle={viewingSeason.status} />
                            </div>
                            <div className="flex justify-between">
                                <span className="text-slate-400">Access Code</span>
                                <span className="font-mono font-bold text-admin-green">{viewingSeason.accessCode}</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-slate-400">Created</span>
                                <span className="text-slate-300">{formatDisplayDate(viewingSeason.createdAt)}</span>
                            </div>
                        </div>
                        <div className="flex justify-end gap-2 pt-3 border-t border-white/[0.08]">
                            <button
                                type="button"
                                onClick={() => {
                                    const s = viewingSeason;
                                    setViewingSeason(null);
                                    navigate(`/admin/seasons/${s._id}`);
                                }}
                                className="px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 text-slate-950 text-xs font-bold"
                            >
                                Open Season Workspace
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <ConfirmDialog
                open={Boolean(deletingSeason)}
                title={`Delete Season ${deletingSeason?.seasonNumber ?? deletingSeason?.season ?? ''}?`}
                description={`Permanently removes isolated Season "${deletingSeason?.seasonName || 'Edition'}" and its seeded records. Other seasons and parent tournaments remain untouched.`}
                confirmLabel="Delete Season"
                variant="danger"
                loading={deleting}
                onConfirm={handleConfirmDeleteSeason}
                onCancel={() => setDeletingSeason(null)}
            />
        </div>
    );
};

export default AdminTournamentSeasonsPage;
