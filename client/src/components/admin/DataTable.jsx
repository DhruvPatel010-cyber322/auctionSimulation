import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/utils';
import EmptyState from './EmptyState';
import LoadingState from './LoadingState';

/**
 * Reusable dark-surface data table with search filtering, tabular numbers, and responsive scroll.
 */
const DataTable = ({
    columns = [],
    data = [],
    keyField = '_id',
    searchable = false,
    searchPlaceholder = 'Search records...',
    searchKeys = [],
    loading = false,
    emptyTitle = 'No data available',
    emptyDescription = 'No matching records were found.',
    onRowClick = null,
    className = ''
}) => {
    const [query, setQuery] = useState('');

    const filteredData = useMemo(() => {
        if (!searchable || !query.trim()) return data;
        const q = query.trim().toLowerCase();
        return data.filter((row) => {
            const keys = searchKeys.length > 0 ? searchKeys : columns.map((c) => c.key).filter(Boolean);
            return keys.some((k) => {
                const val = row?.[k];
                return val !== null && val !== undefined && String(val).toLowerCase().includes(q);
            });
        });
    }, [data, searchable, query, searchKeys, columns]);

    return (
        <div className={cn('bg-admin-card border border-white/[0.08] rounded-2xl overflow-hidden', className)}>
            {searchable && (
                <div className="p-4 border-b border-white/[0.06] bg-admin-navy-light/50 flex items-center justify-between gap-3">
                    <div className="relative flex-1 max-w-sm">
                        <Search
                            size={15}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                        <input
                            type="text"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder={searchPlaceholder}
                            className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-admin-navy border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-admin-green/60"
                        />
                    </div>
                    <span className="text-[11px] font-medium text-slate-400 tabular-nums">
                        {filteredData.length} {filteredData.length === 1 ? 'record' : 'records'}
                    </span>
                </div>
            )}

            {loading ? (
                <LoadingState />
            ) : filteredData.length === 0 ? (
                <div className="p-4">
                    <EmptyState title={emptyTitle} description={emptyDescription} className="border-0 bg-transparent" />
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                        <thead>
                            <tr className="bg-admin-navy-light/70 border-b border-white/[0.07]">
                                {columns.map((col) => (
                                    <th
                                        key={col.key || col.label}
                                        className={cn(
                                            'px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap',
                                            col.align === 'right' && 'text-right',
                                            col.align === 'center' && 'text-center',
                                            col.headerClassName
                                        )}
                                    >
                                        {col.label}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.06]">
                            {filteredData.map((row, idx) => (
                                <tr
                                    key={row?.[keyField] ?? idx}
                                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                                    className={cn(
                                        'transition-colors hover:bg-white/[0.03]',
                                        onRowClick && 'cursor-pointer'
                                    )}
                                >
                                    {columns.map((col) => (
                                        <td
                                            key={col.key || col.label}
                                            className={cn(
                                                'px-4 py-3 text-sm text-slate-200 whitespace-nowrap',
                                                col.numeric && 'tabular-nums',
                                                col.align === 'right' && 'text-right',
                                                col.align === 'center' && 'text-center',
                                                col.cellClassName
                                            )}
                                        >
                                            {col.render ? col.render(row) : row?.[col.key] ?? '—'}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
};

export default DataTable;
