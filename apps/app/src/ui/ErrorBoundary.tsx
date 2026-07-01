import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportError } from "../boot/sentry.ts";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Last-resort crash screen. The OSMD interop pokes at untyped internals and
 * library/OMR MusicXML is untrusted input — a render-time throw without a
 * boundary is a permanent white screen on a phone. Mounted around the whole app
 * (main.tsx) and keyed per section in App.tsx so backing out clears the crash.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    reportError(error, { componentStack: info.componentStack ?? undefined });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="panel" role="alert" style={{ margin: 16 }}>
        <strong>Something went wrong</strong>
        <p className="hint" style={{ overflowWrap: "anywhere" }}>
          {this.state.error.message || String(this.state.error)}
        </p>
        <button className="primary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
