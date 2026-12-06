/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modal de Token Pessoal de Acesso Mobile (SysEdu)
 * Permite gerar, renovar, copiar, visualizar por QR Code e revogar o token
 * individual que autentica o utilizador no aplicativo mobile com todos os seus dados.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  KeyRound,
  Smartphone,
  Copy,
  Check,
  RefreshCw,
  ShieldCheck,
  Trash2,
  AlertTriangle,
  QrCode,
  Loader2,
} from 'lucide-react';
import { auth } from '../lib/firebase';
import { fetchWithRetry } from '../lib/resilientFetch';
import { generateQrDataUrl } from '../utils/qrCodeHelper';
import { reportSystemError } from '../lib/globalErrorHandler';
import type { UserAccessTokenInfo } from '../types';

interface MobileAccessTokenModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetUser?: {
    id: string;
    nome: string;
    email: string;
    role?: string;
    tenantId?: string;
    escolaId?: string | null;
    tokenHint?: string | null;
    tokenActive?: boolean;
  } | null;
  onNotify?: (msg: string, type?: 'sucesso' | 'erro' | 'info' | 'config' | 'cadastro') => void;
  onTokenChanged?: (info: { userId?: string; tokenHint: string | null; tokenActive: boolean }) => void;
}

function getCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : '';
}

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const csrf = getCookie('sysedu_csrf_token') || (typeof localStorage !== 'undefined' ? localStorage.getItem('sysedu_csrf_token') || '' : '');
  const sess = getCookie('sysedu_session_id') || (typeof localStorage !== 'undefined' ? localStorage.getItem('sysedu_session_id') || '' : '');
  if (csrf) headers['x-csrf-token'] = csrf;
  if (sess) headers['x-session-id'] = sess;
  if (auth.currentUser) {
    const idToken = await auth.currentUser.getIdToken().catch(() => '');
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
  }
  return headers;
}

export const MobileAccessTokenModal: React.FC<MobileAccessTokenModalProps> = ({
  isOpen,
  onClose,
  targetUser,
  onNotify,
  onTokenChanged,
}) => {
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [activeRecord, setActiveRecord] = useState<UserAccessTokenInfo | null>(null);
  const [generatedToken, setGeneratedToken] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const isAdminTargetMode = Boolean(targetUser && targetUser.id);

  const loadCurrentTokenMeta = useCallback(async () => {
    if (!isOpen) return;
    setErrorMsg('');
    if (isAdminTargetMode && targetUser) {
      setActiveRecord(
        targetUser.tokenActive && targetUser.tokenHint
          ? ({
              id: targetUser.id,
              user_id: targetUser.id,
              user_email: targetUser.email,
              user_nome: targetUser.nome,
              tenant_id: targetUser.tenantId || '',
              role: targetUser.role || 'utilizador',
              token_prefix: 'syse_',
              token_hint: targetUser.tokenHint,
              scopes: [],
              ativo: true,
              revoked: false,
              expires_at: null,
              created_by: '',
              created_at: '',
              updated_at: '',
            } as UserAccessTokenInfo)
          : null
      );
      return;
    }

    setLoading(true);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetchWithRetry('/api/mobile/tokens/me', {
        method: 'GET',
        headers,
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setActiveRecord(data.activeToken || null);
      } else {
        setErrorMsg(data.error || 'Não foi possível consultar o estado do token mobile.');
      }
    } catch (err) {
      const normalized = reportSystemError(err, {
        origem: 'api',
        modulo: 'Token Mobile',
        acao: 'Consultar Token',
        silent: true,
      });
      setErrorMsg(normalized.userMessage);
    } finally {
      setLoading(false);
    }
  }, [isOpen, isAdminTargetMode, targetUser]);

  useEffect(() => {
    if (!isOpen) {
      setGeneratedToken('');
      setQrDataUrl('');
      setCopied(false);
      setErrorMsg('');
      return;
    }
    void loadCurrentTokenMeta();
  }, [isOpen, loadCurrentTokenMeta]);

  useEffect(() => {
    if (!generatedToken) {
      setQrDataUrl('');
      return;
    }
    const payload = JSON.stringify({
      type: 'SYSEDU_MOBILE_AUTH',
      token: generatedToken,
      apiBaseUrl: typeof window !== 'undefined' ? window.location.origin : '',
    });
    void generateQrDataUrl(payload).then((url) => setQrDataUrl(url));
  }, [generatedToken]);

  const handleGenerateToken = async () => {
    setGenerating(true);
    setErrorMsg('');
    try {
      const headers = await buildAuthHeaders();
      const url = isAdminTargetMode && targetUser
        ? `/api/mobile/tokens/users/${encodeURIComponent(targetUser.id)}/generate`
        : '/api/mobile/tokens/me/generate';
      const body = isAdminTargetMode && targetUser
        ? {
            email: targetUser.email,
            nome: targetUser.nome,
            role: targetUser.role,
            tenantId: targetUser.tenantId,
            escolaId: targetUser.escolaId,
          }
        : { replaceExisting: true };

      const res = await fetchWithRetry(url, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Erro ao gerar token mobile.');
      }

      setGeneratedToken(data.token);
      setActiveRecord(data.record || null);
      onTokenChanged?.({
        userId: targetUser?.id,
        tokenHint: data.tokenHint || data.record?.token_hint || null,
        tokenActive: true,
      });
      onNotify?.('Token pessoal de acesso mobile gerado com sucesso!', 'sucesso');
    } catch (err) {
      const normalized = reportSystemError(err, {
        origem: 'api',
        modulo: 'Token Mobile',
        acao: 'Gerar Token',
        silent: true,
      });
      setErrorMsg(normalized.userMessage);
      onNotify?.(normalized.userMessage, 'erro');
    } finally {
      setGenerating(false);
    }
  };

  const handleRevokeToken = async () => {
    setRevoking(true);
    setErrorMsg('');
    try {
      const headers = await buildAuthHeaders();
      const res = await fetchWithRetry('/api/mobile/tokens/me', {
        method: 'DELETE',
        headers,
        credentials: 'include',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Falha ao revogar token mobile.');
      }
      setGeneratedToken('');
      setQrDataUrl('');
      setActiveRecord(null);
      onTokenChanged?.({ userId: targetUser?.id, tokenHint: null, tokenActive: false });
      onNotify?.('Token de acesso mobile revogado.', 'info');
    } catch (err) {
      const normalized = reportSystemError(err, {
        origem: 'api',
        modulo: 'Token Mobile',
        acao: 'Revogar Token',
        silent: true,
      });
      setErrorMsg(normalized.userMessage);
    } finally {
      setRevoking(false);
    }
  };

  const handleCopyToken = async () => {
    if (!generatedToken) return;
    try {
      await navigator.clipboard.writeText(generatedToken);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
      onNotify?.('Token copiado para a área de transferência.', 'sucesso');
    } catch {
      onNotify?.('Não foi possível copiar automaticamente. Selecione e copie o token manualmente.', 'info');
    }
  };

  if (!isOpen) return null;

  const modalContent = (
    <div className="fixed inset-0 z-[999980] flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs animate-fadeIn">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl max-w-lg w-full overflow-hidden">
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 flex items-center justify-center border border-indigo-100 dark:border-indigo-800">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 dark:text-white text-base">
                Token de Acesso Mobile
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {targetUser ? `${targetUser.nome} (${targetUser.email})` : 'Autenticação direta no aplicativo mobile'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
            aria-label="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-100 dark:border-indigo-900/60 text-xs text-indigo-900 dark:text-indigo-200 space-y-1.5">
            <p className="font-bold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              Acesso Completo Sincronizado no Mobile
            </p>
            <p className="text-[11px] text-indigo-700 dark:text-indigo-300 leading-relaxed">
              Ao iniciar sessão no aplicativo mobile com este token, o utilizador obtém acesso seguro aos seus dados reais: escolas, dashboard, docentes, turmas, tipo de instituição, configurações da conta e notificações.
            </p>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {loading ? (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
              <span>A verificar estado do token...</span>
            </div>
          ) : (
            <>
              <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Estado Atual</span>
                  {activeRecord?.ativo && !activeRecord?.revoked ? (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      Token Ativo ({activeRecord.token_hint})
                    </span>
                  ) : (
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                      Sem Token Gerado
                    </span>
                  )}
                </div>
                {activeRecord?.last_used_at && (
                  <p className="text-[11px] text-slate-500">
                    Última utilização mobile: {new Date(activeRecord.last_used_at).toLocaleString('pt-PT')}
                  </p>
                )}
              </div>

              {generatedToken && (
                <div className="p-4 rounded-2xl border-2 border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <KeyRound className="w-4 h-4" /> Token Gerado (copie agora)
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyToken}
                      className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition"
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-900 text-emerald-300 font-mono text-[11px] break-all select-all">
                    {generatedToken}
                  </div>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300 font-medium">
                    Por segurança, este token completo só é exibido uma única vez. Se precisar novamente, gere um novo token.
                  </p>

                  {qrDataUrl && (
                    <div className="pt-2 flex flex-col items-center gap-1.5 border-t border-emerald-200/70 dark:border-emerald-800/50">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                        <QrCode className="w-3.5 h-3.5" /> Scan direto no Aplicativo Mobile
                      </span>
                      <img src={qrDataUrl} alt="QR Code do Token Mobile" className="w-36 h-36 rounded-xl bg-white p-1.5 border border-slate-200 shadow-xs" />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap">
          {!isAdminTargetMode && activeRecord?.ativo && !activeRecord?.revoked ? (
            <button
              type="button"
              onClick={handleRevokeToken}
              disabled={revoking || generating}
              className="px-3.5 py-2 rounded-xl border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" /> {revoking ? 'Revogando...' : 'Revogar Token'}
            </button>
          ) : (
            <span className="text-[11px] text-slate-400">Endpoint: /api/mobile/auth/token-login</span>
          )}

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold cursor-pointer"
            >
              Fechar
            </button>
            <button
              type="button"
              onClick={handleGenerateToken}
              disabled={generating || revoking}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
              {generating ? 'A gerar...' : activeRecord?.ativo ? 'Gerar Novo Token' : 'Gerar Token Mobile'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
