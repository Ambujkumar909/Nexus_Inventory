import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { SessionProvider } from './state/session';
import { ConfirmProvider } from './ui/Confirm';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { ToastProvider } from './ui/Toast';
// Fonts ship with the app, so the self-hosted build needs no outside servers.
import '@fontsource-variable/geist';
import '@fontsource-variable/space-grotesk';
import './styles/base.css';
import './styles/theme.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Could not find the root element to mount to');

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <ConfirmProvider>
          <SessionProvider>
            <App />
          </SessionProvider>
        </ConfirmProvider>
      </ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
