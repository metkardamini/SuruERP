import { Component, type ErrorInfo, type ReactNode } from 'react';
import { api } from '../lib/api';

/** If a screen crashes, show a plain message instead of a blank page, and report it to the server log. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    void api('/client-errors', { method: 'POST', body: { page: window.location.pathname, message: error.message, stack: `${error.stack ?? ''}\n${info.componentStack ?? ''}`, version: import.meta.env.VITE_APP_VERSION } }).catch(() => undefined);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="content-wrap" role="alert" style={{ maxWidth: 520, margin: '12vh auto', textAlign: 'center' }}>
        <h2 style={{ marginBottom: 8 }}>This screen stopped working</h2>
        <p style={{ marginBottom: 18 }}>Anything you saved is safe. Details you had typed but not saved may need entering again.</p>
        <button className="btn dark" onClick={() => window.location.reload()}>Reload this screen</button>{' '}
        <button className="btn" onClick={() => window.location.assign('/')}>Go to Home</button>
      </div>
    );
  }
}
