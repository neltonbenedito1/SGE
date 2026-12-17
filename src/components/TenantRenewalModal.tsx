/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  Lock,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { collection, getDocs, limit, query } from '../lib/db';
import { db } from '../lib/db';
import { auth } from '../lib/session';
import { formatSystemCurrency, useSystemCurrency } from '../lib/currency';
import { getCurrencyInfo } from '../lib/currency';
import { getSubscriptionExpiryDateString } from '../lib/subscriptionUtils';
import { redirectToStripeCheckout } from '../lib/stripe-client';
import type { Plano, Tenant } from '../types';

export interface TenantRenewalModalProps {
  tenant: Tenant;
  userEmail: string;
  userName?: string;
  userId?: string;
  plans?: Plano[];
  /** When true, represents the post-login prompt showing "Renovar" and "Avançar para a conta" */
  isLoginGate?: boolean;
  onProceedToAccount?: () => void;
  onClose?: () => void;
  onRenewalRequested?: (message: string) => void;
}

export function TenantRenewalModal({
  tenant,
  userEmail,
  userName,
  userId,
  plans: externalPlans,
  isLoginGate = false,
  onProceedToAccount,
  onClose,
  onRenewalRequested,
}: TenantRenewalModalProps) {
  const systemCurrency = useSystemCurrency();
  const currencyInfo = getCurrencyInfo(systemCurrency);
  const expiryDate = getSubscriptionExpiryDateString(tenant);

  const [plans, setPlans] = useState<Plano[]>(externalPlans || []);
  const [selectedPlanId, setSelectedPlanId] = useState<string>(tenant.plano_id || 'plano-basico');
  const [showRenewalPanel, setShowRenewalPanel] = useState<boolean>(!isLoginGate);
  const [months, setMonths] = useState<number>(1);
  const [paymentMethod, setPaymentMethod] = useState<'transferencia' | 'mpesa' | 'deposito'>('transferencia');
  const [reference, setReference] = useState<string>('');
  const [submittingStripe, setSubmittingStripe] = useState<boolean>(false);
  const [submittingManual, setSubmittingManual] = useState<boolean>(false);
  const [feedbackError, setFeedbackError] = useState<string>('');
  const [feedbackSuccess, setFeedbackSuccess] = useState<string>('');

  useEffect(() => {
    if (externalPlans && externalPlans.length > 0) {
      setPlans(externalPlans);
      return;
    }
    let mounted = true;
    getDocs(query(collection(db, 'planos'), limit(30)))
      .then((snap) => {
        if (!mounted) return;
        const list: Plano[] = [];
        snap.forEach((d) => list.push({ ...(d.data() as Plano), id: d.id }));
        if (list.length > 0) {
          setPlans(list);
          if (!list.some((p) => p.id === selectedPlanId)) {
            setSelectedPlanId(list[0].id);
          }
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [externalPlans]);

  const activePlan =
    plans.find((p) => p.id === selectedPlanId) ||
    plans.find((p) => p.id === tenant.plano_id) ||
    plans[0];

  const monthlyPrice = Number(activePlan?.preco || 0);
  const totalAmount = monthlyPrice * months;

  const handleStripeRenewal = async () => {
    setFeedbackError('');
    setFeedbackSuccess('');
    setSubmittingStripe(true);
    try {
      const rawPlanId = activePlan?.id || selectedPlanId || 'plano-basico';
      const officialPlans = new Set(['plano-basico', 'plano-pro', 'plano-enterprise', 'plano-plus']);
      const targetPlanId = officialPlans.has(rawPlanId) ? rawPlanId : 'plano-basico';
      const stripeCurr = currencyInfo.stripeSupported ? systemCurrency.toLowerCase() : 'usd';
      const res = await redirectToStripeCheckout({
        userId,
        userEmail,
        userName,
        planId: targetPlanId,
        schoolId: tenant.id,
        currency: stripeCurr,
        mode: 'subscription',
      });
      if (!res.success && res.error) {
        setFeedbackError(res.error);
      }
    } catch (err: any) {
      setFeedbackError(err?.message || 'Falha ao iniciar o pagamento de renovação via Stripe.');
    } finally {
      setSubmittingStripe(false);
    }
  };

  const handleManualRenewalRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedbackError('');
    setFeedbackSuccess('');
    setSubmittingManual(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      try {
        if (auth.currentUser) {
          const token = await auth.currentUser.getIdToken();
          if (token) headers['Authorization'] = `Bearer ${token}`;
        }
      } catch {
        // fallback to session cookie
      }

      const res = await fetch('/api/tenants/renewal-request', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          planId: activePlan?.id || selectedPlanId,
          months,
          metodo_pagamento: paymentMethod,
          referencia: reference.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Não foi possível registar o pedido de renovação.');
      }
      const msg =
        data.message ||
        'Pedido de renovação registado e enviado ao Administrador Geral para activação.';
      setFeedbackSuccess(msg);
      onRenewalRequested?.(msg);
    } catch (err: any) {
      setFeedbackError(err?.message || 'Erro ao submeter pedido de renovação.');
    } finally {
      setSubmittingManual(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[9990] bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100 rounded-3xl shadow-2xl max-w-xl w-full overflow-hidden my-auto">
        {/* Header */}
        <div className="bg-rose-600/10 dark:bg-rose-950/50 border-b border-rose-500/20 px-6 py-5 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-lg shadow-rose-600/25">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-rose-600 dark:text-rose-400">
                <AlertTriangle className="w-3 h-3" />
                Subscrição Expirada
              </span>
              <h2 className="text-lg font-black tracking-tight mt-0.5">
                A conta da instituição expirou
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                A instituição <strong className="font-bold">{tenant.nome}</strong> atingiu o limite da sua data de renovação
                {expiryDate ? ` (${expiryDate})` : ''}. Enquanto a conta estiver expirada, todas as operações de gravação,
                eliminação e solicitação de assistência encontram-se bloqueadas para todos os utilizadores e unidades.
              </p>
            </div>
          </div>
          {onClose && !isLoginGate && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-200/40 dark:hover:bg-slate-800 transition cursor-pointer"
              title="Fechar"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          {/* Institution Status Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 text-xs">
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Instituição</span>
              <span className="font-bold flex items-center gap-1.5 mt-0.5 truncate">
                <Building2 className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                <span className="truncate">{tenant.nome}</span>
              </span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Data de Expiração</span>
              <span className="font-bold text-rose-600 dark:text-rose-400 mt-0.5 block">
                {expiryDate || 'Expirada'}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-bold uppercase text-slate-400 block">Modo de Acesso</span>
              <span className="font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1 mt-0.5">
                <Lock className="w-3 h-3" />
                Somente Leitura
              </span>
            </div>
          </div>

          {!showRenewalPanel ? (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
                Pode iniciar a renovação imediata do plano institucional ou avançar para a conta em modo de leitura para consultar registos existentes.
              </div>

              <div className="flex flex-col sm:flex-row gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setShowRenewalPanel(true)}
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs py-3 px-4 rounded-xl shadow-lg shadow-indigo-600/25 transition flex items-center justify-center gap-2 cursor-pointer"
                >
                  <CreditCard className="w-4 h-4" />
                  Renovar
                </button>
                {onProceedToAccount && (
                  <button
                    type="button"
                    onClick={onProceedToAccount}
                    className="flex-1 bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs py-3 px-4 rounded-xl border border-slate-700 transition flex items-center justify-center gap-2 cursor-pointer"
                  >
                    Avançar para a conta
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {feedbackError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs font-semibold">
                  {feedbackError}
                </div>
              )}

              {feedbackSuccess && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{feedbackSuccess}</span>
                </div>
              )}

              {/* Plan Selection */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Plano a Renovar
                  </label>
                  <select
                    value={selectedPlanId}
                    onChange={(e) => setSelectedPlanId(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {plans.length > 0 ? (
                      plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.nome} — {formatSystemCurrency(p.preco)}/mês
                        </option>
                      ))
                    ) : (
                      <option value={selectedPlanId}>{selectedPlanId}</option>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Período de Renovação
                  </label>
                  <select
                    value={months}
                    onChange={(e) => setMonths(Number(e.target.value) || 1)}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value={1}>1 Mês</option>
                    <option value={3}>3 Meses (Trimestral)</option>
                    <option value={6}>6 Meses (Semestral)</option>
                    <option value={12}>12 Meses (Anual)</option>
                  </select>
                </div>
              </div>

              {/* Online Checkout */}
              <div className="p-4 rounded-2xl bg-indigo-500/5 border border-indigo-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold">Renovação Imediata Online (Stripe)</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {monthlyPrice > 0
                      ? `Valor mensal: ${formatSystemCurrency(monthlyPrice)} (${systemCurrency})`
                      : `Pagamento automático com activação imediata (${systemCurrency})`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleStripeRenewal}
                  disabled={submittingStripe}
                  className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold text-xs transition flex items-center justify-center gap-2 shrink-0 cursor-pointer"
                >
                  {submittingStripe ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CreditCard className="w-3.5 h-3.5" />}
                  Pagar via Stripe
                </button>
              </div>

              {/* Manual Renewal Request */}
              <form onSubmit={handleManualRenewalRequest} className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold">Solicitar Renovação Manual / Transferência</span>
                  {totalAmount > 0 && (
                    <span className="text-xs font-black text-indigo-600 dark:text-indigo-400">
                      Total: {formatSystemCurrency(totalAmount)}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                      Método de Pagamento
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as any)}
                      className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2 text-xs"
                    >
                      <option value="transferencia">Transferência Bancária</option>
                      <option value="mpesa">M-Pesa / Carteira Móvel</option>
                      <option value="deposito">Depósito Bancário</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                      Referência / Comprovativo (Opcional)
                    </label>
                    <input
                      type="text"
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                      placeholder="Ex: TXN-948201"
                      className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2 text-xs"
                    />
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={submittingManual}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs py-2.5 px-4 rounded-xl transition flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {submittingManual ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    Submeter Pedido de Renovação
                  </button>
                  {onProceedToAccount && (
                    <button
                      type="button"
                      onClick={onProceedToAccount}
                      className="bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-bold text-xs py-2.5 px-4 rounded-xl transition flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      Avançar para a conta
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
