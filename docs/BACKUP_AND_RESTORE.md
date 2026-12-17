# Backup e restauro (Cloudflare D1 + R2)

## D1 (base de dados)
- **Time Travel**: o D1 mantém o histórico dos últimos 30 dias (plano pago) / 7 dias (gratuito). Restauro para um instante:
  ```bash
  npx wrangler d1 time-travel info sge-db
  npx wrangler d1 time-travel restore sge-db --timestamp=2026-01-31T12:00:00Z
  ```
- **Exportação manual** (guardar fora da Cloudflare, p.ex. semanalmente):
  ```bash
  npx wrangler d1 export sge-db --remote --output=backup-$(date +%F).sql
  ```
- **Restauro a partir de exportação** (numa base nova):
  ```bash
  npx wrangler d1 create sge-db-restore
  npx wrangler d1 execute sge-db-restore --remote --file=backup-AAAA-MM-DD.sql
  ```
  Depois actualize o `database_id` no `wrangler.toml` e faça deploy.

## R2 (ficheiros)
- Copie o bucket para outro (S3-compatível), p.ex. com `rclone sync r2:sge-files backup:sge-files-AAAA-MM-DD`.
- Active o versionamento/regras de ciclo de vida do bucket no painel da Cloudflare se precisar de retenção.

## Segredos
Os segredos (`SESSION_SIGNING_SECRET`, `RESEND_API_KEY`, …) não estão no D1; guarde-os num gestor de segredos.
Perder o `SESSION_SIGNING_SECRET` apenas invalida as sessões activas.
