import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Save,
    RefreshCw,
    AlertTriangle,
    CheckCircle2,
    ExternalLink,
    Lock
} from 'lucide-react';
import { useAdminContext } from '../../components/admin/AdminContext';
import {
    getAdminSystemSettings,
    updateAdminParentTournament,
    updateAdminSeasonMetadata
} from '../../services/api';
import PageHeader from '../../components/admin/PageHeader';
import StatusBadge from '../../components/admin/StatusBadge';
import Tabs from '../../components/admin/Tabs';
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
    const [activeTab, setActiveTab] = useState('TOURNAMENT');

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
            return 'Automatic transition delay must be a whole number >= 0 seconds.';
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
                message: `Saved IPL defaults for parent tournament "${parentForm.name}". Existing seasons stay isolated.`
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
                message: `Saved auction settings for ${selectedSeason?.seasonName || 'Season'}.`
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
        return <LoadingState label="Loading configuration..." />;
    }

    const pointsApi = systemSettings?.pointsApi || {};
    const sysInfo = systemSettings?.systemInfo || {};
    const seasonNumber = Number(selectedSeason?.seasonNumber ?? selectedSeason?.season ?? 1);

    const tabs = [
        { id: 'TOURNAMENT', label: 'General & Tournament Defaults' },
        { id: 'SEASON_RULES', label: 'Auction & Squad Rules' },
        { id: 'RETENTION_HEALTH', label: 'Retention & System Health' }
    ];

    const inputClass =
        'w-full px-3 py-2 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827] focus:outline-none focus:border-[#059669] disabled:bg-slate-50 disabled:text-[#64748B]';
    const labelClass = 'block text-xs font-medium text-[#64748B] mb-1';

    return (
        <div className="space-y-6">
            <PageHeader
                title="Settings"
                description="Configure parent tournament defaults, season auction/squad rules, and verify platform health."
                actions={
                    <button
                        type="button"
                        onClick={loadSystemStatus}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                    >
                        <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        <span>Refresh</span>
                    </button>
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
                        'p-4 rounded-lg border text-xs font-medium flex items-center gap-2',
                        feedback.success
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-[#DC2626]'
                    )}
                >
                    {feedback.success ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
                    <span>{feedback.message}</span>
                </div>
            )}

            <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

            {activeTab === 'TOURNAMENT' && (
                <form
                    onSubmit={handleSaveParentDefaults}
                    className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5"
                >
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#E2E8F0]">
                        <div>
                            <h3 className="text-base font-semibold text-[#111827]">General &amp; Tournament Defaults</h3>
                            <p className="text-xs text-[#64748B] mt-0.5">
                                Defaults inherited by newly created seasons. Existing child seasons retain isolated configuration.
                            </p>
                        </div>
                        {selectedParent && (
                            <StatusBadge
                                label={selectedParent.status}
                                variant={selectedParent.status === 'ACTIVE' ? 'green' : 'gold'}
                            />
                        )}
                    </div>

                    {!selectedParent ? (
                        <p className="text-sm text-[#64748B]">Select a tournament from the header to edit its defaults.</p>
                    ) : (
                        <>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <div>
                                    <label className={labelClass}>Tournament Name</label>
                                    <input
                                        type="text"
                                        required
                                        value={parentForm.name}
                                        onChange={(e) => setParentForm((p) => ({ ...p, name: e.target.value }))}
                                        className={inputClass}
                                    />
                                </div>
                                <div>
                                    <label className={labelClass}>Supported League</label>
                                    <div className="w-full h-[38px] px-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-sm text-[#059669] font-medium flex items-center justify-between">
                                        <span>IPL (Indian Premier League)</span>
                                        <Lock size={12} className="text-[#64748B]" />
                                    </div>
                                </div>
                                <div>
                                    <label className={labelClass}>Lifecycle Status</label>
                                    <select
                                        value={parentForm.status}
                                        onChange={(e) => setParentForm((p) => ({ ...p, status: e.target.value }))}
                                        className={inputClass}
                                    >
                                        <option value="ACTIVE">ACTIVE</option>
                                        <option value="INACTIVE">INACTIVE</option>
                                        <option value="ARCHIVED">ARCHIVED</option>
                                    </select>
                                </div>
                            </div>

                            <div>
                                <label className={labelClass}>Description</label>
                                <textarea
                                    rows={2}
                                    value={parentForm.description}
                                    onChange={(e) => setParentForm((p) => ({ ...p, description: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4 p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                                <div className="lg:col-span-2">
                                    <label className={labelClass}>Default Team Assignment</label>
                                    <select
                                        value={parentForm.defaultSelectionMode}
                                        onChange={(e) => setParentForm((p) => ({ ...p, defaultSelectionMode: e.target.value }))}
                                        className={inputClass}
                                    >
                                        <option value="USER_CHOICE">USER_CHOICE (Self-Pick)</option>
                                        <option value="ADMIN_ASSIGN">ADMIN_ASSIGN (Admin Assigned)</option>
                                    </select>
                                </div>
                                <div>
                                    <label className={labelClass}>Initial Purse (₹ Cr)</label>
                                    <input
                                        type="number"
                                        min={1}
                                        step="any"
                                        value={parentForm.defaultPurse}
                                        onChange={(e) => setParentForm((p) => ({ ...p, defaultPurse: e.target.value }))}
                                        className={`${inputClass} tabular-nums`}
                                    />
                                </div>
                                <div>
                                    <label className={labelClass}>Max Squad</label>
                                    <input
                                        type="number"
                                        min={1}
                                        step={1}
                                        value={parentForm.maxSquadSize}
                                        onChange={(e) => setParentForm((p) => ({ ...p, maxSquadSize: e.target.value }))}
                                        className={`${inputClass} tabular-nums`}
                                    />
                                </div>
                                <div>
                                    <label className={labelClass}>Max Overseas</label>
                                    <input
                                        type="number"
                                        min={0}
                                        step={1}
                                        value={parentForm.maxOverseas}
                                        onChange={(e) => setParentForm((p) => ({ ...p, maxOverseas: e.target.value }))}
                                        className={`${inputClass} tabular-nums`}
                                    />
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                    <div>
                                        <label className={labelClass}>Bid Duration</label>
                                        <input
                                            type="number"
                                            min={1}
                                            step={1}
                                            value={parentForm.bidDuration}
                                            onChange={(e) => setParentForm((p) => ({ ...p, bidDuration: e.target.value }))}
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                    <div>
                                        <label className={labelClass}>Auto Next Delay</label>
                                        <input
                                            type="number"
                                            min={0}
                                            step={1}
                                            value={parentForm.transitionDuration}
                                            onChange={(e) => setParentForm((p) => ({ ...p, transitionDuration: e.target.value }))}
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                </div>
                            </div>

                            <div className="flex justify-end">
                                <button
                                    type="submit"
                                    disabled={savingParent}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium"
                                >
                                    <Save size={14} />
                                    <span>{savingParent ? 'Saving...' : 'Save Defaults'}</span>
                                </button>
                            </div>
                        </>
                    )}
                </form>
            )}

            {activeTab === 'SEASON_RULES' && (
                <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-6">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#E2E8F0]">
                        <div>
                            <h3 className="text-base font-semibold text-[#111827]">
                                Season Auction &amp; Squad Rules
                            </h3>
                            <p className="text-xs text-[#64748B] mt-0.5">
                                {selectedSeason
                                    ? `${selectedSeason.seasonName || `Season ${seasonNumber}`} (${selectedSeason.usesLegacyCollections ? 'Legacy S1' : 'Isolated S2+'})`
                                    : 'No season selected'}
                            </p>
                        </div>
                        {selectedSeasonId && (
                            <Link
                                to={`/admin/seasons/${selectedSeasonId}`}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-medium text-[#111827]"
                            >
                                <span>Season Workspace</span>
                                <ExternalLink size={12} />
                            </Link>
                        )}
                    </div>

                    {!selectedSeason ? (
                        <p className="text-sm text-[#64748B]">Select a season from the header to edit its rules.</p>
                    ) : (
                        <div className="space-y-6">
                            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm font-medium text-[#111827]">Team Selection Mode</span>
                                    {!canEditSelectionMode && (
                                        <span className="inline-flex items-center gap-1 text-xs text-[#D97706]">
                                            <Lock size={12} /> Locked ({isEndedSeason ? 'Read-Only' : 'status != OPEN'})
                                        </span>
                                    )}
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <select
                                        value={selectionMode}
                                        disabled={!canEditSelectionMode || savingSeasonMode}
                                        onChange={(e) => setSelectionMode(e.target.value)}
                                        className={`${inputClass} flex-1 min-w-[200px]`}
                                    >
                                        <option value="USER_CHOICE">USER_CHOICE</option>
                                        <option value="ADMIN_ASSIGN">ADMIN_ASSIGN</option>
                                    </select>
                                    <button
                                        type="button"
                                        disabled={!canEditSelectionMode || savingSeasonMode}
                                        onClick={handleSaveSeasonSelectionMode}
                                        className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium"
                                    >
                                        {savingSeasonMode ? 'Updating...' : 'Apply Mode'}
                                    </button>
                                </div>
                            </div>

                            <form onSubmit={handleSaveSeasonAuctionConfig} className="space-y-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-sm font-medium text-[#111827]">Squad Limits &amp; Auction Timers</h4>
                                    {isEndedSeason ? (
                                        <span className="inline-flex items-center gap-1 text-xs text-[#DC2626]">
                                            <Lock size={12} /> Read-Only Season
                                        </span>
                                    ) : !canEditStructuralLimits ? (
                                        <span className="inline-flex items-center gap-1 text-xs text-[#D97706]">
                                            <Lock size={12} /> Squad limits locked after start
                                        </span>
                                    ) : null}
                                </div>

                                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                                    <div>
                                        <label className={labelClass}>Initial Purse (₹ Cr)</label>
                                        <input
                                            type="number"
                                            value={seasonConfigForm.defaultPurse}
                                            disabled
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                    <div>
                                        <label className={labelClass}>Max Squad</label>
                                        <input
                                            type="number"
                                            min={1}
                                            step={1}
                                            disabled={!canEditStructuralLimits || savingSeasonConfig}
                                            value={seasonConfigForm.maxSquadSize}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, maxSquadSize: e.target.value }))}
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                    <div>
                                        <label className={labelClass}>Max Overseas</label>
                                        <input
                                            type="number"
                                            min={0}
                                            step={1}
                                            disabled={!canEditStructuralLimits || savingSeasonConfig}
                                            value={seasonConfigForm.maxOverseas}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, maxOverseas: e.target.value }))}
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                    <div>
                                        <label className={labelClass}>Bid Duration (sec)</label>
                                        <input
                                            type="number"
                                            min={1}
                                            step={1}
                                            disabled={!canEditTimingSettings || savingSeasonConfig}
                                            value={seasonConfigForm.bidDuration}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, bidDuration: e.target.value }))}
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                    <div>
                                        <label className={labelClass}>Auto Next Delay (sec)</label>
                                        <input
                                            type="number"
                                            min={0}
                                            step={1}
                                            disabled={!canEditTimingSettings || savingSeasonConfig}
                                            value={seasonConfigForm.transitionDuration}
                                            onChange={(e) => setSeasonConfigForm((s) => ({ ...s, transitionDuration: e.target.value }))}
                                            className={`${inputClass} tabular-nums`}
                                        />
                                    </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                                    <span className="text-xs text-[#64748B]">
                                        Delay 0s nominates immediately. Updated timers apply from the next round.
                                    </span>
                                    <button
                                        type="submit"
                                        disabled={!canEditTimingSettings || savingSeasonConfig}
                                        className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium inline-flex items-center gap-1.5"
                                    >
                                        <Save size={14} />
                                        <span>{savingSeasonConfig ? 'Saving...' : 'Save Rules'}</span>
                                    </button>
                                </div>
                            </form>
                        </div>
                    )}
                </div>
            )}

            {activeTab === 'RETENTION_HEALTH' && (
                <div className="space-y-6">
                    <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-wrap items-center justify-between gap-4">
                        <div>
                            <h3 className="text-base font-semibold text-[#111827]">Retention &amp; RTM Rules</h3>
                            <p className="text-xs text-[#64748B] mt-0.5">
                                Pre-auction retention limits, slot pricing, lock conversion, and bonus RTM cards live inside Retention &amp; RTM.
                            </p>
                        </div>
                        <Link
                            to="/admin/retention"
                            className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium inline-flex items-center gap-1.5"
                        >
                            <span>Manage Retention &amp; RTM</span>
                            <ExternalLink size={13} />
                        </Link>
                    </div>

                    <div className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
                        <div>
                            <h3 className="text-base font-semibold text-[#111827]">Platform &amp; Environment Health</h3>
                            <p className="text-xs text-[#64748B] mt-0.5">
                                Read-only infrastructure verification without exposing credentials or URLs.
                            </p>
                        </div>

                        <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg">
                            {[
                                {
                                    label: 'MongoDB Database Connection',
                                    ok: sysInfo.databaseConnected,
                                    value: sysInfo.databaseConnected ? 'Connected' : 'Disconnected'
                                },
                                {
                                    label: 'External Live Points API',
                                    ok: pointsApi.livePointsApiConfigured,
                                    value: pointsApi.livePointsApiConfigured ? 'Configured' : 'Not Configured'
                                },
                                {
                                    label: 'Live Sync Poller State',
                                    ok: true,
                                    value: pointsApi.isLiveSyncRunning
                                        ? `Running (${pointsApi.activeMatchCount || 0} active)`
                                        : `Standby (${pointsApi.activeMatchCount || 0} queued)`
                                },
                                {
                                    label: 'JWT Session Signing',
                                    ok: sysInfo.jwtConfigured,
                                    value: sysInfo.jwtConfigured ? 'Configured' : 'Unavailable'
                                },
                                {
                                    label: 'Dream11 Module Isolation',
                                    ok: sysInfo.dream11Separated,
                                    value: sysInfo.dream11Separated ? 'Isolated' : 'Shared'
                                },
                                {
                                    label: 'Hierarchy Scale',
                                    ok: true,
                                    value: `${sysInfo.hierarchyCounts?.parentTournaments ?? 0} tournaments / ${sysInfo.hierarchyCounts?.seasons ?? 0} seasons (${sysInfo.hierarchyCounts?.activeSeasons ?? 0} active)`
                                }
                            ].map((row) => (
                                <div key={row.label} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                                    <span className="text-[#111827]">{row.label}</span>
                                    <StatusBadge label={row.value} variant={row.ok ? 'green' : 'gold'} />
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AdminSettingsPage;
