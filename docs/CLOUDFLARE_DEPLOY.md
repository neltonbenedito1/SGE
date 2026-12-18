# Deploy na Cloudflare (D1 + R2 + Worker)

1. `npm install`
2. `npx wrangler d1 create sge-db` → copie o `database_id` para `wrangler.toml` (substitui `COLE_AQUI_O_DATABASE_ID`).
3. `npx wrangler r2 bucket create sge-files`
4. `npm run db:migrate:remote` (cria o esquema e os dados iniciais: planos, bancos, gateways).
5. Segredos:
   ```bash
   npx wrangler secret put SESSION_SIGNING_SECRET   # >= 32 caracteres aleatórios
   npx wrangler secret put SUPERADMIN_EMAIL
   npx wrangler secret put SUPERADMIN_PASSWORD      # cumpre a política de palavras-passe
   npx wrangler secret put RESEND_API_KEY           # opcional (e-mail do código de reposição)
   npx wrangler secret put EMAIL_FROM               # opcional
   ```
   O super admin inicial é criado no primeiro pedido, se ainda não existir.
6. `npm run build && npx wrangler deploy`

## Servidor Node (opcional, desenvolvimento ou processamento de jobs)
- Local: sem variáveis Cloudflare usa SQLite em `.data/sge.db`.
- Produção: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_API_TOKEN` e `SESSION_SIGNING_SECRET` obrigatórios.

## Ficheiros (R2)
`PUT /api/files?name=...` (corpo = ficheiro, máx. 10 MB, tipos permitidos em `src/worker/files.ts`), `GET/DELETE /api/files/<chave>`.
Isolado por tenant (`<tenant_id>/<id>-<nome>`). Cliente: `src/lib/files.ts`.

## Resolução de problemas

Abra `https://<domínio>/api/health/diagnostics` (mostra estados, nunca valores).

- `secrets.* = em falta` ou `false`: as variáveis têm de estar em *Workers & Pages → <worker> → Settings → **Variables and Secrets*** (runtime).
  As variáveis de *Settings → **Build** → Variables and secrets* só existem durante o build e **não chegam ao Worker**.
  `envNames` lista os nomes visíveis ao Worker; confirme também que o nome do Worker é o mesmo do `wrangler.toml` (`name`).
- `no such table: documents`: o Worker cria o esquema automaticamente no primeiro pedido; em alternativa execute `npm run db:migrate:remote`.
