import React from 'react';

class ErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, error: null, errorInfo: null, retryNonce: 0 };
    }

    static getDerivedStateFromError(error) {
        return { hasError: true, error };
    }

    componentDidCatch(error, errorInfo) {
        this.setState({ error, errorInfo });
        console.error('Uncaught route/render error:', error, errorInfo);
    }

    componentDidUpdate(prevProps) {
        if (this.state.hasError && this.props.resetKey !== prevProps.resetKey) {
            this.setState({ hasError: false, error: null, errorInfo: null });
        }
    }

    handleRetry = () => {
        this.setState((prev) => ({
            hasError: false,
            error: null,
            errorInfo: null,
            retryNonce: prev.retryNonce + 1
        }));
    };

    render() {
        if (this.state.hasError) {
            return (
                <div className="min-h-[50vh] flex items-center justify-center p-6">
                    <div className="max-w-md w-full bg-white border border-red-200 rounded-2xl shadow-sm p-6 text-center">
                        <h2 className="text-lg font-bold text-gray-900">Unable to load this view</h2>
                        <p className="text-sm text-gray-600 mt-1.5">
                            A temporary network glitch or updated deployment prevented this screen from loading.
                        </p>
                        <div className="mt-5 flex items-center justify-center gap-3">
                            <button
                                type="button"
                                onClick={this.handleRetry}
                                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
                            >
                                Retry
                            </button>
                            <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="px-4 py-2 rounded-xl border border-gray-200 hover:bg-gray-50 text-gray-700 text-sm font-semibold transition-colors"
                            >
                                Reload App
                            </button>
                        </div>
                        {this.state.error && (
                            <details className="mt-4 text-left text-xs text-gray-500 bg-gray-50 rounded-lg p-2.5 overflow-auto max-h-32">
                                <summary className="cursor-pointer font-medium text-gray-600">Details</summary>
                                <pre className="mt-1 whitespace-pre-wrap">{String(this.state.error)}</pre>
                            </details>
                        )}
                    </div>
                </div>
            );
        }

        return (
            <React.Fragment key={this.state.retryNonce}>
                {this.props.children}
            </React.Fragment>
        );
    }
}

export default ErrorBoundary;
