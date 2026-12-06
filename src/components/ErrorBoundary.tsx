import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, WifiOff } from 'lucide-react';
import { isDynamicImportError } from '../lib/lazyWithRetry';
import { reportSystemError } from '../lib/globalErrorHandler';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  compact?: boolean;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public override state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public override componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
    reportSystemError(error, {
      origem: 'sistema',
      modulo: this.props.fallbackTitle || (this.props.compact ? 'Módulo React' : 'Interface Principal'),
      acao: 'Renderização de Componente',
      silent: true,
    });
  }

  private handleReset = () => {
    if (isDynamicImportError(this.state.error) && typeof window !== 'undefined') {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, error: null });
  };

  private handleHardRecover = async () => {
    if (typeof window !== 'undefined') {
      try {
        if ('caches' in window) {
          const names = await window.caches.keys();
          await Promise.all(names.map((n) => window.caches.delete(n)));
        }
      } catch {}
      window.location.reload();
    }
  };

  public override render() {
    if (this.state.hasError) {
      const isModuleError = isDynamicImportError(this.state.error);
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

      return (
        <div
          className={`${
            this.props.compact ? 'p-5 my-3' : 'p-8 my-6'
          } bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded-2xl text-center space-y-4`}
        >
          <div className="w-11 h-11 bg-rose-100 dark:bg-rose-900/50 text-rose-600 dark:text-rose-400 rounded-full flex items-center justify-center mx-auto">
            {isOffline ? <WifiOff className="w-5 h-5" /> : <AlertTriangle className="w-5 h-5" />}
          </div>
          <div>
            <h3 className="text-base font-bold text-rose-900 dark:text-rose-200">
              {isOffline
                ? 'Sem ligação à Internet'
                : this.props.fallbackTitle || 'Ocorreu um erro ao carregar este módulo'}
            </h3>
            <p className="text-xs text-rose-700 dark:text-rose-300 mt-1 max-w-md mx-auto">
              {isOffline
                ? 'Este módulo ainda não estava disponível em cache local. Verifique os dados móveis ou Wi-Fi e tente novamente.'
                : isModuleError
                  ? 'Foi detetada uma atualização do sistema ou uma falha temporária de rede ao descarregar o módulo. Clique abaixo para recarregar.'
                  : 'Ocorreu um problema inesperado ao processar esta visualização. O incidente foi registado e pode tentar novamente.'}
            </p>
            {this.state.error?.message && (
              <p className="text-[10px] text-rose-500 font-mono mt-2 bg-rose-100/50 dark:bg-rose-900/30 p-2 rounded max-w-lg mx-auto truncate">
                {this.state.error.message}
              </p>
            )}
          </div>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={this.handleReset}
              className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl inline-flex items-center gap-2 cursor-pointer transition-all shadow-sm"
            >
              <RefreshCw className="w-3.5 h-3.5" />{' '}
              {isModuleError && !isOffline ? 'Recarregar Aplicação' : 'Tentar Novamente'}
            </button>
            {!this.props.compact && (
              <button
                type="button"
                onClick={this.handleHardRecover}
                className="px-4 py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 font-bold text-xs rounded-xl inline-flex items-center gap-2 cursor-pointer transition-all"
              >
                Limpar Cache e Recarregar
              </button>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export const ModuleErrorBoundary: React.FC<{ title?: string; children: ReactNode }> = ({
  title,
  children,
}) => (
  <ErrorBoundary fallbackTitle={title ? `Erro no módulo "${title}"` : undefined} compact>
    {children}
  </ErrorBoundary>
);
