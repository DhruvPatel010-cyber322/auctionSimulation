import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
    ArrowLeft,
    Trophy,
    Plus,
    Edit2,
    Eye,
    Settings,
    Trash2,
    Radio,
    AlertCircle,
    CheckCircle2,
    Calendar,
    Key,
    X as XIcon
} from 'lucide-react';
import {
    getAdminParentTournamentDetail,
    createAdminChildSeason,
    deleteAdminSeason
} from '../services/api';
import EditParentTournamentModal from '../components/EditParentTournamentModal';
import EditTournamentModal from '../components/EditTournamentModal';
import { LIFECYCLE_BADGE_CLASSES, getSeasonPhaseMeta, formatDisplayDate } from '../utils/seasonStatus';
import { cn } from '../lib/utils';

const AdminTournamentSeasonsPage = () => {
    const { id: parentTournamentId } = useParams();
    const navigate = useNavigate();

    const [parentTournament, setParentTournament] = useState(null);
    const [seasons, setSeasons] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    // Create Child Season Form State
    const [seasonNumber, setSeasonNumber] = useState('1');
    const [seasonName, setSeasonName] = useState('');
    const [seasonYear, setSeasonYear] = useState(String(new Date().getFullYear()));
    const [description, setDescription] = useState('');
    const [accessCode, setAccessCode] = useState('');
    const [selectionMode, setSelectionMode] = useState('USER_CHOICE');
    const [previousSeasonId, setPreviousSeasonId] = useState('');
    const [maxRetentions, setMaxRetentions] = useState('3');
    const [baseRtmCards, setBaseRtmCards] = useState('2');
    const [pricingMode, setPricingMode] = useState('PREDEFINED_SLOTS');
    const [slotPrices, setSlotPrices] = useState(['16', '14', '12']);
    const [creating, setCreating] = useState(false);

    // Modals
    const [showEditParent, setShowEditParent] = useState(false);
    const [editingSeason, setEditingSeason] = useState(null);
    const [viewingSeason, setViewingSeason] = useState(null);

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

            const maxNum = list.reduce((acc, s) => Math.max(acc, Number(s.seasonNumber ?? s.season ?? 0)), 0);
            const suggested = maxNum + 1;
            setSeasonNumber(String(suggested));
            setSeasonName(`Season ${suggested}`);

            const prior = list.filter(s => Number(s.seasonNumber ?? s.season ?? 1) < suggested && !s.nextSeasonId);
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

        const payload = {
            seasonNumber: sNum,
            seasonName: seasonName.trim() || `Season ${sNum}`,
            seasonYear: seasonYear ? Number(seasonYear) : undefined,
            description: description.trim(),
            accessCode: accessCode.trim() || undefined,
            selectionMode,
            previousSeasonId: previousSeasonId || null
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
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to create season.');
        } finally {
            setCreating(false);
        }
    };

    const handleDeleteSeason = async (s) => {
        if (!window.confirm(`Delete Season ${s.seasonNumber ?? s.season} (${s.seasonName || 'Edition'})? Only this season's isolated records will be deleted.`)) {
            return;
        }
        setError('');
        setSuccessMsg('');
        try {
            await deleteAdminSeason(s._id);
            setSuccessMsg(`Season ${s.seasonNumber ?? s.season} deleted cleanly.`);
            await loadDetail();
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to delete season.');
        }
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-auction-bg text-white flex items-center justify-center">
                <p className="text-sm font-semibold text-gray-400">Loading tournament seasons...</p>
            </div>
        );
    }

    if (!parentTournament) {
        return (
            <div className="min-h-screen bg-auction-bg text-white flex flex-col items-center justify-center p-8">
                <p className="text-red-400 font-bold mb-4">{error || 'Parent tournament not found.'}</p>
                <Link to="/admin" className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-sm font-bold">
                    Back to Admin Dashboard
                </Link>
            </div>
        );
    }

    const eligiblePriorSiblings = seasons.filter(
        s => Number(s.seasonNumber ?? s.season ?? 1) < Number(seasonNumber)
    );

    return (
        <div className="min-h-screen bg-auction-bg text-white p-4 md:p-8 pb-24">
            <div className="max-w-7xl mx-auto space-y-6">
                {/* Parent Tournament Header */}
                <div className="bg-auction-surface border border-white/10 rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-4">
                        <Link
                            to="/admin"
                            className="p-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-gray-300 hover:text-white"
                            title="Back to All Tournaments"
                        >
                            <ArrowLeft size={18} />
                        </Link>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[10px] font-black uppercase tracking-widest px-2.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                                    Parent Tournament
                                </span>
                                <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-white/10 text-gray-200 border border-white/10">
                                    {parentTournament.status || 'ACTIVE'}
                                </span>
                            </div>
                            <h1 className="text-2xl md:text-3xl font-black text-white mt-1">{parentTournament.name}</h1>
                            {parentTournament.description && (
                                <p className="text-xs text-gray-400 mt-1">{parentTournament.description}</p>
                            )}
                            <p className="text-[11px] text-gray-500 mt-1">
                                Default Purse: ₹{parentTournament.config?.defaultPurse ?? 120} Cr · Max Squad: {parentTournament.config?.maxSquadSize ?? 25} · Mode: {parentTournament.config?.defaultSelectionMode || 'USER_CHOICE'}
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={() => setShowEditParent(true)}
                        className="px-4 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-bold flex items-center gap-2"
                    >
                        <Edit2 size={14} /> Edit Parent Tournament
                    </button>
                </div>

                {error && (
                    <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-sm font-bold flex items-center gap-2">
                        <AlertCircle size={18} />
                        <span>{error}</span>
                    </div>
                )}

                {successMsg && (
                    <div className="p-4 rounded-2xl bg-green-500/15 border border-green-500/30 text-green-200 text-sm font-bold flex items-center gap-2">
                        <CheckCircle2 size={18} />
                        <span>{successMsg}</span>
                    </div>
                )}

                {/* Create New Child Season Form */}
                <div className="bg-auction-surface border border-white/10 rounded-3xl p-6">
                    <div className="flex items-center gap-3 mb-4">
                        <div className="p-2.5 rounded-xl bg-green-500/15 text-green-400">
                            <Plus size={20} />
                        </div>
                        <div>
                            <h2 className="text-lg font-black text-white">Create New Season inside {parentTournament.name}</h2>
                            <p className="text-xs text-gray-400">
                                Every new season gets its own isolated teams, players pool, auction state, trades, and leaderboard.
                            </p>
                        </div>
                    </div>

                    <form onSubmit={handleCreateSeason} className="space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Season Number *</label>
                                <input
                                    type="number"
                                    min="1"
                                    step="1"
                                    value={seasonNumber}
                                    onChange={(e) => setSeasonNumber(e.target.value)}
                                    className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-bold"
                                    required
                                />
                            </div>
                            <div className="lg:col-span-2">
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Season Name</label>
                                <input
                                    type="text"
                                    value={seasonName}
                                    onChange={(e) => setSeasonName(e.target.value)}
                                    placeholder={`e.g. Season ${seasonNumber} (${seasonYear})`}
                                    className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Year</label>
                                <input
                                    type="number"
                                    min="2000"
                                    max="2100"
                                    value={seasonYear}
                                    onChange={(e) => setSeasonYear(e.target.value)}
                                    className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Access Code (Optional)</label>
                                <input
                                    type="text"
                                    value={accessCode}
                                    onChange={(e) => setAccessCode(e.target.value.toUpperCase())}
                                    placeholder="Auto-generated if blank"
                                    className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Previous Season (Same Tournament)</label>
                                <select
                                    value={previousSeasonId}
                                    onChange={(e) => setPreviousSeasonId(e.target.value)}
                                    className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                                >
                                    <option value="" className="text-black">None (Fresh Season / Auto if 1 prior)</option>
                                    {eligiblePriorSiblings.map(s => (
                                        <option key={s._id} value={s._id} className="text-black">
                                            S{s.seasonNumber ?? s.season} — {s.seasonName || `Season ${s.seasonNumber ?? s.season}`}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Selection Mode</label>
                                <select
                                    value={selectionMode}
                                    onChange={(e) => setSelectionMode(e.target.value)}
                                    className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                                >
                                    <option value="USER_CHOICE" className="text-black">USER_CHOICE</option>
                                    <option value="ADMIN_ASSIGN" className="text-black">ADMIN_ASSIGN</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Description (Optional)</label>
                                <input
                                    type="text"
                                    value={description}
                                    onChange={(e) => setDescription(e.target.value)}
                                    placeholder="Season notes..."
                                    className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                                />
                            </div>
                        </div>

                        {Number(seasonNumber) >= 2 && (
                            <div className="p-4 rounded-2xl bg-black/25 border border-white/10 space-y-3">
                                <p className="text-xs font-bold text-amber-300 uppercase tracking-wider">
                                    Season {seasonNumber} Retention & RTM Configuration
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                    <div>
                                        <label className="block text-[10px] text-gray-400 uppercase mb-1">Max Retentions</label>
                                        <input
                                            type="number"
                                            min="0"
                                            step="1"
                                            value={maxRetentions}
                                            onChange={(e) => {
                                                setMaxRetentions(e.target.value);
                                                const c = Number.parseInt(e.target.value, 10);
                                                if (Number.isInteger(c) && c >= 0 && c <= 15) {
                                                    setSlotPrices(prev => Array.from({ length: c }, (_, i) => prev[i] ?? '10'));
                                                }
                                            }}
                                            className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[10px] text-gray-400 uppercase mb-1">Base RTM Cards</label>
                                        <input
                                            type="number"
                                            min="0"
                                            step="1"
                                            value={baseRtmCards}
                                            onChange={(e) => setBaseRtmCards(e.target.value)}
                                            className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[10px] text-gray-400 uppercase mb-1">Pricing Mode</label>
                                        <select
                                            value={pricingMode}
                                            onChange={(e) => setPricingMode(e.target.value)}
                                            className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white"
                                        >
                                            <option value="PREDEFINED_SLOTS" className="text-black">PREDEFINED_SLOTS</option>
                                            <option value="PREVIOUS_PRICE" className="text-black">PREVIOUS_PRICE</option>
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
                                                className="bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white"
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="flex justify-end">
                            <button
                                type="submit"
                                disabled={creating}
                                className="px-6 py-3 rounded-xl bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white text-sm font-bold flex items-center gap-2"
                            >
                                <Plus size={16} />
                                {creating ? 'Creating & Seeding...' : `Create Season ${seasonNumber}`}
                            </button>
                        </div>
                    </form>
                </div>

                {/* Child Seasons List */}
                <div className="bg-auction-surface border border-white/10 rounded-3xl p-6">
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-3">
                            <div className="p-2.5 rounded-xl bg-indigo-500/15 text-indigo-400">
                                <Trophy size={20} />
                            </div>
                            <div>
                                <h2 className="text-lg font-black text-white">Seasons under {parentTournament.name}</h2>
                                <p className="text-xs text-gray-400">{seasons.length} season(s) configured</p>
                            </div>
                        </div>
                    </div>

                    {seasons.length === 0 ? (
                        <p className="text-xs text-gray-500 italic py-6 text-center">
                            No seasons created yet inside this tournament. Use the form above to launch Season 1.
                        </p>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                                <thead>
                                    <tr className="border-b border-white/10 text-[10px] uppercase tracking-wider text-gray-400">
                                        <th className="py-2.5 pr-3">Season</th>
                                        <th className="py-2.5 px-2">Code</th>
                                        <th className="py-2.5 px-2">Season Phase</th>
                                        <th className="py-2.5 px-2">Lifecycle</th>
                                        <th className="py-2.5 px-2">Links</th>
                                        <th className="py-2.5 px-2">Storage</th>
                                        <th className="py-2.5 pl-2 text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5">
                                    {seasons.map(s => {
                                        const sNum = s.seasonNumber ?? s.season ?? 1;
                                        const eff = s.effectiveStatus || {};
                                        const meta = getSeasonPhaseMeta(eff.displayKey || s.seasonPhase || 'NOT_STARTED');
                                        return (
                                            <tr key={s._id} className="hover:bg-white/[0.02]">
                                                <td className="py-3 pr-3">
                                                    <div className="font-bold text-white flex items-center gap-2">
                                                        <span className="text-indigo-300">S{sNum}</span>
                                                        <span>{s.seasonName || `Season ${sNum}`}</span>
                                                        {s.seasonYear && <span className="text-gray-500">({s.seasonYear})</span>}
                                                    </div>
                                                    {s.endedAt && (
                                                        <div className="text-[10px] text-gray-500 flex items-center gap-1 mt-0.5">
                                                            <Calendar size={10} /> Ended {formatDisplayDate(s.endedAt)}
                                                        </div>
                                                    )}
                                                </td>
                                                <td className="py-3 px-2 font-mono text-green-300 font-bold">
                                                    <span className="inline-flex items-center gap-1"><Key size={11} /> {s.accessCode}</span>
                                                </td>
                                                <td className="py-3 px-2">
                                                    <span className={cn('inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border', meta.badgeClass)}>
                                                        {eff.isLive && <Radio size={10} className="animate-pulse text-red-400" />}
                                                        {meta.label}
                                                    </span>
                                                </td>
                                                <td className="py-3 px-2">
                                                    <span className={cn('inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border', LIFECYCLE_BADGE_CLASSES[s.status] || '')}>
                                                        {s.status}
                                                    </span>
                                                </td>
                                                <td className="py-3 px-2 text-[10px] text-gray-400 space-y-0.5">
                                                    <div>Prev: {s.previousSeason ? `S${s.previousSeason.seasonNumber} (${s.previousSeason.seasonName || 'Season'})` : '—'}</div>
                                                    <div>Next: {s.nextSeason ? `S${s.nextSeason.seasonNumber} (${s.nextSeason.seasonName || 'Season'})` : '—'}</div>
                                                </td>
                                                <td className="py-3 px-2 text-[10px] text-gray-400">
                                                    {s.usesLegacyCollections || s.isDefaultLegacy ? 'Legacy S1' : 'Isolated'}
                                                </td>
                                                <td className="py-3 pl-2 text-right whitespace-nowrap space-x-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() => setViewingSeason(s)}
                                                        className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 font-bold inline-flex items-center gap-1"
                                                    >
                                                        <Eye size={12} /> View
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setEditingSeason(s)}
                                                        className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 font-bold inline-flex items-center gap-1"
                                                    >
                                                        <Edit2 size={12} /> Edit
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => navigate(`/admin/seasons/${s._id}`)}
                                                        className="px-2.5 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 font-bold inline-flex items-center gap-1"
                                                    >
                                                        <Settings size={12} /> Manage Season
                                                    </button>
                                                    {!(s.usesLegacyCollections || s.isDefaultLegacy) && s.status !== 'CLOSED' && s.status !== 'ARCHIVED' && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteSeason(s)}
                                                            className="px-2 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 inline-flex items-center"
                                                            title="Delete isolated season"
                                                        >
                                                            <Trash2 size={12} />
                                                        </button>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>

            {showEditParent && (
                <EditParentTournamentModal
                    tournament={parentTournament}
                    onClose={() => setShowEditParent(false)}
                    onSaved={() => loadDetail()}
                />
            )}

            {editingSeason && (
                <EditTournamentModal
                    tournament={editingSeason}
                    parentTournament={parentTournament}
                    siblingSeasons={seasons}
                    onClose={() => setEditingSeason(null)}
                    onSaved={() => loadDetail()}
                />
            )}

            {viewingSeason && (
                <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-auction-surface border border-white/10 rounded-3xl max-w-lg w-full p-6 space-y-4">
                        <div className="flex items-center justify-between border-b border-white/10 pb-3">
                            <h3 className="text-lg font-black text-white">Season Details</h3>
                            <button
                                type="button"
                                onClick={() => setViewingSeason(null)}
                                className="p-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white"
                            >
                                <XIcon size={16} />
                            </button>
                        </div>
                        <div className="space-y-2 text-xs">
                            <div className="flex justify-between"><span className="text-gray-400">Parent Tournament</span><span className="font-bold text-white">{parentTournament.name}</span></div>
                            <div className="flex justify-between"><span className="text-gray-400">Season Name</span><span className="font-bold text-white">{viewingSeason.seasonName || `Season ${viewingSeason.seasonNumber ?? 1}`}</span></div>
                            <div className="flex justify-between"><span className="text-gray-400">Season Number</span><span className="font-bold text-indigo-300">Season {viewingSeason.seasonNumber ?? viewingSeason.season ?? 1}</span></div>
                            <div className="flex justify-between"><span className="text-gray-400">Phase</span><span className="font-bold text-amber-300">{viewingSeason.seasonPhase || 'NOT_STARTED'}</span></div>
                            <div className="flex justify-between"><span className="text-gray-400">Lifecycle Status</span><span className="font-bold text-white">{viewingSeason.status}</span></div>
                            <div className="flex justify-between"><span className="text-gray-400">Access Code</span><span className="font-mono font-bold text-green-300">{viewingSeason.accessCode}</span></div>
                            <div className="flex justify-between"><span className="text-gray-400">Created</span><span className="text-gray-300">{formatDisplayDate(viewingSeason.createdAt)}</span></div>
                        </div>
                        <div className="flex justify-end gap-2 pt-3 border-t border-white/10">
                            <button
                                type="button"
                                onClick={() => {
                                    const s = viewingSeason;
                                    setViewingSeason(null);
                                    navigate(`/admin/seasons/${s._id}`);
                                }}
                                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-bold text-white"
                            >
                                Open Manage Season
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AdminTournamentSeasonsPage;
