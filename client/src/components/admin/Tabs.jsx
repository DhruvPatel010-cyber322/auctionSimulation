import React from 'react';
import { cn } from '../../lib/utils';

const Tabs = ({ tabs = [], activeTab, onChange, className = '' }) => {
    return (
        <div
            className={cn(
                'flex items-center gap-1 border-b border-[#E2E8F0] overflow-x-auto overflow-y-hidden',
                className
            )}
            role="tablist"
        >
            {tabs.map((tab) => {
                const isActive = tab.id === activeTab;
                return (
                    <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => onChange(tab.id)}
                        className={cn(
                            'px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors inline-flex items-center gap-2',
                            isActive
                                ? 'border-[#059669] text-[#059669]'
                                : 'border-transparent text-[#64748B] hover:text-[#111827] hover:border-slate-300'
                        )}
                    >
                        <span>{tab.label}</span>
                        {tab.count !== undefined && (
                            <span
                                className={cn(
                                    'px-1.5 py-0.5 rounded-full text-[11px] font-medium tabular-nums',
                                    isActive
                                        ? 'bg-emerald-50 text-[#059669]'
                                        : 'bg-slate-100 text-[#64748B]'
                                )}
                            >
                                {tab.count}
                            </span>
                        )}
                    </button>
                );
            })}
        </div>
    );
};

export default Tabs;
