import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/utils';
import EmptyState from './EmptyState';
import LoadingState from './LoadingState';

const DataTable = ({
    columns = [],
    data = [],
    keyField = '_id',
    searchable = false,
    searchPlaceholder = 'Search records...',
    searchKeys = [],
    headerActions = null,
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
        <div className={cn('bg-white border border-[#E2E8F0] rounded-lg overflow-hidden', className)}>
            {(searchable || headerActions) && (
                <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC]/60 flex flex-wrap items-center justify-between gap-3">
                    {searchable ? (
                        <div className="relative flex-1 min-w-[200px] max-w-sm">
                            <Search
                                size={14}
                                className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B] pointer-events-none"
                            />
                            <input
                                type="text"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                placeholder={searchPlaceholder}
                                className="w-full h-9 pl-9 pr-3 rounded-lg bg-white border border-[#E2E8F0] text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]"
                            />
                        </div>
                    ) : (
                        <div />
                    )}

                    <div className="flex items-center gap-3">
                        {headerActions}
                        <span className="text-xs font-medium text-[#64748B] tabular-nums">
                            {filteredData.length} {filteredData.length === 1 ? 'record' : 'records'}
                        </span>
                    </div>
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
                            <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0]">
                                {columns.map((col) => (
                                    <th
                                        key={col.key || col.label}
                                        className={cn(
                                            'px-4 py-3 text-xs font-medium text-[#64748B] whitespace-nowrap',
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
                        <tbody className="divide-y divide-[#E2E8F0]">
                            {filteredData.map((row, idx) => (
                                <tr
                                    key={row?.[keyField] ?? idx}
                                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                                    className={cn(
                                        'transition-colors hover:bg-[#F8FAFC]',
                                        onRowClick && 'cursor-pointer'
                                    )}
                                >
                                    {columns.map((col) => (
                                        <td
                                            key={col.key || col.label}
                                            className={cn(
                                                'px-4 py-3 text-sm text-[#111827] whitespace-nowrap',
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
