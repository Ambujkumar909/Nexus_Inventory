import { Component, type ErrorInfo, type ReactNode } from 'react';

/** If a screen fails to draw, show a plain message instead of a blank page. Details go to the browser console only. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-sm text-center space-y-4">
          <h1 className="text-lg font-semibold text-slate-800">This page could not be shown</h1>
          <p className="text-sm text-slate-600">Please reload. Your saved work is not affected.</p>
          <button type="button" onClick={() => window.location.reload()} className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold">
            Reload
          </button>
        </div>
      </div>
    );
  }
}
