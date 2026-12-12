import React, { useCallback, useEffect, useState } from 'react';
import { Shield, Lock, Gift, CheckCircle2, AlertTriangle, RefreshCw, History } from 'lucide-react';
import {
    getRetentionConfig,
    updateRetentionConfig,
    getRetentionSummary,
    lockRetention,
    awardBonusRtm
} from '../services/api';

const AdminRetentionPanel = ({ tournament, onRetentionUpdated }) => {
    const tournamentId = tournament?._id;
    const isSeasonTwoPlus = Number(tournament?.seasonNumber ?? tournament?.season ?? 1) >= 2;

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    // Config state (no hardcoded defaults)
    const [maxRetentions, setMaxRetentions] = useState('');
    const [baseRtmCards, setBaseRtmCards] = useState('');
    const [pricingMode, setPricingMode] = useState('');
    const [slotPrices, setSlotPrices] = useState([]);
    const [reason, setReason] = useState('');
    const [savingConfig, setSavingConfig] = useState(false);

    // Summary & Lock state
    const [retentionLocked, setRetentionLocked] = useState(false);
    const [teams, setTeams] = useState([]);
    const [bonusAuditLog, setBonusAuditLog] = useState([]);
    const [showLockConfirm, setShowLockConfirm] = useState(false);
    const [locking, setLocking] = useState(false);

    // Bonus RTM state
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
            if (!bonusTeamCode && sumRes.teams?.length > 0) {
                setBonusTeamCode(sumRes.teams[0].code);
            }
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

    const anyTeamHasRetentions = teams.some(t => (t.retainedPlayers || []).length > 0);
    const configDisabled = retentionLocked || anyTeamHasRetentions || savingConfig;

    const handleMaxRetentionsChange = (val) => {
        setMaxRetentions(val);
        const count = Number.parseInt(val, 10);
        if (Number.isInteger(count) && count >= 0 && count <= 15) {
            setSlotPrices(prev => Array.from({ length: count }, (_, idx) => prev[idx] ?? ''));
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
            parsedPrices = slotPrices.slice(0, maxRet).map((p, idx) => {
                const n = Number(p);
                if (!Number.isFinite(n) || n <= 0) {
                    throw new Error(`Retention slot ${idx + 1} price must be greater than 0.`);
                }
                return n;
            });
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

    return (
        <div className="bg-auction-surface rounded-3xl border border-white/10 p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                    <div className="p-3 bg-amber-500/10 text-amber-400 rounded-xl">
                        <Shield size={22} />
                    </div>
                    <div>
                        <h3 className="font-bold text-white text-lg">
                            Season {tournament.season} Retention &amp; RTM Management
                        </h3>
                        <p className="text-xs text-gray-400">
                            Tournament status: <span className="font-bold text-white">{tournament.status}</span>
                        </p>
                    </div>
                </div>
                <div className="flex items-center gap-3">
                    {retentionLocked ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/20 text-emerald-300 text-xs font-bold border border-emerald-500/30">
                            <Lock size={14} /> Retention Locked
                        </span>
                    ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/20 text-amber-300 text-xs font-bold border border-amber-500/30">
                            Open for Configuration
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={loadAll}
                        disabled={loading}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-300 transition-colors"
                        title="Refresh retention data"
                    >
                        <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
                    </button>
                </div>
            </div>

            {error && (
                <div className="p-4 rounded-2xl bg-red-500/15 border border-red-500/30 text-red-200 text-sm flex items-center gap-2">
                    <AlertTriangle size={18} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}
            {successMsg && (
                <div className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-sm flex items-center gap-2">
                    <CheckCircle2 size={18} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* 1. Retention Configuration */}
            <form onSubmit={handleSaveConfig} className="p-5 rounded-2xl bg-black/25 border border-white/5 space-y-4">
                <div className="flex items-center justify-between">
                    <h4 className="font-bold text-white text-sm uppercase tracking-wider">1. Retention Configuration</h4>
                    {anyTeamHasRetentions && !retentionLocked && (
                        <span className="text-xs text-amber-300">Locked for editing (teams have started retaining)</span>
                    )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                        <label className="block text-xs font-semibold text-gray-400 mb-1">Max Retention Slots / Team</label>
                        <input
                            type="number"
                            min="0"
                            step="1"
                            disabled={configDisabled}
                            value={maxRetentions}
                            onChange={(e) => handleMaxRetentionsChange(e.target.value)}
                            placeholder="e.g. 3"
                            className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm disabled:opacity-50"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-semibold text-gray-400 mb-1">Base RTM Cards / Team</label>
                        <input
                            type="number"
                            min="0"
                            step="1"
                            disabled={configDisabled}
                            value={baseRtmCards}
                            onChange={(e) => setBaseRtmCards(e.target.value)}
                            placeholder="e.g. 2"
                            className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm disabled:opacity-50"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-semibold text-gray-400 mb-1">Pricing Mode</label>
                        <select
                            disabled={configDisabled}
                            value={pricingMode}
                            onChange={(e) => setPricingMode(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm disabled:opacity-50"
                        >
                            <option value="">Select pricing mode...</option>
                            <option value="PREDEFINED_SLOTS">PREDEFINED_SLOTS</option>
                            <option value="PREVIOUS_PRICE">PREVIOUS_PRICE</option>
                        </select>
                    </div>
                </div>

                {pricingMode === 'PREDEFINED_SLOTS' && maxRetNum > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                        {Array.from({ length: maxRetNum }, (_, idx) => (
                            <div key={idx}>
                                <label className="block text-xs text-gray-400 mb-1">Slot {idx + 1} Price (₹ Cr)</label>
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
                                    className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm disabled:opacity-50"
                                />
                            </div>
                        ))}
                    </div>
                )}

                {pricingMode === 'PREVIOUS_PRICE' && (
                    <p className="text-xs text-blue-300 bg-blue-500/10 border border-blue-500/20 rounded-xl p-3">
                        In <strong>PREVIOUS_PRICE</strong> mode, each retained player costs their exact previous season auction purchase price (players missing a valid previous price cannot be retained).
                    </p>
                )}

                {!retentionLocked && (
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                        <input
                            type="text"
                            disabled={configDisabled}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Audit reason (optional)"
                            className="flex-1 min-w-[200px] px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm disabled:opacity-50"
                        />
                        <button
                            type="submit"
                            disabled={configDisabled}
                            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-sm transition-colors"
                        >
                            {savingConfig ? 'Saving...' : 'Save Configuration'}
                        </button>
                    </div>
                )}
            </form>

            {/* 2. Team-Wise Retention Summary & Locking */}
            <div className="p-5 rounded-2xl bg-black/25 border border-white/5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h4 className="font-bold text-white text-sm uppercase tracking-wider">2. Team-Wise Retention &amp; RTM Summary</h4>
                    {!retentionLocked && (
                        <button
                            type="button"
                            onClick={() => setShowLockConfirm(true)}
                            disabled={locking || teams.length === 0}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-bold text-sm transition-colors"
                        >
                            <Lock size={15} /> Lock Retention &amp; Allocate RTM
                        </button>
                    )}
                </div>

                <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                        <thead>
                            <tr className="text-gray-400 border-b border-white/10 uppercase">
                                <th className="py-2.5 pr-3">Team</th>
                                <th className="py-2.5 px-2 text-center">Retained</th>
                                <th className="py-2.5 px-2">Players</th>
                                <th className="py-2.5 px-2 text-right">Cost (₹ Cr)</th>
                                <th className="py-2.5 px-2 text-center">Unused</th>
                                <th className="py-2.5 px-2 text-center">Base</th>
                                <th className="py-2.5 px-2 text-center">Bonus</th>
                                <th className="py-2.5 px-2 text-center">Used</th>
                                <th className="py-2.5 pl-2 text-center text-emerald-300">Available RTM</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5 text-gray-200">
                            {teams.map((t) => {
                                const actual = (t.retainedPlayers || []).length;
                                const unused = Math.max(0, maxRetNum - actual);
                                const base = t.baseRtmCards ?? baseRtmNum;
                                const bonus = t.adminBonusRtmCards || 0;
                                const used = t.usedRtmCards || 0;
                                const avail = retentionLocked
                                    ? (t.remainingRtmCards ?? 0)
                                    : Math.max(0, base + unused + bonus - used);
                                const names = (t.retainedPlayers || [])
                                    .map(r => `${r.player?.name || 'Player'} (${r.price}Cr)`)
                                    .join(', ');

                                return (
                                    <tr key={t.code} className="hover:bg-white/5">
                                        <td className="py-2.5 pr-3 font-bold text-white">{t.name} ({t.code})</td>
                                        <td className="py-2.5 px-2 text-center">{actual} / {maxRetNum}</td>
                                        <td className="py-2.5 px-2 text-gray-300">{names || '—'}</td>
                                        <td className="py-2.5 px-2 text-right font-semibold">{t.retentionCost || 0}</td>
                                        <td className="py-2.5 px-2 text-center">{unused}</td>
                                        <td className="py-2.5 px-2 text-center">{base}</td>
                                        <td className="py-2.5 px-2 text-center text-amber-300">{bonus}</td>
                                        <td className="py-2.5 px-2 text-center">{used}</td>
                                        <td className="py-2.5 pl-2 text-center font-black text-emerald-300">{avail}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* 3. Admin Bonus RTM Cards */}
            <form onSubmit={handlePrepareBonus} className="p-5 rounded-2xl bg-black/25 border border-white/5 space-y-4">
                <div className="flex items-center gap-2">
                    <Gift size={16} className="text-purple-400" />
                    <h4 className="font-bold text-white text-sm uppercase tracking-wider">3. Award Bonus RTM Cards</h4>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <select
                        value={bonusTeamCode}
                        onChange={(e) => setBonusTeamCode(e.target.value)}
                        className="px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm"
                    >
                        {teams.map(t => (
                            <option key={t.code} value={t.code}>
                                {t.code} — {t.name} (Bonus: {t.adminBonusRtmCards || 0}, Avail: {t.remainingRtmCards ?? 0})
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
                        className="px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm"
                    />
                    <input
                        type="text"
                        value={bonusReason}
                        onChange={(e) => setBonusReason(e.target.value)}
                        placeholder="Mandatory audit reason"
                        className="px-3 py-2 rounded-xl bg-black/40 border border-white/10 text-white text-sm"
                    />
                    <button
                        type="submit"
                        disabled={awarding || teams.length === 0}
                        className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white font-bold text-sm transition-colors"
                    >
                        {awarding ? 'Awarding...' : 'Award Bonus RTM'}
                    </button>
                </div>

                {bonusAuditLog.length > 0 && (
                    <div className="pt-2 border-t border-white/10 space-y-1.5">
                        <p className="text-xs font-bold text-gray-400 flex items-center gap-1.5">
                            <History size={13} /> Recent RTM Audit History
                        </p>
                        <div className="max-h-36 overflow-y-auto space-y-1 text-xs text-gray-300">
                            {bonusAuditLog.slice(0, 10).map((entry, idx) => (
                                <div key={idx} className="flex flex-wrap justify-between gap-2 bg-black/30 px-3 py-1.5 rounded-lg">
                                    <span>
                                        <strong className="text-white">{entry.operation}</strong> — {entry.reason}
                                        {entry.after?.teamCode ? ` (${entry.after.teamCode}: bonus=${entry.after.adminBonusRtmCards}, avail=${entry.after.remainingRtmCards})` : ''}
                                    </span>
                                    <span className="text-gray-500">{new Date(entry.timestamp).toLocaleString()}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </form>

            {/* Lock Confirmation Modal */}
            {showLockConfirm && (
                <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
                    <div className="bg-auction-surface border border-white/10 rounded-3xl max-w-lg w-full p-6 space-y-4">
                        <h4 className="text-lg font-black text-white flex items-center gap-2">
                            <Lock className="text-amber-400" size={20} /> Confirm Retention Lock
                        </h4>
                        <p className="text-sm text-gray-300">
                            Locking retention makes all retention configuration and team selections <strong>immutable</strong> and converts unused retention slots into RTM cards for each team.
                        </p>
                        <div className="max-h-48 overflow-y-auto bg-black/30 rounded-xl p-3 space-y-1 text-xs text-gray-200">
                            {teams.map(t => {
                                const actual = (t.retainedPlayers || []).length;
                                const unused = Math.max(0, maxRetNum - actual);
                                const totalRtm = Math.max(0, (t.baseRtmCards ?? baseRtmNum) + unused + (t.adminBonusRtmCards || 0) - (t.usedRtmCards || 0));
                                return (
                                    <div key={t.code} className="flex justify-between">
                                        <span>{t.code}: Retained {actual}/{maxRetNum}, Unused {unused}</span>
                                        <strong className="text-emerald-300">{totalRtm} RTM</strong>
                                    </div>
                                );
                            })}
                        </div>
                        <div className="flex justify-end gap-3 pt-2">
                            <button
                                type="button"
                                onClick={() => setShowLockConfirm(false)}
                                disabled={locking}
                                className="px-4 py-2 rounded-xl bg-white/10 text-gray-200 text-sm font-bold"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmLock}
                                disabled={locking}
                                className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-sm font-bold"
                            >
                                {locking ? 'Locking...' : 'Confirm & Lock'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Bonus Confirmation Modal */}
            {showBonusConfirm && (
                <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
                    <div className="bg-auction-surface border border-white/10 rounded-3xl max-w-md w-full p-6 space-y-4">
                        <h4 className="text-lg font-black text-white">Confirm Bonus RTM Award</h4>
                        <p className="text-sm text-gray-300">
                            Award <strong>{bonusAmount}</strong> bonus RTM card(s) to <strong>{bonusTeamCode}</strong>?
                        </p>
                        <p className="text-xs text-gray-400 bg-black/30 p-3 rounded-xl">Reason: {bonusReason}</p>
                        <div className="flex justify-end gap-3">
                            <button
                                type="button"
                                onClick={() => setShowBonusConfirm(false)}
                                disabled={awarding}
                                className="px-4 py-2 rounded-xl bg-white/10 text-gray-200 text-sm font-bold"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleConfirmBonus}
                                disabled={awarding}
                                className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-sm font-bold"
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
