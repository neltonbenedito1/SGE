import { useId, useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, Loader2, ShieldCheck, School, Users, BarChart3 } from 'lucide-react';
import { SysEduLogo } from '../SysEduLogo';
import { PasswordPolicyIndicator } from '../PasswordPolicyIndicator';

export interface LoginScreenProps {
  isDark: boolean;
  t: (text: string) => string;
  email: string;
  password: string;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  loading: boolean;
  error: string;
  /** Registo do primeiro super administrador (só quando o sistema ainda não tem nenhum). */
  canBootstrap: boolean;
  bootstrapMode: boolean;
  onBootstrapModeChange: (enabled: boolean) => void;
  bootstrapName: string;
  onBootstrapNameChange: (value: string) => void;
  bootstrapConfirm: string;
  onBootstrapConfirmChange: (value: string) => void;
  onForgotPassword: () => void;
  onRegisterInstitution: () => void;
  onOpenCookiePolicy: () => void;
  onToggleTheme: () => void;
}

const HIGHLIGHTS = [
  { icon: School, title: 'Escolas, institutos e universidades', text: 'Cada instituição com os seus formulários, regimes e módulos.' },
  { icon: Users, title: 'Perfis com acessos próprios', text: 'Direção, docentes, estudantes e encarregados num único sistema.' },
  { icon: BarChart3, title: 'Pautas, finanças e relatórios', text: 'Acompanhe resultados e pagamentos em tempo real.' },
];

export function LoginScreen(props: LoginScreenProps) {
  const {
    isDark, t, email, password, loading, error, canBootstrap, bootstrapMode, bootstrapName, bootstrapConfirm,
  } = props;
  const [showPassword, setShowPassword] = useState(false);
  const ids = { email: useId(), password: useId(), confirm: useId(), name: useId() };

  const field =
    'w-full rounded-xl border px-3.5 py-3 text-base outline-none sm:text-sm transition focus:ring-2 focus:ring-blue-500/60 ' +
    (isDark
      ? 'border-slate-700 bg-slate-900 text-white placeholder:text-slate-500 focus:border-blue-500'
      : 'border-slate-300 bg-white text-slate-900 placeholder:text-slate-400 focus:border-blue-500');
  const label = `mb-1.5 block text-xs font-semibold ${isDark ? 'text-slate-300' : 'text-slate-700'}`;
  const muted = isDark ? 'text-slate-400' : 'text-slate-600';

  return (
    <div className={`fixed inset-0 z-[9980] grid grid-cols-1 overflow-y-auto overscroll-contain lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] ${isDark ? 'bg-[#020617] text-slate-100' : 'bg-[#f8fafc] text-slate-900'}`}>
      {/* Painel institucional */}
      <div className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-[#0D1B3D] via-[#12296b] to-[#1E66F5] p-12 text-white lg:flex">
        <div className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full" style={{ background: 'radial-gradient(closest-side, rgba(255,255,255,0.16), transparent)' }} />
        <div className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full" style={{ background: 'radial-gradient(closest-side, rgba(52,211,153,0.22), transparent)' }} />
        <SysEduLogo variant="negative" size={40} />
        <div className="relative space-y-8">
          <div className="space-y-3">
            <h1 className="text-4xl font-bold leading-tight tracking-tight">{t('Gestão educacional, simples e segura.')}</h1>
            <p className="max-w-md text-base leading-relaxed text-blue-100">
              {t('Uma plataforma para matrículas, avaliações, presenças e finanças da sua instituição.')}
            </p>
          </div>
          <ul className="space-y-5">
            {HIGHLIGHTS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/12 ring-1 ring-white/20">
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <div>
                  <p className="text-sm font-semibold">{t(title)}</p>
                  <p className="text-sm text-blue-100/85">{t(text)}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-blue-200/80">© {new Date().getFullYear()} SysEdu</p>
      </div>

      {/* Formulário */}
      <div className="flex min-h-[100dvh] items-center justify-center px-4 py-8 sm:px-10 sm:py-10 lg:min-h-full">
        <div className="w-full max-w-md space-y-7">
          <div className="lg:hidden">
            <SysEduLogo variant={isDark ? 'negative' : 'full'} size={36} />
          </div>

          <header className="space-y-1.5">
            <h2 className="text-2xl font-bold tracking-tight">
              {bootstrapMode ? t('Criar o super administrador') : t('Iniciar sessão')}
            </h2>
            <p className={`text-sm ${muted}`}>
              {bootstrapMode
                ? t('O sistema ainda não tem super administrador. Defina as credenciais da conta principal.')
                : t('Introduza as suas credenciais para aceder ao sistema.')}
            </p>
          </header>

          {canBootstrap && (
            <div className={`flex rounded-xl p-1 text-sm font-semibold ${isDark ? 'bg-[#0f172a]' : 'bg-[#e2e8f0]'}`} role="tablist">
              {[false, true].map((mode) => (
                <button
                  key={String(mode)}
                  type="button"
                  role="tab"
                  aria-selected={bootstrapMode === mode}
                  onClick={() => props.onBootstrapModeChange(mode)}
                  className={`flex-1 rounded-lg px-3 py-2 transition ${
                    bootstrapMode === mode
                      ? isDark ? 'bg-[#334155] text-white shadow' : 'bg-[#ffffff] text-slate-900 shadow'
                      : muted
                  }`}
                >
                  {mode ? t('Primeiro acesso') : t('Entrar')}
                </button>
              ))}
            </div>
          )}

          {error && (
            <div role="alert" className={`rounded-xl border px-4 py-3 text-sm leading-relaxed ${isDark ? 'border-rose-900/70 bg-rose-950/40 text-rose-200' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
              {t(error)}
            </div>
          )}

          <form onSubmit={props.onSubmit} className="space-y-5" noValidate={false}>
            {bootstrapMode && (
              <div>
                <label htmlFor={ids.name} className={label}>{t('Nome completo')}</label>
                <input id={ids.name} type="text" autoComplete="name" value={bootstrapName} onChange={(e) => props.onBootstrapNameChange(e.target.value)} placeholder="Maria Joaquim" className={field} />
              </div>
            )}

            <div>
              <label htmlFor={ids.email} className={label}>{t('Endereço de e-mail')}</label>
              <input id={ids.email} type="email" required autoComplete="username" autoFocus value={email} onChange={(e) => props.onEmailChange(e.target.value)} placeholder="nome@instituicao.co.mz" className={field} />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label htmlFor={ids.password} className={`${label} !mb-0`}>{t('Palavra-passe')}</label>
                {!bootstrapMode && (
                  <button type="button" onClick={props.onForgotPassword} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-500 hover:text-blue-400">
                    <KeyRound className="h-3 w-3" aria-hidden /> {t('Esqueci a palavra-passe')}
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  id={ids.password}
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={bootstrapMode ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => props.onPasswordChange(e.target.value)}
                  placeholder="••••••••••••"
                  className={`${field} pr-11`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? t('Ocultar palavra-passe') : t('Mostrar palavra-passe')}
                  className={`absolute inset-y-0 right-0 flex w-11 items-center justify-center ${muted} hover:text-blue-500`}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {bootstrapMode && <PasswordPolicyIndicator password={password} userEmail={email} />}
            </div>

            {bootstrapMode && (
              <div>
                <label htmlFor={ids.confirm} className={label}>{t('Confirmar palavra-passe')}</label>
                <input id={ids.confirm} type="password" required autoComplete="new-password" value={bootstrapConfirm} onChange={(e) => props.onBootstrapConfirmChange(e.target.value)} placeholder="••••••••••••" className={field} />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/25 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/60 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 focus:ring-offset-transparent"
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : bootstrapMode ? <ShieldCheck className="h-4 w-4" aria-hidden /> : null}
              {bootstrapMode ? t('Criar super administrador') : t('Entrar')}
              {!loading && !bootstrapMode && <ArrowRight className="h-4 w-4" aria-hidden />}
            </button>
          </form>

          <div className={`flex flex-col items-start justify-between gap-2 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center ${isDark ? 'border-slate-800 bg-[#0f172a]' : 'border-slate-200 bg-[#ffffff]'}`}>
            <span className={muted}>{t('A sua instituição ainda não está registada?')}</span>
            <button type="button" onClick={props.onRegisterInstitution} className="font-semibold text-blue-500 hover:text-blue-400">
              {t('Registar instituição')}
            </button>
          </div>

          <div className={`flex items-center justify-center gap-5 text-xs ${muted}`}>
            <button type="button" onClick={props.onOpenCookiePolicy} className="hover:text-blue-500">{t('Política de cookies')}</button>
            <button type="button" onClick={props.onToggleTheme} className="hover:text-blue-500">{isDark ? t('Tema claro') : t('Tema escuro')}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
