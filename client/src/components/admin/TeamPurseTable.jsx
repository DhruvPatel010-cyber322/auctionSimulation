import React, { useMemo } from 'react';
import DataTable from './DataTable';
import StatusBadge from './StatusBadge';
import { toCr } from '../../utils/formatCurrency';

const TeamPurseTable = ({
    teams = [],
    maxSquad = 25,
    maxOverseas = 8,
    loading = false
}) => {
    const columns = useMemo(
        () => [
            {
                key: 'name',
                label: 'Franchise',
                render: (t) => {
                    const code = String(t.code || t.id || '').toUpperCase();
                    return (
                        <div className="flex items-center gap-2.5">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-xs font-semibold text-[#111827]">
                                {code}
                            </span>
                            <span className="font-medium text-[#111827]">{t.name}</span>
                        </div>
                    );
                }
            },
            {
                key: 'remainingPurse',
                label: 'Purse Left',
                numeric: true,
                render: (t) => (
                    <span className="font-semibold text-[#059669] tabular-nums">
                        ₹{toCr(t.remainingPurse)} Cr
                    </span>
                )
            },
            {
                key: 'totalSpent',
                label: 'Spent',
                numeric: true,
                render: (t) => (
                    <span className="text-[#64748B] tabular-nums">
                        ₹{toCr(t.totalSpent ?? 0)} Cr
                    </span>
                )
            },
            {
                key: 'squadSize',
                label: 'Squad',
                numeric: true,
                render: (t) => {
                    const sz = t.squadSize ?? 0;
                    return (
                        <span className={sz >= maxSquad ? 'font-semibold text-[#DC2626] tabular-nums' : 'text-[#111827] tabular-nums'}>
                            {sz} / {maxSquad}
                        </span>
                    );
                }
            },
            {
                key: 'overseasCount',
                label: 'Overseas',
                numeric: true,
                render: (t) => {
                    const ov = t.overseasCount ?? 0;
                    return (
                        <span className={ov >= maxOverseas ? 'font-semibold text-[#D97706] tabular-nums' : 'text-[#64748B] tabular-nums'}>
                            {ov} / {maxOverseas}
                        </span>
                    );
                }
            },
            {
                key: 'remainingRtmCards',
                label: 'RTM Left',
                numeric: true,
                render: (t) => (
                    <span className="text-[#111827] font-medium tabular-nums">
                        {t.remainingRtmCards != null ? t.remainingRtmCards : '—'}
                    </span>
                )
            },
            {
                key: 'status',
                label: 'Status',
                render: (t) => {
                    const sz = t.squadSize ?? 0;
                    const ov = t.overseasCount ?? 0;
                    const purse = Number(t.remainingPurse ?? 0);
                    if (sz >= maxSquad) return <StatusBadge label="Squad Full" variant="danger" />;
                    if (ov >= maxOverseas) return <StatusBadge label="Overseas Full" variant="gold" />;
                    if (purse < 2) return <StatusBadge label="Low Purse" variant="gold" />;
                    return <StatusBadge label="Eligible" variant="green" />;
                }
            }
        ],
        [maxSquad, maxOverseas]
    );

    return (
        <DataTable
            columns={columns}
            data={teams}
            keyField="code"
            loading={loading}
            emptyTitle="No teams loaded"
            emptyDescription="Team purse metrics will appear once the season loads."
        />
    );
};

export default TeamPurseTable;
