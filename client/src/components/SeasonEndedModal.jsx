import React, { useState } from 'react';
import { Trophy, ArrowRight, Eye, AlertCircle, Sparkles } from 'lucide-react';
import { submitSeasonEndedAction, enterHistoricalSeason } from '../services/api';
import { formatDisplayDate } from '../utils/seasonStatus';

/**
 * First-time Season Ended Popup shown once per user per completed tournament.
 * Persists user choice in MongoDB via POST /api/v2/auth/seasons/:id/ended-prompt.
 */
const SeasonEndedModal = ({
    tournament,
    parentTournament = null,
    nextSeason = null,
    onEnterNewSeason,
    onViewPreviousSeason,
    onClose
}) => {
    const [loadingAction, setLoadingAction] = useState(null);
    const [error, setError] = useState('');

    if (!tournament) return null;

    const handleEnterNewSeason = async () => {
        setError('');
        setLoadingAction('ENTER_NEW_SEASON');
        try {
            const res = await submitSeasonEndedAction(tournament._id, 'ENTER_NEW_SEASON');
            onEnterNewSeason?.(res);
        } catch (err) {
            setError(err.response?.data?.message || 'The next season is not available yet.');
        } finally {
            setLoadingAction(null);
        }
    };

    const handleViewPreviousSeason = async () => {
        setError('');
        setLoadingAction('VIEW_PREVIOUS_SEASON');
        try {
            const promptRes = await submitSeasonEndedAction(tournament._id, 'VIEW_PREVIOUS_SEASON');
            const histRes = await enterHistoricalSeason(tournament._id);
            onViewPreviousSeason?.(promptRes, histRes);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to open historical season view.');
        } finally {
            setLoadingAction(null);
        }
    };

    return (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
            <div className="bg-gradient-to-br from-slate-900 to-slate-950 border border-white/15 rounded-3xl max-w-lg w-full p-7 text-white shadow-2xl relative overflow-hidden">
                <div className="text-center mb-6">
                    <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-600 shadow-lg shadow-amber-500/25 mb-4">
                        <Trophy size={32} className="text-white" />
                    </div>
                    <h2 className="text-3xl font-black tracking-tight text-white">Season Ended!</h2>
                    <p className="text-sm text-gray-400 mt-1">
                        Official Closure Notice
                    </p>
                </div>

                <div className="bg-white/5 border border-white/10 rounded-2xl p-4 mb-5 space-y-1.5 text-sm">
                    <div className="flex justify-between">
                        <span className="text-gray-400">Tournament</span>
                        <span className="font-bold text-white">{parentTournament?.name || tournament.parentTournamentName || tournament.name}</span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-gray-400">Season</span>
                        <span className="font-bold text-amber-300">
                            {tournament.seasonName || `Season ${tournament.seasonNumber || tournament.season || 1}`}
                        </span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-gray-400">Edition</span>
                        <span className="font-bold text-white">Season {tournament.seasonNumber || tournament.season || 1}</span>
                    </div>
                    {tournament.endedAt && (
                        <div className="flex justify-between">
                            <span className="text-gray-400">Ended On</span>
                            <span className="font-semibold text-gray-300">{formatDisplayDate(tournament.endedAt)}</span>
                        </div>
                    )}
                </div>

                <p className="text-sm text-gray-300 text-center leading-relaxed mb-6">
                    {tournament.seasonName || `Season ${tournament.seasonNumber || tournament.season || 1}`} has officially ended. Historical squads, auction results, player points, and leaderboard standings remain permanently preserved in read-only mode.
                </p>

                {error && (
                    <div className="mb-4 p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs font-bold flex items-center gap-2">
                        <AlertCircle size={16} className="shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                <div className="space-y-3">
                    <button
                        type="button"
                        onClick={handleEnterNewSeason}
                        disabled={Boolean(loadingAction)}
                        className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50 text-white font-bold flex items-center justify-between shadow-lg shadow-blue-900/30 transition-all"
                    >
                        <span className="flex items-center gap-2.5">
                            <Sparkles size={18} />
                            <span>
                                Enter New Season
                                {nextSeason ? ` (Season ${nextSeason.seasonNumber || nextSeason.season}: ${nextSeason.seasonName || nextSeason.name})` : ''}
                            </span>
                        </span>
                        <ArrowRight size={18} />
                    </button>

                    <button
                        type="button"
                        onClick={handleViewPreviousSeason}
                        disabled={Boolean(loadingAction)}
                        className="w-full py-3.5 px-5 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 disabled:opacity-50 text-white font-bold flex items-center justify-between transition-all"
                    >
                        <span className="flex items-center gap-2.5">
                            <Eye size={18} />
                            <span>View Previous Season (Read-Only History)</span>
                        </span>
                        <ArrowRight size={18} />
                    </button>
                </div>

                {onClose && error && (
                    <button
                        type="button"
                        onClick={onClose}
                        className="w-full mt-4 py-2 text-xs font-bold text-gray-400 hover:text-white transition-colors"
                    >
                        Back to Season Selector
                    </button>
                )}
            </div>
        </div>
    );
};

export default SeasonEndedModal;
