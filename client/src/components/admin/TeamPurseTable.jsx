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
                            <span className="px-2 py-0.5 rounded-lg bg-admin-navy border border-white/10 text-[11px] font-bold text-admin-green">
                                {code}
                            </span>
                            <span className="font-semibold text-white">{t.name}</span>
                        </div>
                    );
                }
            },
            {
                key: 'remainingPurse',
                label: 'Remaining Purse',
                numeric: true,
                render: (t) => (
                    <span className="font-bold text-white tabular-nums">
                        ₹{toCr(t.remainingPurse)} Cr
                    </span>
                )
            },
            {
                key: 'totalSpent',
                label: 'Total Spent',
                numeric: true,
                render: (t) => (
                    <span className="text-slate-300 tabular-nums">
                        ₹{toCr(t.totalSpent ?? 0)} Cr
                    </span>
                )
            },
            {
                key: 'squadSize',
                label: 'Squad Size',
                numeric: true,
                render: (t) => {
                    const sz = t.squadSize ?? 0;
                    return (
                        <span className={sz >= maxSquad ? 'font-bold text-red-300 tabular-nums' : 'text-slate-200 tabular-nums'}>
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
                        <span className={ov >= maxOverseas ? 'font-bold text-amber-300 tabular-nums' : 'text-slate-300 tabular-nums'}>
                            {ov} / {maxOverseas}
                        </span>
                    );
                }
            },
            {
                key: 'status',
                label: 'Limits',
                render: (t) => {
                    const sz = t.squadSize ?? 0;
                    const ov = t.overseasCount ?? 0;
                    const purse = Number(t.remainingPurse ?? 0);
                    if (sz >= maxSquad) return <StatusBadge label="Squad Full" variant="danger" />;
                    if (ov >= maxOverseas) return <StatusBadge label="Overseas Full" variant="gold" />;
                    if (purse < 2) return <StatusBadge label="Low Purse" variant="gold" />;
                    return <StatusBadge label="Active" variant="green" />;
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
            emptyDescription="Team purse metrics will appear once the season is loaded."
        />
    );
};

export default TeamPurseTable;
