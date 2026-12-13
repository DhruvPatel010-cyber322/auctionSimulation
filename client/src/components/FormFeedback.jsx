import React from 'react';
import { AlertCircle, RefreshCw, X } from 'lucide-react';
import { cn } from '../lib/utils';

export const InlineFieldError = ({ message, id = undefined, className = '' }) => {
    if (!message) return null;
    return (
        <p
            id={id}
            role="alert"
            aria-live="polite"
            className={cn('mt-1 text-xs font-medium text-red-600 flex items-center gap-1.5', className)}
        >
            <AlertCircle size={13} className="shrink-0" aria-hidden="true" />
            <span>{message}</span>
        </p>
    );
};

export const PageErrorState = ({
    title = 'Unable to load this section',
    message = 'Please check your connection and try again.',
    onRetry = null,
    retrying = false,
    onDismiss = null,
    action = null,
    className = ''
}) => {
    if (!message) return null;
    return (
        <div
            role="alert"
            aria-live="assertive"
            className={cn(
                'rounded-2xl border border-red-200 bg-red-50/90 p-5 text-red-900 shadow-sm',
                className
            )}
        >
            <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                    <AlertCircle size={18} aria-hidden="true" />
                </div>
                <div className="flex-1 min-w-0">
                    <h3 className="text-sm font-bold text-red-950">{title}</h3>
                    <p className="mt-1 text-xs sm:text-sm text-red-800 leading-relaxed">{message}</p>
                    {(onRetry || action) && (
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                            {onRetry && (
                                <button
                                    type="button"
                                    onClick={onRetry}
                                    disabled={retrying}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors disabled:opacity-60"
                                >
                                    <RefreshCw size={13} className={retrying ? 'animate-spin' : ''} aria-hidden="true" />
                                    {retrying ? 'Retrying...' : 'Retry'}
                                </button>
                            )}
                            {action}
                        </div>
                    )}
                </div>
                {onDismiss && (
                    <button
                        type="button"
                        onClick={onDismiss}
                        aria-label="Dismiss error"
                        className="p-1 rounded-lg text-red-500 hover:bg-red-100 transition-colors"
                    >
                        <X size={16} />
                    </button>
                )}
            </div>
        </div>
    );
};
