import React from 'react';
import { Check } from 'lucide-react';
import { cn } from '../lib/utils';
import { TEAM_COLORS } from '../constants/teamColors';
import { getTeamLogo } from '../utils/teamLogos';

const TeamSelector = ({ teams, selectedTeam, onSelect, loading = false, error = '', isAdminMode = false }) => {
    const hasValidArray = Array.isArray(teams);
    const safeTeams = hasValidArray ? teams : [];

    if (loading) {
        return (
            <div className="w-full py-12 flex flex-col items-center justify-center text-slate-500">
                <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin mb-2.5" />
                <p className="text-xs font-semibold">Loading franchises...</p>
            </div>
        );
    }

    if (error || !hasValidArray) {
        return (
            <div className="w-full max-w-xl mx-auto p-4 rounded-2xl bg-red-50 border border-red-200 text-center text-red-700">
                <p className="font-bold text-sm mb-0.5">Unable to load teams</p>
                <p className="text-xs">{error || 'Unexpected response format received from server.'}</p>
            </div>
        );
    }

    if (safeTeams.length === 0) {
        return (
            <div className="w-full max-w-xl mx-auto p-5 rounded-2xl bg-slate-50 border border-dashed border-slate-200 text-center text-slate-500">
                <p className="font-bold text-sm text-slate-800 mb-0.5">No franchises available</p>
                <p className="text-xs">No teams are registered for this season yet.</p>
            </div>
        );
    }

    return (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5 sm:gap-3 w-full">
            {safeTeams.map((team) => {
                const code = String(team.code || team.id || '').toUpperCase();
                const isSelected = String(selectedTeam?.id || selectedTeam?.code || '').toUpperCase() === code;
                const isTaken = Boolean(team.isTaken);
                const disabled = !isAdminMode && isTaken && !team.isMyTeam;
                const accent = TEAM_COLORS[team.id?.toLowerCase()] || '#059669';
                const resolvedLogo = getTeamLogo(code, team.logo);

                return (
                    <button
                        key={code}
                        type="button"
                        disabled={disabled}
                        onClick={() => onSelect(team)}
                        style={isSelected ? { borderColor: accent, boxShadow: `0 0 0 2px ${accent}33` } : undefined}
                        className={cn(
                            'relative flex flex-col items-center text-center p-3 rounded-2xl border transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-emerald-500/40',
                            disabled
                                ? 'bg-slate-100/80 border-slate-200 opacity-65 cursor-not-allowed'
                                : isSelected
                                ? 'bg-emerald-50/70 border-emerald-600 shadow-sm'
                                : 'bg-white border-slate-200 hover:border-slate-400 hover:shadow-sm'
                        )}
                    >
                        {isSelected && (
                            <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center">
                                <Check size={12} strokeWidth={3} aria-hidden="true" />
                            </span>
                        )}

                        <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl bg-slate-50 border border-slate-100 p-1.5 flex items-center justify-center mb-2 shrink-0">
                            {resolvedLogo ? (
                                <img
                                    src={resolvedLogo}
                                    alt={team.name || code}
                                    className="w-full h-full object-contain"
                                />
                            ) : (
                                <span className="text-sm font-black" style={{ color: accent }}>
                                    {code}
                                </span>
                            )}
                        </div>

                        <p className="font-black text-xs sm:text-sm text-slate-900 leading-tight">{code}</p>
                        <p className="text-[10px] sm:text-[11px] font-medium text-slate-500 line-clamp-1 mt-0.5 w-full">
                            {team.name}
                        </p>

                        <div className="mt-2">
                            {team.isMyTeam ? (
                                <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                    Your Team
                                </span>
                            ) : isTaken ? (
                                <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-600 max-w-full truncate">
                                    {team.ownerUsername ? `@${team.ownerUsername}` : 'Taken'}
                                </span>
                            ) : (
                                <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-100">
                                    Available
                                </span>
                            )}
                        </div>
                    </button>
                );
            })}
        </div>
    );
};

export default TeamSelector;
