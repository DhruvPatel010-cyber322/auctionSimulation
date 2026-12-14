import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Gift, CheckCircle2, AlertTriangle, RefreshCw } from 'lucide-react';
import {
    getRetentionConfig,
    updateRetentionConfig,
    getRetentionSummary,
    lockRetention,
    awardBonusRtm
} from '../services/api';
import StatusBadge from './admin/StatusBadge';

const AdminRetentionPanel = ({ tournament, onRetentionUpdated }) => {
    const tournamentId = tournament?._id;
    const isSeasonTwoPlus = Number(tournament?.seasonNumber ?? tournament?.season ?? 1) >= 2;

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    const [maxRetentions, setMaxRetentions] = useState('');
    const [baseRtmCards, setBaseRtmCards] = useState('');
    const [pricingMode, setPricingMode] = useState('');
    const [slotPrices, setSlotPrices] = useState([]);
    const [reason, setReason] = useState('');
    const [savingConfig, setSavingConfig] = useState(false);

    const [retentionLocked, setRetentionLocked] = useState(false);
    const [teams, setTeams] = useState([]);
    const [bonusAuditLog, setBonusAuditLog] = useState([]);
    const [showLockConfirm, setShowLockConfirm] = useState(false);
    const [locking, setLocking] = useState(false);

    const [bonusTeamCode, setBonusTeamCode] = useState('');
    const [bonusAmount, setBonusAmount] = useState('');
    const [bonusReason, setBonusReason] = useState('');
    const [showBonusConfirm, setShowBonusConfirm] = useState(false);
    const [awarding, setAwarding] = useState(false);

    const loadAll = useCallback(async () => {
        if (!tournamentId || !isSeasonTwoPlus) return;
        setLoading(true);
        setError('');
        try {
            const [cfgRes, sumRes] = await Promise.all([
                getRetentionConfig(tournamentId),
                getRetentionSummary(tournamentId)
            ]);
            const cfg = cfgRes.retentionConfig || {};
            setMaxRetentions(cfg.maxRetentions ?? '');
            setBaseRtmCards(cfg.baseRtmCards ?? '');
            setPricingMode(cfg.pricingMode || '');
            setSlotPrices(Array.isArray(cfg.predefinedSlotPrices) ? cfg.predefinedSlotPrices.map(String) : []);
            setRetentionLocked(Boolean(sumRes.retentionLocked));
            setTeams(sumRes.teams || []);
            setBonusAuditLog(sumRes.bonusAuditLog || []);
            setBonusTeamCode((prev) => prev || (sumRes.teams?.[0]?.code || ''));
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to load retention data');
        } finally {
            setLoading(false);
        }
    }, [tournamentId, isSeasonTwoPlus]);

    useEffect(() => {
        loadAll();
    }, [loadAll]);

    if (!isSeasonTwoPlus) return null;

    const anyTeamHasRetentions = teams.some(
        (t) => Boolean(t.retentionSubmitted) || (t.retainedPlayers || []).length > 0
    );
    const configDisabled = retentionLocked || anyTeamHasRetentions || savingConfig;

    const handleMaxRetentionsChange = (val) => {
        setMaxRetentions(val);
        const count = Number.parseInt(val, 10);
        if (Number.isInteger(count) && count >= 0 && count <= 15) {
            setSlotPrices((prev) => Array.from({ length: count }, (_, idx) => prev[idx] ?? ''));
        }
    };

    const handleSaveConfig = async (e) => {
        e.preventDefault();
        setError('');
        setSuccessMsg('');

        const maxRet = Number(maxRetentions);
        const baseRtm = Number(baseRtmCards);
        if (!Number.isInteger(maxRet) || maxRet < 0) {
            return setError('Maximum retention slots must be a non-negative integer.');
        }
        if (!Number.isInteger(baseRtm) || baseRtm < 0) {
            return setError('Base RTM cards must be a non-negative integer.');
        }
        if (pricingMode !== 'PREDEFINED_SLOTS' && pricingMode !== 'PREVIOUS_PRICE') {
            return setError('Please select a valid retention pricing mode.');
        }

        let parsedPrices = [];
        if (pricingMode === 'PREDEFINED_SLOTS' && maxRet > 0) {
            if (slotPrices.length < maxRet) {
                return setError(`Please enter a positive price for all ${maxRet} retention slots.`);
            }
            try {
                parsedPrices = slotPrices.slice(0, maxRet).map((p, idx) => {
                    const n = Number(p);
                    if (!Number.isFinite(n) || n <= 0) {
                        throw new Error(`Retention slot ${idx + 1} price must be greater than 0.`);
                    }
                    return n;
                });
            } catch (err) {
                return setError(err.message);
            }
        }

        setSavingConfig(true);
        try {
            await updateRetentionConfig(tournamentId, {
                retentionConfig: {
                    maxRetentions: maxRet,
                    baseRtmCards: baseRtm,
                    pricingMode,
                    predefinedSlotPrices: parsedPrices
                },
                reason: reason.trim() || 'Admin updated retention configuration'
            });
            setSuccessMsg('Retention configuration saved.');
            setReason('');
            await loadAll();
            onRetentionUpdated?.();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to save configuration');
        } finally {
            setSavingConfig(false);
        }
    };

    const handleConfirmLock = async () => {
        setLocking(true);
        setError('');
        setSuccessMsg('');
        try {
            const res = await lockRetention(tournamentId);
            setShowLockConfirm(false);
            setSuccessMsg(res.alreadyLocked ? 'Retention was already locked.' : 'Retention locked and RTM cards allocated.');
            await loadAll();
            onRetentionUpdated?.();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to lock retention');
        } finally {
            setLocking(false);
        }
    };

    const handlePrepareBonus = (e) => {
        e.preventDefault();
        setError('');
        setSuccessMsg('');
        const amt = Number(bonusAmount);
        if (!bonusTeamCode) return setError('Please select a team.');
        if (!Number.isInteger(amt) || amt < 0) return setError('Bonus RTM cards must be a non-negative integer.');
        if (!bonusReason.trim()) return setError('A mandatory reason is required for bonus RTM awards.');
        setShowBonusConfirm(true);
    };

    const handleConfirmBonus = async () => {
        setAwarding(true);
        setError('');
        setSuccessMsg('');
        try {
            const txId = `bonus_${tournamentId}_${bonusTeamCode}_${Date.now()}`;
            await awardBonusRtm(tournamentId, {
                teamCode: bonusTeamCode,
                amount: Number(bonusAmount),
                reason: bonusReason.trim(),
                txId
            });
            setShowBonusConfirm(false);
            setBonusAmount('');
            setBonusReason('');
            setSuccessMsg(`Awarded bonus RTM cards to ${bonusTeamCode}.`);
            await loadAll();
            onRetentionUpdated?.();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to award bonus RTM cards');
        } finally {
            setAwarding(false);
        }
    };

    const maxRetNum = Number.isInteger(Number(maxRetentions)) ? Number(maxRetentions) : 0;
    const baseRtmNum = Number.isInteger(Number(baseRtmCards)) ? Number(baseRtmCards) : 0;
    const inputClass =
        'w-full px-3 py-2 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] text-sm focus:outline-none focus:border-[#059669] disabled:bg-slate-50 disabled:text-[#64748B]';
    const labelClass = 'block text-xs font-medium text-[#64748B] mb-1';

    return (
        <div className="space-y-6">
            {error && (
                <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}
            {successMsg && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
                    <CheckCircle2 size={15} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* 1. Retention Rules & Lock */}
            <form onSubmit={handleSaveConfig} className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E2E8F0]">
                    <div>
                        <h3 className="text-base font-semibold text-[#111827]">Retention Rules Configuration</h3>
                        <p className="text-xs text-[#64748B] mt-0.5">
                            Define retention slots, base RTM cards, and slot pricing mode before locking retentions.
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <StatusBadge
                            label={retentionLocked ? 'Locked' : 'Open for Config'}
                            variant={retentionLocked ? 'green' : 'gold'}
                        />
                        <button
                            type="button"
                            onClick={loadAll}
                            disabled={loading}
                            className="p-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]"
                            title="Refresh"
                        >
                            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                        </button>
                    </div>
                </div>

                {anyTeamHasRetentions && !retentionLocked && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                        Locked for editing because one or more teams have already submitted retentions.
                    </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                        <label className={labelClass}>Max Retention Slots / Team</label>
                        <input
                            type="number"
                            min="0"
                            step="1"
                            disabled={configDisabled}
                            value={maxRetentions}
                            onChange={(e) => handleMaxRetentionsChange(e.target.value)}
                            placeholder="e.g. 3"
                            className={`${inputClass} tabular-nums`}
                        />
                    </div>
                    <div>
                        <label className={labelClass}>Base RTM Cards / Team</label>
                        <input
                            type="number"
                            min="0"
                            step="1"
                            disabled={configDisabled}
                            value={baseRtmCards}
                            onChange={(e) => setBaseRtmCards(e.target.value)}
                            placeholder="e.g. 2"
                            className={`${inputClass} tabular-nums`}
                        />
                    </div>
                    <div>
                        <label className={labelClass}>Pricing Mode</label>
                        <select
                            disabled={configDisabled}
                            value={pricingMode}
                            onChange={(e) => setPricingMode(e.target.value)}
                            className={inputClass}
                        >
                            <option value="">Select pricing mode...</option>
                            <option value="PREDEFINED_SLOTS">PREDEFINED_SLOTS</option>
                            <option value="PREVIOUS_PRICE">PREVIOUS_PRICE</option>
                        </select>
                    </div>
                </div>

                {pricingMode === 'PREDEFINED_SLOTS' && maxRetNum > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                        {Array.from({ length: maxRetNum }, (_, idx) => (
                            <div key={idx}>
                                <label className={labelClass}>Slot {idx + 1} Price (₹ Cr)</label>
                                <input
                                    type="number"
                                    min="0.05"
                                    step="0.05"
                                    disabled={configDisabled}
                                    value={slotPrices[idx] ?? ''}
                                    onChange={(e) => {
                                        const next = [...slotPrices];
                                        next[idx] = e.target.value;
                                        setSlotPrices(next);
                                    }}
                                    placeholder="e.g. 16"
                                    className={`${inputClass} tabular-nums`}
                                />
                            </div>
                        ))}
                    </div>
                )}

                {pricingMode === 'PREVIOUS_PRICE' && (
                    <p className="text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg p-3">
                        In <strong>PREVIOUS_PRICE</strong> mode, each retained player costs their previous season purchase price.
                    </p>
                )}

                {!retentionLocked && (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E8F0]">
                        <input
                            type="text"
                            disabled={configDisabled}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Audit reason (optional)..."
                            className={`${inputClass} flex-1 min-w-[200px]`}
                        />
                        <div className="flex items-center gap-2">
                            <button
                                type="submit"
                                disabled={configDisabled}
                                className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium"
                            >
                                {savingConfig ? 'Saving...' : 'Save Configuration'}
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowLockConfirm(true)}
                                disabled={locking || teams.length === 0}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#D97706] hover:bg-amber-700 disabled:opacity-40 text-white text-sm font-medium"
                            >
                                <Lock size={14} /> Lock &amp; Allocate RTM
                            </button>
                        </div>
                    </div>
                )}
            </form>

            {/* 2. Award Bonus RTM Cards */}
            <form onSubmit={handlePrepareBonus} className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
                <div className="flex items-center gap-2">
                    <Gift size={16} className="text-[#059669]" />
                    <h4 className="text-sm font-semibold text-[#111827]">Award Bonus RTM Cards</h4>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <select
                        value={bonusTeamCode}
                        onChange={(e) => setBonusTeamCode(e.target.value)}
                        className={inputClass}
                    >
                        {teams.map((t) => (
                            <option key={t.code} value={t.code}>
                                {t.code} — {t.name} (Avail: {t.remainingRtmCards ?? 0})
                            </option>
                        ))}
                    </select>
                    <input
                        type="number"
                        min="0"
                        step="1"
                        value={bonusAmount}
                        onChange={(e) => setBonusAmount(e.target.value)}
                        placeholder="Bonus cards (e.g. 1)"
                        className={`${inputClass} tabular-nums`}
                    />
                    <input
                        type="text"
                        value={bonusReason}
                        onChange={(e) => setBonusReason(e.target.value)}
                        placeholder="Mandatory audit reason"
                        className={inputClass}
                    />
                    <button
                        type="submit"
                        disabled={awarding || teams.length === 0}
                        className="px-4 py-2 rounded-lg bg-[#111827] hover:bg-slate-800 disabled:opacity-40 text-white text-sm font-medium"
                    >
                        {awarding ? 'Awarding...' : 'Award Bonus RTM'}
                    </button>
                </div>

                {bonusAuditLog.length > 0 && (
                    <div className="pt-3 border-t border-[#E2E8F0] space-y-1.5">
                        <p className="text-xs font-medium text-[#64748B]">Recent Bonus Audit History</p>
                        <div className="max-h-36 overflow-y-auto divide-y divide-[#E2E8F0] text-xs">
                            {bonusAuditLog.slice(0, 10).map((entry, idx) => (
                                <div key={idx} className="py-2 flex flex-wrap justify-between gap-2">
                                    <span className="text-[#111827]">
                                        <strong>{entry.operation}</strong> — {entry.reason}
                                    </span>
                                    <span className="text-[#64748B] tabular-nums">{new Date(entry.timestamp).toLocaleString()}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </form>

            {showLockConfirm && (
                <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
                    <div className="bg-white border border-[#E2E8F0] rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl">
                        <h4 className="text-base font-semibold text-[#111827] flex items-center gap-2">
                            <Lock className="text-[#D97706]" size={18} /> Confirm Retention Lock
                        </h4>
                        <p className="text-sm text-[#64748B]">
                            Locking makes retention selections immutable and converts unused slots into RTM cards per franchise.
                        </p>
                        <div className="max-h-48 overflow-y-auto bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-3 space-y-1.5 text-xs text-[#111827]">
                            {teams.map((t) => {
                                const actual = (t.retainedPlayers || []).length;
                                const unused = Math.max(0, maxRetNum - actual);
                                const totalRtm = Math.max(0, (t.baseRtmCards ?? baseRtmNum) + unused + (t.adminBonusRtmCards || 0) - (t.usedRtmCards || 0));
                                return (
                                    <div key={t.code} className="flex justify-between tabular-nums gap-2">
                                        <span>
                                            {t.code}: {t.retentionSubmitted ? 'Submitted' : 'Not submitted'} · Retained {actual}/{maxRetNum}, Unused {unused}
                                        </span>
                                        <strong className="text-[#059669] shrink-0">{totalRtm} RTM</strong>
                                    </div>
                                );
                            })}
                        </div>
                        <div className="flex justify-end gap-2.5 pt-2">
                            <button
                                type="button"
                                onClick={() => setShowLockConfirm(false)}
                                disabled={locking}
                                className="px-4 py-2 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] text-sm font-medium"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmLock}
                                disabled={locking}
                                className="px-4 py-2 rounded-lg bg-[#D97706] hover:bg-amber-700 text-white text-sm font-medium"
                            >
                                {locking ? 'Locking...' : 'Confirm & Lock'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {showBonusConfirm && (
                <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
                    <div className="bg-white border border-[#E2E8F0] rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
                        <h4 className="text-base font-semibold text-[#111827]">Confirm Bonus RTM Award</h4>
                        <p className="text-sm text-[#64748B]">
                            Award <strong className="text-[#111827]">{bonusAmount}</strong> bonus RTM card(s) to{' '}
                            <strong className="text-[#111827]">{bonusTeamCode}</strong>?
                        </p>
                        <p className="text-xs text-[#64748B] bg-[#F8FAFC] border border-[#E2E8F0] p-3 rounded-lg">
                            Reason: {bonusReason}
                        </p>
                        <div className="flex justify-end gap-2.5">
                            <button
                                type="button"
                                onClick={() => setShowBonusConfirm(false)}
                                disabled={awarding}
                                className="px-4 py-2 rounded-lg bg-white border border-[#E2E8F0] text-[#111827] text-sm font-medium"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmBonus}
                                disabled={awarding}
                                className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] text-white text-sm font-medium"
                            >
                                {awarding ? 'Awarding...' : 'Confirm Award'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AdminRetentionPanel;
