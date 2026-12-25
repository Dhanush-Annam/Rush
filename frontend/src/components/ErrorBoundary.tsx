import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled UI error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'grid',
            placeItems: 'center',
            padding: 24,
            background: 'var(--bg)',
            color: 'var(--text-1)',
          }}
        >
          <div className="panel" style={{ maxWidth: 460, textAlign: 'center', padding: 32 }}>
            <AlertTriangle size={24} strokeWidth={1.5} style={{ color: 'var(--bad)', marginBottom: 12 }} />
            <h1 style={{ margin: '0 0 8px', fontSize: 18 }}>Something went wrong</h1>
            <p className="muted" style={{ margin: '0 0 16px' }}>
              {this.state.error.message || 'An unexpected rendering error occurred.'}
            </p>
            <div className="row" style={{ justifyContent: 'center' }}>
              <button
                className="btn btn-primary"
                onClick={() => {
                  this.setState({ error: null });
                  window.location.assign('/');
                }}
              >
                <RotateCcw size={16} strokeWidth={1.5} />
                Reload Rush
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
