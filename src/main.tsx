import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './i18n'; // Initialize i18next before rendering the app
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initGlobalErrorListeners } from './services/errorLoggingService';
import './index.css';
import './light-theme-fixes.css';
import './mobile-fixes.css';
import './professional.css';
import './sidebar-fixes.css';
import './design-system.css';
import './alignment-fixes.css';
import { startDomTranslation } from './domTranslate';
import { startAutoTranslation } from './autoTranslate';

initGlobalErrorListeners();
startDomTranslation();
startAutoTranslation();

const rootElement = document.getElementById('root');

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <ErrorBoundary fallbackTitle="Ocorreu um erro ao iniciar o SysEdu">
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
