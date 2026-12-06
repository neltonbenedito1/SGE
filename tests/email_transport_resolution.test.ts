import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PLATFORM_EMAIL_IDENTIFIER,
  DEFAULT_PLATFORM_EMAIL_SERVER_ID,
  DEFAULT_PLATFORM_SMTP_CONFIG,
  resolveEffectiveSmtpTransport,
  isSmtpCredentialsError,
  buildRfc2822RawEmailBase64Url,
} from '../src/shared/emailDefaults';

describe('Resolução de Transporte SMTP & Prevenção de Circuit Breaker / PLAIN Credentials', () => {
  it('usa servidor padrão noreplay quando recebe configuração Gmail OAuth sem App Password nem token ativo', () => {
    const resolved = resolveEffectiveSmtpTransport(
      {
        smtp_type: 'gmail',
        host: 'smtp.gmail.com',
        port: 465,
        user: 'neltonbenedito1@gmail.com',
        pass: '',
        status: 'ativo',
        sender_name: 'SysEdu',
      },
      {}
    );

    expect(resolved.mode).toBe('noreplay');
    expect(resolved.host).toBe(DEFAULT_PLATFORM_EMAIL_SERVER_ID);
    expect(resolved.reason).toBe('missing_smtp_credentials');
  });

  it('usa modo gmail_oauth quando há gmail_token ativo sem App Password', () => {
    const resolved = resolveEffectiveSmtpTransport(
      {
        smtp_type: 'gmail',
        host: 'smtp.gmail.com',
        user: 'admin@escola.mz',
        pass: '',
        gmail_token: 'ya29.test_oauth_token',
        status: 'ativo',
      },
      {}
    );

    expect(resolved.mode).toBe('gmail_oauth');
    expect(resolved.gmailToken).toBe('ya29.test_oauth_token');
  });

  it('usa modo smtp real apenas quando host externo, user e pass estão preenchidos', () => {
    const resolved = resolveEffectiveSmtpTransport(
      {
        smtp_type: 'manual',
        host: 'smtp.escola.mz',
        port: 587,
        user: 'contato@escola.mz',
        pass: 'segredo-smtp-valido',
        status: 'ativo',
        sender_name: 'Colégio Horizonte',
      },
      {}
    );

    expect(resolved.mode).toBe('smtp');
    expect(resolved.host).toBe('smtp.escola.mz');
    expect(resolved.user).toBe('contato@escola.mz');
    expect(resolved.pass).toBe('segredo-smtp-valido');
    expect(resolved.senderName).toBe('Colégio Horizonte');
  });

  it('usa servidor padrão noreplay quando SMTP_HOST está definido no ambiente sem SMTP_USER/SMTP_PASS', () => {
    const resolved = resolveEffectiveSmtpTransport(DEFAULT_PLATFORM_SMTP_CONFIG, {
      SMTP_HOST: 'smtp.custom.mz',
      SMTP_USER: '',
      SMTP_PASS: '',
    });

    expect(resolved.mode).toBe('noreplay');
    expect(resolved.host).toBe(DEFAULT_PLATFORM_EMAIL_SERVER_ID);
    expect(resolved.senderName).toBe(DEFAULT_PLATFORM_EMAIL_IDENTIFIER);
  });

  it('deteta erros de credenciais Nodemailer (PLAIN / EAUTH) para evitar retries em loop no circuit breaker', () => {
    expect(isSmtpCredentialsError(new Error('Missing credentials for "PLAIN"'))).toBe(true);
    expect(isSmtpCredentialsError({ code: 'EAUTH', message: 'Invalid login' })).toBe(true);
    expect(isSmtpCredentialsError(new Error('ETIMEDOUT connect 1.2.3.4:587'))).toBe(false);
  });

  it('gera payload MIME RFC 2822 em base64url válido com suporte UTF-8', () => {
    const raw = buildRfc2822RawEmailBase64Url({
      fromName: 'SysEdu Educação',
      fromEmail: 'noreplay@sysedu.edu.mz',
      to: 'destinatario@escola.mz',
      subject: 'Notificação Académica — Atualização',
      body: 'Olá, esta é uma mensagem de teste UTF-8.',
    });

    expect(raw.length).toBeGreaterThan(20);
    expect(raw).not.toContain('+');
    expect(raw).not.toContain('/');
    expect(raw).not.toContain('=');
  });
});
