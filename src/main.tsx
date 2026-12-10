import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Missing #root application element.');
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const registerOfflineCache = () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .catch((error: unknown) => console.warn('[MYFC] Service worker registration failed:', error));
    void navigator.storage?.persist?.().catch(() => false);
  };

  if (document.readyState === 'complete') {
    registerOfflineCache();
  } else {
    window.addEventListener('load', registerOfflineCache, { once: true });
  }
}
