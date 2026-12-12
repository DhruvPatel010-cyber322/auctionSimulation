import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Settings,
    Trophy,
    Layers,
    Radio,
    ShieldCheck,
    Save,
    RefreshCw,
    AlertTriangle,
    CheckCircle2,
    Database,
    ExternalLink,
    Lock
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import {
    getAdminSystemSettings,
    updateAdminParentTournament,
    updateAdminSeasonMetadata
} from '../../services/api';
import StatCard from '../../components/admin/StatCard';
import StatusBadge from '../../components/admin/StatusBadge';
import LoadingState from '../../components/admin/LoadingState';
import { cn } from '../../lib/utils';

const AdminSettingsPage = () => {
    const {
        selectedParent,
        selectedParentId,
        selectedSeason,
        selectedSeasonId,
        refreshContext
    } = useAdminContext();

    const [systemSettings, setSystemSettings] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [feedback, setFeedback] = useState(null);

    // Parent Tournament Defaults State
    const [parentForm, setParentForm] = useState({
        name: '',
        description: '',
        status: 'ACTIVE',
        defaultSelectionMode: 'USER_CHOICE',
        defaultPurse: 120,
        maxSquadSize: 25,
        maxOverseas: 8,
        bidDuration: 30,
        transitionDuration: 5
    });
    const [savingParent, setSavingParent] = useState(false);

    // Child Season Summary / Mode & Auction Config State
    const [selectionMode, setSelectionMode] = useState('USER_CHOICE');
    const [seasonConfigForm, setSeasonConfigForm] = useState({
        defaultPurse: 120,
        maxSquadSize: 25,
        maxOverseas: 8,
        bidDuration: 30,
        transitionDuration: 5
    });
    const [savingSeasonMode, setSavingSeasonMode] = useState(false);
    const [savingSeasonConfig, setSavingSeasonConfig] = useState(false);

    const loadSystemStatus = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await getAdminSystemSettings();
            setSystemSettings(res?.settings || null);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load system settings status.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadSystemStatus();
    }, [loadSystemStatus]);

    useEffect(() => {
        if (!selectedParent) return;
        setParentForm({
            name: selectedParent.name || '',
            description: selectedParent.description || '',
            status: selectedParent.status || 'ACTIVE',
            defaultSelectionMode: selectedParent.config?.defaultSelectionMode || 'USER_CHOICE',
            defaultPurse: Number(selectedParent.config?.defaultPurse ?? 120),
            maxSquadSize: Number(selectedParent.config?.maxSquadSize ?? 25),
            maxOverseas: Number(selectedParent.config?.maxOverseas ?? 8),
            bidDuration: Number(selectedParent.config?.bidDuration ?? 30),
            transitionDuration: Number(selectedParent.config?.transitionDuration ?? 5)
        });
    }, [selectedParent]);

    useEffect(() => {
        if (!selectedSeason) return;
        setSelectionMode(selectedSeason.selectionMode || 'USER_CHOICE');
        const cfg = selectedSeason.auctionConfig || {};
        const pCfg = selectedParent?.config || {};
        setSeasonConfigForm({
            defaultPurse: Number(cfg.defaultPurse ?? pCfg.defaultPurse ?? 120),
            maxSquadSize: Number(cfg.maxSquadSize ?? pCfg.maxSquadSize ?? 25),
            maxOverseas: Number(cfg.maxOverseas ?? pCfg.maxOverseas ?? 8),
            bidDuration: Number(cfg.bidDuration ?? pCfg.bidDuration ?? 30),
            transitionDuration: Number(cfg.transitionDuration ?? pCfg.transitionDuration ?? 5)
        });
    }, [selectedSeason, selectedParent]);

    const validateConfigInputs = (cfg) => {
        const purse = Number(cfg.defaultPurse);
        const squadMax = Number(cfg.maxSquadSize);
        const overseasMax = Number(cfg.maxOverseas);
        const bidSec = Number(cfg.bidDuration);
        const transitionSec = Number(cfg.transitionDuration);

        if (cfg.defaultPurse === '' || !Number.isFinite(purse) || purse <= 0) {
            return 'Initial purse must be greater than 0 Crore.';
        }
        if (cfg.maxSquadSize === '' || !Number.isInteger(squadMax) || squadMax < 1) {
            return 'Maximum squad size must be a whole number >= 1.';
        }
        if (cfg.maxOverseas === '' || !Number.isInteger(overseasMax) || overseasMax < 0 || overseasMax > squadMax) {
            return 'Maximum overseas players must be between 0 and max squad size.';
        }
        if (cfg.bidDuration === '' || !Number.isInteger(bidSec) || bidSec < 1) {
            return 'Bid duration must be a whole number >= 1 second.';
        }
        if (cfg.transitionDuration === '' || !Number.isInteger(transitionSec) || transitionSec < 0) {
            return 'Automatic transition delay must be a whole number >= 0 seconds (0 is allowed).';
        }
        return null;
    };

    const handleSaveParentDefaults = async (e) => {
        e.preventDefault();
        if (!selectedParentId || savingParent) return;
        const validationErr = validateConfigInputs(parentForm);
        if (validationErr) {
            setFeedback({ success: false, message: validationErr });
            return;
        }
        setSavingParent(true);
        setFeedback(null);
        try {
            await updateAdminParentTournament(selectedParentId, {
                name: parentForm.name,
                description: parentForm.description,
                status: parentForm.status,
                config: {
                    leagueType: 'IPL',
                    defaultSelectionMode: parentForm.defaultSelectionMode,
                    defaultPurse: Number(parentForm.defaultPurse),
                    maxSquadSize: Number(parentForm.maxSquadSize),
                    maxOverseas: Number(parentForm.maxOverseas),
                    bidDuration: Number(parentForm.bidDuration),
                    transitionDuration: Number(parentForm.transitionDuration)
                },
                reason: 'Updated parent tournament defaults via Admin Settings'
            });
            setFeedback({
                success: true,
                message: `Saved IPL defaults for parent tournament "${parentForm.name}". Existing seasons remain isolated.`
            });
            await Promise.all([refreshContext(false), loadSystemStatus()]);
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to save parent tournament settings.'
            });
        } finally {
            setSavingParent(false);
        }
    };

    const handleSaveSeasonAuctionConfig = async (e) => {
        e.preventDefault();
        if (!selectedSeasonId || savingSeasonConfig) return;
        const validationErr = validateConfigInputs(seasonConfigForm);
        if (validationErr) {
            setFeedback({ success: false, message: validationErr });
            return;
        }
        setSavingSeasonConfig(true);
        setFeedback(null);
        try {
            const payload = {
                auctionConfig: {
                    bidDuration: Number(seasonConfigForm.bidDuration),
                    transitionDuration: Number(seasonConfigForm.transitionDuration),
                    ...(canEditStructuralLimits
                        ? {
                              maxSquadSize: Number(seasonConfigForm.maxSquadSize),
                              maxOverseas: Number(seasonConfigForm.maxOverseas)
                          }
                        : {})
                },
                reason: 'Updated child season auction configuration via Admin Settings'
            };
            await updateAdminSeasonMetadata(selectedSeasonId, payload);
            setFeedback({
                success: true,
                message: `Saved auction settings for ${selectedSeason?.seasonName || 'Season'}. Existing team purses & live turn deadlines remain untouched.`
            });
            await Promise.all([refreshContext(false), loadSystemStatus()]);
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to save season auction configuration.'
            });
        } finally {
            setSavingSeasonConfig(false);
        }
    };

    const handleSaveSeasonSelectionMode = async () => {
        if (!selectedSeasonId || savingSeasonMode) return;
        setSavingSeasonMode(true);
        setFeedback(null);
        try {
            await updateAdminSeasonMetadata(selectedSeasonId, {
                selectionMode,
                reason: 'Updated season team selection mode from Admin Settings'
            });
            setFeedback({
                success: true,
                message: `Updated selection mode for ${selectedSeason?.seasonName || 'Season'} to ${selectionMode}.`
            });
            await refreshContext(false);
        } catch (err) {
            setFeedback({
                success: false,
                message: err?.response?.data?.message || err?.message || 'Failed to update season selection mode.'
            });
        } finally {
            setSavingSeasonMode(false);
        }
    };

    if (loading && !systemSettings) {
        return <LoadingState label="Loading settings & system configuration..." />;
    }

    const pointsApi = systemSettings?.pointsApi || {};
    const sysInfo = systemSettings?.systemInfo || {};
    const seasonNumber = Number(selectedSeason?.seasonNumber ?? selectedSeason?.season ?? 1);
    const isEndedSeason =
        selectedSeason?.status === 'CLOSED' ||
        selectedSeason?.status === 'ARCHIVED' ||
        selectedSeason?.seasonPhase === 'SEASON_ENDED';
    const canEditSelectionMode = selectedSeason && !isEndedSeason && (selectedSeason.status || 'OPEN') === 'OPEN';
    const canEditStructuralLimits = Boolean(
        selectedSeason &&
        !isEndedSeason &&
        (selectedSeason.seasonPhase || 'NOT_STARTED') === 'NOT_STARTED' &&
        !selectedSeason.retentionLocked
    );
    const canEditTimingSettings = Boolean(selectedSeason && !isEndedSeason);

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge label="Configuration" variant="blue" />
                        <StatusBadge label="Read-Only Secret Safety" variant="green" />
                    </div>
                    <h2 className="text-xl font-bold text-white tracking-tight">Settings &amp; Platform Configuration</h2>
                    <p className="text-xs text-slate-400">
                        Manage Parent Tournament defaults, inspect Child Season parameters, verify Live Points API status, and check runtime isolation health.
                    </p>
                </div>

                <button
                    type="button"
                    onClick={loadSystemStatus}
                    disabled={loading}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
                >
                    <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                    <span>Refresh Status</span>
                </button>
            </div>

            {error && (
                <div className="p-4 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={16} />
                    <span>{error}</span>
                </div>
            )}

            {feedback && (
                <div
                    className={cn(
                        'p-4 rounded-xl border text-xs font-semibold flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-200'
                            : 'bg-red-500/15 border-red-500/30 text-red-200'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            {/* Safe Read-Only API & Runtime KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                    label="Live Points API"
                    value={pointsApi.livePointsApiConfigured ? 'Configured' : 'Not Set'}
                    subtext="Environment config status (URL & keys hidden)"
                    icon={Radio}
                    accent={pointsApi.livePointsApiConfigured ? 'green' : 'gold'}
                />
                <StatCard
                    label="MongoDB Status"
                    value={sysInfo.databaseConnected ? 'Connected' : 'Disconnected'}
                    subtext={`Env: ${sysInfo.environment || 'development'} • Node ${sysInfo.nodeVersion || ''}`}
                    icon={Database}
                    accent={sysInfo.databaseConnected ? 'green' : 'danger'}
                />
                <StatCard
                    label="Dream11 Module"
                    value={sysInfo.dream11Separated ? 'Isolated' : 'Shared'}
                    subtext="Independent connection & scoring preserved"
                    icon={ShieldCheck}
                    accent="blue"
                />
                <StatCard
                    label="Hierarchy Scale"
                    value={`${sysInfo.hierarchyCounts?.parentTournaments ?? 0} / ${sysInfo.hierarchyCounts?.seasons ?? 0}`}
                    subtext={`${sysInfo.hierarchyCounts?.activeSeasons ?? 0} active season(s)`}
                    icon={Layers}
                    accent="green"
                />
            </div>

            {/* Section 1: Parent Tournament Settings */}
            <form
                onSubmit={handleSaveParentDefaults}
                className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-5"
            >
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-300">
                            <Trophy size={16} />
                        </div>
                        <div>
                            <h3 className="text-base font-bold text-white">Parent Tournament Configuration</h3>
                            <p className="text-xs text-slate-400">
                                Governs competition metadata and defaults inherited by newly created seasons. Existing child seasons retain their own isolated records.
                            </p>
                        </div>
                    </div>
                    {selectedParent && <StatusBadge label={selectedParent.status} variant={selectedParent.status === 'ACTIVE' ? 'green' : 'gold'} />}
                </div>

                {!selectedParent ? (
                    <p className="text-xs text-slate-400">Select a Parent Tournament from the context bar above to edit its defaults.</p>
                ) : (
                    <>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <label className="block space-y-1.5">
                                <span className="text-[11px] font-semibold text-slate-400">Tournament Name</span>
                                <input
                                    type="text"
                                    required
                                    value={parentForm.name}
                                    onChange={(e) => setParentForm((p) => ({ ...p, name: e.target.value }))}
                                    className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white focus:outline-none focus:border-admin-green/60"
                                />
                            </label>
                            <div className="space-y-1.5">
                                <span className="block text-[11px] font-semibold text-slate-400">Supported League</span>
                                <div className="w-full px-3.5 py-2 rounded-xl bg-admin-navy/60 border border-white/10 text-xs text-admin-green font-bold flex items-center justify-between">
                                    <span>IPL (Indian Premier League)</span>
                                    <Lock size={12} className="text-slate-400" />
                                </div>
                            </div>
                            <label className="block space-y-1.5">
                                <span className="text-[11px] font-semibold text-slate-400">Lifecycle Status</span>
                                <select
                                    value={parentForm.status}
                                    onChange={(e) => setParentForm((p) => ({ ...p, status: e.target.value }))}
                                    className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                >
                                    <option value="ACTIVE">ACTIVE</option>
                                    <option value="INACTIVE">INACTIVE</option>
                                    <option value="ARCHIVED">ARCHIVED</option>
                                </select>
                            </label>
                        </div>

                        <label className="block space-y-1.5">
                            <span className="text-[11px] font-semibold text-slate-400">Description</span>
                            <textarea
                                rows={2}
                                value={parentForm.description}
                                onChange={(e) => setParentForm((p) => ({ ...p, description: e.target.value }))}
                                className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white focus:outline-none focus:border-admin-green/60"
                            />
                        </label>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
                            <label className="block space-y-1.5 lg:col-span-2">
                                <span className="text-[11px] font-semibold text-slate-400">Default Team Assignment</span>
                                <select
                                    value={parentForm.defaultSelectionMode}
                                    onChange={(e) => setParentForm((p) => ({ ...p, defaultSelectionMode: e.target.value }))}
                                    className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white"
                                >
                                    <option value="USER_CHOICE">USER_CHOICE (Self-Pick)</option>
                                    <option value="ADMIN_ASSIGN">ADMIN_ASSIGN (Admin Assigned)</option>
                                </select>
                            </label>
                            <label className="block space-y-1.5">
                                <span className="text-[11px] font-semibold text-slate-400">Initial Purse (₹ Cr)</span>
                                <input
                                    type="number"
                                    min={1}
                                    step="any"
                                    value={parentForm.defaultPurse}
                                    onChange={(e) => setParentForm((p) => ({ ...p, defaultPurse: e.target.value }))}
                                    className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white tabular-nums"
                                />
                            </label>
                            <label className="block space-y-1.5">
                                <span className="text-[11px] font-semibold text-slate-400">Max Squad (Players)</span>
                                <input
                                    type="number"
                                    min={1}
                                    step={1}
                                    value={parentForm.maxSquadSize}
                                    onChange={(e) => setParentForm((p) => ({ ...p, maxSquadSize: e.target.value }))}
                                    className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white tabular-nums"
                                />
                            </label>
                            <label className="block space-y-1.5">
                                <span className="text-[11px] font-semibold text-slate-400">Max Overseas (Squad)</span>
                                <input
                                    type="number"
                                    min={0}
                                    step={1}
                                    value={parentForm.maxOverseas}
                                    onChange={(e) => setParentForm((p) => ({ ...p, maxOverseas: e.target.value }))}
                                    className="w-full px-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white tabular-nums"
                                />
                            </label>
                            <div className="grid grid-cols-2 gap-2">
                                <label className="block space-y-1.5">
                                    <span className="text-[11px] font-semibold text-slate-400">Bid Timer (s)</span>
                                    <input
                                        type="number"
                                        min={1}
                                        step={1}
                                        value={parentForm.bidDuration}
                                        onChange={(e) => setParentForm((p) => ({ ...p, bidDuration: e.target.value }))}
                                        className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white tabular-nums"
                                    />
                                </label>
                                <label className="block space-y-1.5">
                                    <span className="text-[11px] font-semibold text-slate-400">Next Delay (s)</span>
                                    <input
                                        type="number"
                                        min={0}
                                        step={1}
                                        value={parentForm.transitionDuration}
                                        onChange={(e) => setParentForm((p) => ({ ...p, transitionDuration: e.target.value }))}
                                        className="w-full px-3 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white tabular-nums"
                                    />
                                </label>
                            </div>
                        </div>

                        <div className="flex justify-end">
                            <button
                                type="submit"
                                disabled={savingParent}
                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold transition-colors"
                            >
                                <Save size={14} />
                                <span>{savingParent ? 'Saving...' : 'Save Parent Defaults'}</span>
                            </button>
                        </div>
                    </>
                )}
            </form>

            {/* Section 2: Active Child Season Configuration & Preferences */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-admin-green">
                                <Settings size={16} />
                            </div>
                            <div>
                                <h3 className="text-base font-bold text-white">Active Child Season Scope</h3>
                                <p className="text-xs text-slate-400">
                                    {selectedSeason
                                        ? `${selectedSeason.seasonName || `Season ${seasonNumber}`} (${selectedSeason.usesLegacyCollections ? 'Legacy S1 Collections' : 'Isolated S2+ Collections'})`
                                        : 'No season selected'}
                                </p>
                            </div>
                        </div>
                        {selectedSeasonId && (
                            <Link
                                to={`/admin/seasons/${selectedSeasonId}`}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-200"
                            >
                                <span>Season Workspace</span>
                                <ExternalLink size={12} />
                            </Link>
                        )}
                    </div>

                    {selectedSeason ? (
                        <div className="space-y-4">
                            <div className="grid grid-cols-2 gap-3 text-xs">
                                <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                    <p className="text-slate-400 text-[11px]">Phase</p>
                                    <div className="mt-1">
                                        <StatusBadge phase={selectedSeason.seasonPhase || 'NOT_STARTED'} />
                                    </div>
                                </div>
                                <div className="bg-admin-navy border border-white/10 rounded-xl p-3">
                                    <p className="text-slate-400 text-[11px]">Lifecycle Status</p>
                                    <div className="mt-1">
                                        <StatusBadge lifecycle={selectedSeason.status || 'OPEN'} />
                                    </div>
                                </div>
                            </div>

                            <div className="bg-admin-navy border border-white/10 rounded-xl p-4 space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-white">Team Selection Mode</span>
                                    {!canEditSelectionMode && (
                                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                                            <Lock size={11} /> Locked ({isEndedSeason ? 'Read-Only Season' : 'status != OPEN'})
                                        </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <select
                                        value={selectionMode}
                                        disabled={!canEditSelectionMode || savingSeasonMode}
                                        onChange={(e) => setSelectionMode(e.target.value)}
                                        className="flex-1 min-w-[180px] px-3 py-2 rounded-xl bg-admin-card border border-white/10 text-xs text-white disabled:opacity-50"
                                    >
                                        <option value="USER_CHOICE">USER_CHOICE</option>
                                        <option value="ADMIN_ASSIGN">ADMIN_ASSIGN</option>
                                    </select>
                                    <button
                                        type="button"
                                        disabled={!canEditSelectionMode || savingSeasonMode}
                                        onClick={handleSaveSeasonSelectionMode}
                                        className="px-4 py-2 rounded-xl bg-admin-green hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold transition-colors"
                                    >
                                        {savingSeasonMode ? 'Updating...' : 'Apply Mode'}
                                    </button>
                                </div>
                            </div>

                            {/* Child Season Auction & Squad Settings */}
                            <form onSubmit={handleSaveSeasonAuctionConfig} className="bg-admin-navy border border-white/10 rounded-xl p-4 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-white">Season Auction &amp; Squad Settings</span>
                                    {isEndedSeason ? (
                                        <span className="inline-flex items-center gap-1 text-[11px] text-red-300">
                                            <Lock size={11} /> Read-Only Historical Season
                                        </span>
                                    ) : !canEditStructuralLimits ? (
                                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                                            <Lock size={11} /> Squad limits locked after start
                                        </span>
                                    ) : null}
                                </div>
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                    <label className="block space-y-1">
                                        <span className="text-[10px] font-semibold text-slate-400 flex items-center gap-1">
                                            Initial Purse (₹ Cr) <Lock size={9} className="text-slate-500" />
                                        </span>
                                        <input
                                            type="number"
                                            value={seasonConfigForm.defaultPurse}
                                            disabled
                                            title="Configured when creating the season; existing team purses are never reset."
                                            className="w-full px-3 py-1.5 rounded-lg bg-admin-card/50 border border-white/10 text-xs text-slate-300 tabular-nums disabled:opacity-70"
                                        />
                                    </label>
                                    <label className="block space-y-1">
                                        <span className="text-[10px] font-semibold text-slate-400">Max Squad (Players)</span>
                                        <input
                                            type="number"
                                            min={1}
                                            step={1}
                                            disabled={!canEditStructuralLimits || savingSeasonConfig}
                                            value={seasonConfigForm.maxSquadSize}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, maxSquadSize: e.target.value }))}
                                            className="w-full px-3 py-1.5 rounded-lg bg-admin-card border border-white/10 text-xs text-white tabular-nums disabled:opacity-50"
                                        />
                                    </label>
                                    <label className="block space-y-1">
                                        <span className="text-[10px] font-semibold text-slate-400">Max Overseas</span>
                                        <input
                                            type="number"
                                            min={0}
                                            step={1}
                                            disabled={!canEditStructuralLimits || savingSeasonConfig}
                                            value={seasonConfigForm.maxOverseas}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, maxOverseas: e.target.value }))}
                                            className="w-full px-3 py-1.5 rounded-lg bg-admin-card border border-white/10 text-xs text-white tabular-nums disabled:opacity-50"
                                        />
                                    </label>
                                    <label className="block space-y-1">
                                        <span className="text-[10px] font-semibold text-slate-400">Bid Duration (sec)</span>
                                        <input
                                            type="number"
                                            min={1}
                                            step={1}
                                            disabled={!canEditTimingSettings || savingSeasonConfig}
                                            value={seasonConfigForm.bidDuration}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, bidDuration: e.target.value }))}
                                            className="w-full px-3 py-1.5 rounded-lg bg-admin-card border border-white/10 text-xs text-white tabular-nums disabled:opacity-50"
                                        />
                                    </label>
                                    <label className="block space-y-1">
                                        <span className="text-[10px] font-semibold text-slate-400">Auto Next Delay (sec)</span>
                                        <input
                                            type="number"
                                            min={0}
                                            step={1}
                                            disabled={!canEditTimingSettings || savingSeasonConfig}
                                            value={seasonConfigForm.transitionDuration}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, transitionDuration: e.target.value }))}
                                            className="w-full px-3 py-1.5 rounded-lg bg-admin-card border border-white/10 text-xs text-white tabular-nums disabled:opacity-50"
                                        />
                                    </label>
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                    <span className="text-[10px] text-slate-400">
                                        Delay 0s starts next player immediately. Timers apply from next turn.
                                    </span>
                                    <button
                                        type="submit"
                                        disabled={!canEditTimingSettings || savingSeasonConfig}
                                        className="px-3.5 py-1.5 rounded-lg bg-admin-green hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                                    >
                                        <Save size={12} />
                                        <span>{savingSeasonConfig ? 'Saving...' : 'Save Season Settings'}</span>
                                    </button>
                                </div>
                            </form>
                        </div>
                    ) : (
                        <p className="text-xs text-slate-400">Select a Child Season above to inspect its isolated configuration.</p>
                    )}
                </div>

                {/* Section 3: Safe Read-Only Infrastructure & Security Status */}
                <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-4">
                    <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-300">
                            <ShieldCheck size={16} />
                        </div>
                        <div>
                            <h3 className="text-base font-bold text-white">Runtime &amp; Integration Health (Read-Only)</h3>
                            <p className="text-xs text-slate-400">
                                Server environment verification without exposing URLs, tokens, database URIs, or `.env` secrets.
                            </p>
                        </div>
                    </div>

                    <div className="space-y-2.5 text-xs">
                        {[
                            {
                                label: 'External Live Points API Configuration',
                                ok: pointsApi.livePointsApiConfigured,
                                value: pointsApi.livePointsApiConfigured ? 'Configured on Server' : 'Missing on Server'
                            },
                            {
                                label: 'Live Sync Worker State',
                                ok: true,
                                value: pointsApi.isLiveSyncRunning
                                    ? `Running (${pointsApi.activeMatchCount || 0} active)`
                                    : `Standby (${pointsApi.activeMatchCount || 0} queued)`
                            },
                            {
                                label: 'JWT Signing Configuration',
                                ok: sysInfo.jwtConfigured,
                                value: sysInfo.jwtConfigured ? 'Configured' : 'Unavailable'
                            },
                            {
                                label: 'Dream11 Fantasy Database Isolation',
                                ok: sysInfo.dream11Separated,
                                value: 'Strict Separation Active (Untouched)'
                            }
                        ].map((row) => (
                            <div
                                key={row.label}
                                className="flex items-center justify-between gap-3 bg-admin-navy border border-white/10 rounded-xl px-4 py-3"
                            >
                                <span className="text-slate-300">{row.label}</span>
                                <StatusBadge label={row.value} variant={row.ok ? 'green' : 'gold'} />
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AdminSettingsPage;
