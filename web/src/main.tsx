import { Component, type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';

class Guard extends Component<{ children: ReactNode }, { e?: Error }> {
  override state: { e?: Error } = {};
  static getDerivedStateFromError(e: Error) {
    return { e };
  }
  override render() {
    return this.state.e ? (
      <main className="gate">
        <div className="stack">
          <h1>This screen stopped working</h1>
          <p>Your posts are safe: they are stored by the app, not by this screen. Reload the page to continue.</p>
          <p className="soft small">Technical detail: {this.state.e.message}</p>
          <div>
            <button type="button" className="btn main-btn" onClick={() => location.reload()}>
              Reload the page
            </button>
          </div>
        </div>
      </main>
    ) : (
      this.props.children
    );
  }
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Guard>
      <App />
    </Guard>
  </StrictMode>,
);
