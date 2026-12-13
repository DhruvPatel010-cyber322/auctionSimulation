import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
    ArrowLeft,
    Trophy,
    Plus,
    Edit2,
    Eye,
    ArrowRight,
    Trash2,
    AlertCircle,
    CheckCircle2,
    Calendar,
    Lock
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
import DetailDrawer from '../components/admin/DetailDrawer';
import EmptyState from '../components/admin/EmptyState';
import LoadingState from '../components/admin/LoadingState';
import EditParentTournamentModal from '../components/EditParentTournamentModal';
import EditTournamentModal from '../components/EditTournamentModal';
import { formatDisplayDate } from '../utils/seasonStatus';
import { cn } from '../lib/utils';

const LIFECYCLE_FILTERS = ['ALL', 'ACTIVE', 'UPCOMING', 'COMPLETED'];

const AdminTournamentSeasonsPage = () => {
    const { id: parentTournamentId } = useParams();
    const navigate = useNavigate();
    const { refreshContext } = useAdminContext();

    const [parentTournament, setParentTournament] = useState(null);
    const [seasons, setSeasons] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');
    const [bucketFilter, setBucketFilter] = useState('ALL');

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

    // Modals / Drawers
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
                `${res.message || 'Season created'} · Access Code: ${res.season?.accessCode || 'Generated'}`
            );
            setDescription('');
            setAccessCode('');
            setShowCreateForm(false);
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

    const filteredSeasons = useMemo(() => {
        if (bucketFilter === 'ALL') return seasons;
        return seasons.filter((s) => {
            const phase = s.seasonPhase || 'NOT_STARTED';
            const status = s.status || 'OPEN';
            const isEnded = status === 'CLOSED' || status === 'ARCHIVED' || phase === 'SEASON_ENDED';
            const isUpcoming = !isEnded && phase === 'NOT_STARTED';
            if (bucketFilter === 'COMPLETED') return isEnded;
            if (bucketFilter === 'UPCOMING') return isUpcoming;
            return !isEnded && !isUpcoming;
        });
    }, [seasons, bucketFilter]);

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
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-xs font-semibold text-[#111827] tabular-nums">
                                S{sNum}
                            </span>
                            <div>
                                <div className="font-medium text-[#111827] flex items-center gap-1.5">
                                    <span>{s.seasonName || `Season ${sNum}`}</span>
                                    {s.seasonYear && (
                                        <span className="text-xs text-[#64748B] tabular-nums">({s.seasonYear})</span>
                                    )}
                                </div>
                                {s.endedAt && (
                                    <div className="text-[11px] text-[#64748B] flex items-center gap-1 mt-0.5">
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
                label: 'Code',
                render: (s) => (
                    <span className="font-mono text-xs font-medium text-[#111827]">
                        {s.accessCode}
                    </span>
                )
            },
            {
                key: 'seasonPhase',
                label: 'Phase',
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
                label: 'Status',
                render: (s) => (
                    <div className="inline-flex items-center gap-1.5">
                        <StatusBadge lifecycle={s.status || 'OPEN'} />
                        {(s.usesLegacyCollections || s.isDefaultLegacy) && (
                            <StatusBadge label="Historical S1" variant="gold" />
                        )}
                    </div>
                )
            },
            {
                key: 'actions',
                label: '',
                align: 'right',
                render: (s) => (
                    <div className="inline-flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/seasons/${s._id}`)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-xs font-medium transition-colors"
                        >
                            <span>Workspace</span>
                            <ArrowRight size={12} />
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewingSeason(s)}
                            className="p-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#111827]"
                            title="View summary"
                        >
                            <Eye size={14} />
                        </button>
                        <button
                            type="button"
                            onClick={() => setEditingSeason(s)}
                            className="p-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#111827]"
                            title="Edit season metadata"
                        >
                            <Edit2 size={14} />
                        </button>
                        {!(s.usesLegacyCollections || s.isDefaultLegacy) && s.status !== 'CLOSED' && s.status !== 'ARCHIVED' && (
                            <button
                                type="button"
                                onClick={() => setDeletingSeason(s)}
                                className="p-1.5 rounded-lg bg-white hover:bg-red-50 border border-[#E2E8F0] text-[#64748B] hover:text-[#DC2626]"
                                title="Delete unstarted season"
                            >
                                <Trash2 size={14} />
                            </button>
                        )}
                    </div>
                )
            }
        ],
        [navigate]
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
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                            type="button"
                            onClick={loadDetail}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#111827] text-sm font-medium"
                        >
                            Retry
                        </button>
                        <Link
                            to="/admin/tournaments"
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] text-white text-sm font-medium"
                        >
                            <ArrowLeft size={14} /> Back to Tournaments
                        </Link>
                    </div>
                }
            />
        );
    }

    const inputClass =
        'w-full bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-sm text-[#111827] focus:outline-none focus:border-[#059669]';
    const labelClass = 'block text-xs font-medium text-[#64748B] mb-1';

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
                <div className="flex items-start gap-3 min-w-0">
                    <Link
                        to="/admin/tournaments"
                        className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#111827] shrink-0"
                        title="Back to Tournaments"
                    >
                        <ArrowLeft size={16} />
                    </Link>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-xl font-semibold text-[#111827] truncate">
                                {parentTournament.name}
                            </h2>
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
                        <p className="text-xs text-[#64748B] mt-1 tabular-nums">
                            Defaults: ₹{parentTournament.config?.defaultPurse ?? 120} Cr · Max {parentTournament.config?.maxSquadSize ?? 25} Squad · {parentTournament.config?.maxOverseas ?? 8} Overseas
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => setShowEditParent(true)}
                        className="px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-sm font-medium inline-flex items-center gap-1.5"
                    >
                        <Edit2 size={14} /> Edit Tournament
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowCreateForm((v) => !v)}
                        className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium inline-flex items-center gap-1.5"
                    >
                        <Plus size={15} />
                        <span>{showCreateForm ? 'Close Form' : 'New Season'}</span>
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertCircle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {successMsg && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                    <CheckCircle2 size={15} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {showCreateForm && (
                <form
                    onSubmit={handleCreateSeason}
                    className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5"
                >
                    <div>
                        <h3 className="text-base font-semibold text-[#111827]">
                            Create Child Season
                        </h3>
                        <p className="text-xs text-[#64748B] mt-0.5">
                            Provisions an isolated season under {parentTournament.name} with inherited league defaults.
                        </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                            <label className={labelClass}>Season Number *</label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={seasonNumber}
                                onChange={(e) => setSeasonNumber(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                                required
                            />
                        </div>
                        <div className="lg:col-span-2">
                            <label className={labelClass}>Season Name</label>
                            <input
                                type="text"
                                value={seasonName}
                                onChange={(e) => setSeasonName(e.target.value)}
                                placeholder={`Season ${seasonNumber}`}
                                className={inputClass}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Year</label>
                            <input
                                type="number"
                                min="2000"
                                max="2100"
                                value={seasonYear}
                                onChange={(e) => setSeasonYear(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div>
                            <label className={labelClass}>Player Pool (Global Master)</label>
                            <select
                                value={playerSelectionMode}
                                onChange={(e) => setPlayerSelectionMode(e.target.value)}
                                className={inputClass}
                            >
                                <option value="ALL_ACTIVE">All Active Global Players</option>
                                <option value="EMPTY">Start Empty (Select Manually)</option>
                            </select>
                        </div>
                        <div>
                            <label className={labelClass}>Team Selection Mode</label>
                            <select
                                value={selectionMode}
                                onChange={(e) => setSelectionMode(e.target.value)}
                                className={inputClass}
                            >
                                <option value="USER_CHOICE">USER_CHOICE</option>
                                <option value="ADMIN_ASSIGN">ADMIN_ASSIGN</option>
                            </select>
                        </div>
                        <div>
                            <label className={labelClass}>Access Code (Optional)</label>
                            <input
                                type="text"
                                value={accessCode}
                                onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
                                placeholder="Auto-generated if blank"
                                className={`${inputClass} font-mono`}
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className={labelClass}>Previous Season Link</label>
                            <select
                                value={previousSeasonId}
                                onChange={(e) => setPreviousSeasonId(e.target.value)}
                                className={inputClass}
                            >
                                <option value="">None (Fresh Season)</option>
                                {eligiblePriorSiblings.map((s) => (
                                    <option key={s._id} value={s._id}>
                                        S{s.seasonNumber ?? s.season} — {s.seasonName || `Season ${s.seasonNumber ?? s.season}`}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className={labelClass}>Description (Optional)</label>
                            <input
                                type="text"
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                placeholder="Optional season summary..."
                                className={inputClass}
                            />
                        </div>
                    </div>

                    <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                        <p className="text-xs font-semibold text-[#111827]">
                            Auction &amp; Squad Configuration
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                            <div>
                                <label className={labelClass}>Initial Purse (₹ Cr)</label>
                                <input
                                    type="number"
                                    min="1"
                                    step="any"
                                    value={initialPurse}
                                    onChange={(e) => setInitialPurse(e.target.value)}
                                    className={`${inputClass} tabular-nums`}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Max Squad</label>
                                <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={maxSquadSize}
                                    onChange={(e) => setMaxSquadSize(e.target.value)}
                                    className={`${inputClass} tabular-nums`}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Max Overseas</label>
                                <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    value={maxOverseas}
                                    onChange={(e) => setMaxOverseas(e.target.value)}
                                    className={`${inputClass} tabular-nums`}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Bid Duration (s)</label>
                                <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={bidDuration}
                                    onChange={(e) => setBidDuration(e.target.value)}
                                    className={`${inputClass} tabular-nums`}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Next Delay (s)</label>
                                <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    value={transitionDuration}
                                    onChange={(e) => setTransitionDuration(e.target.value)}
                                    className={`${inputClass} tabular-nums`}
                                />
                            </div>
                        </div>
                    </div>

                    {Number(seasonNumber) >= 2 && (
                        <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                            <p className="text-xs font-semibold text-[#111827]">
                                Retention &amp; RTM Rules (Season 2+)
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                    <label className={labelClass}>Max Retentions</label>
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
                                        className={`${inputClass} tabular-nums`}
                                    />
                                </div>
                                <div>
                                    <label className={labelClass}>Base RTM Cards</label>
                                    <input
                                        type="number"
                                        min="0"
                                        step="1"
                                        value={baseRtmCards}
                                        onChange={(e) => setBaseRtmCards(e.target.value)}
                                        className={`${inputClass} tabular-nums`}
                                    />
                                </div>
                                <div>
                                    <label className={labelClass}>Pricing Mode</label>
                                    <select
                                        value={pricingMode}
                                        onChange={(e) => setPricingMode(e.target.value)}
                                        className={inputClass}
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
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    <div className="flex justify-end gap-2.5 pt-2">
                        <button
                            type="button"
                            onClick={() => setShowCreateForm(false)}
                            className="px-4 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={creating}
                            className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-1.5"
                        >
                            <Plus size={15} />
                            {creating ? 'Creating...' : `Create Season ${seasonNumber}`}
                        </button>
                    </div>
                </form>
            )}

            <DataTable
                columns={columns}
                data={filteredSeasons}
                searchable
                searchPlaceholder={`Search seasons in ${parentTournament.name}...`}
                searchKeys={['seasonName', 'accessCode', 'seasonPhase', 'status']}
                headerActions={
                    <div className="flex items-center gap-1 bg-white border border-[#E2E8F0] rounded-lg p-0.5">
                        {LIFECYCLE_FILTERS.map((st) => (
                            <button
                                key={st}
                                type="button"
                                onClick={() => setBucketFilter(st)}
                                className={cn(
                                    'px-2.5 py-1 rounded-md text-xs font-medium transition-colors',
                                    bucketFilter === st
                                        ? 'bg-[#059669] text-white'
                                        : 'text-[#64748B] hover:text-[#111827]'
                                )}
                            >
                                {st}
                            </button>
                        ))}
                    </div>
                }
                emptyTitle={`No seasons yet under ${parentTournament.name}`}
                emptyDescription="Click New Season to launch the first edition."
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

            <DetailDrawer
                open={Boolean(viewingSeason)}
                title={viewingSeason?.seasonName || `Season ${viewingSeason?.seasonNumber ?? 1}`}
                subtitle={`${parentTournament.name} · Season Details`}
                badge={viewingSeason?.status && <StatusBadge lifecycle={viewingSeason.status} />}
                onClose={() => setViewingSeason(null)}
                footer={
                    viewingSeason && (
                        <button
                            type="button"
                            onClick={() => {
                                const s = viewingSeason;
                                setViewingSeason(null);
                                navigate(`/admin/seasons/${s._id}`);
                            }}
                            className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium inline-flex items-center gap-1.5"
                        >
                            <span>Open Season Workspace</span>
                            <ArrowRight size={14} />
                        </button>
                    )
                }
            >
                {viewingSeason && (
                    <div className="space-y-4 text-sm">
                        <div className="grid grid-cols-2 gap-3 p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
                            <div>
                                <span className="text-[#64748B]">Phase</span>
                                <div className="mt-1">
                                    <StatusBadge phase={viewingSeason.seasonPhase || 'NOT_STARTED'} />
                                </div>
                            </div>
                            <div>
                                <span className="text-[#64748B]">Access Code</span>
                                <p className="font-mono font-semibold text-[#111827] mt-1">{viewingSeason.accessCode}</p>
                            </div>
                            <div>
                                <span className="text-[#64748B]">Storage Mode</span>
                                <p className="font-medium text-[#111827] mt-1">
                                    {viewingSeason.usesLegacyCollections || viewingSeason.isDefaultLegacy ? 'Legacy S1 Collections' : 'Isolated S2+ Collections'}
                                </p>
                            </div>
                            <div>
                                <span className="text-[#64748B]">Created</span>
                                <p className="font-medium text-[#111827] mt-1 tabular-nums">
                                    {formatDisplayDate(viewingSeason.createdAt)}
                                </p>
                            </div>
                        </div>

                        {(viewingSeason.status === 'CLOSED' || viewingSeason.status === 'ARCHIVED') && (
                            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
                                <Lock size={14} className="shrink-0" />
                                <span>Historical read-only season preserved with full stats, trades, and auction history.</span>
                            </div>
                        )}
                    </div>
                )}
            </DetailDrawer>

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
