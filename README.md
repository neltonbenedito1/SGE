# SysEdu — Sistema de Gestão Educacional

Plataforma multi-instituição (escolas, institutos e universidades) com duas camadas isoladas:

- **Super Admin**: planos, faturação, aprovação de instituições, auditoria e suporte.
- **Instituição (tenant)**: turmas, docentes, estudantes, avaliações, presenças, biblioteca e finanças.

## Arquitetura

| Camada | Tecnologia |
|---|---|
| Interface | React 19, Vite, TypeScript, Tailwind CSS 4 |
| API e autenticação | Cloudflare Worker (Hono) — sessões próprias, PBKDF2-SHA512 |
| Dados | Cloudflare D1 (`documents`, isolamento por `tenant_id` aplicado no servidor) |
| Ficheiros | Cloudflare R2 (`/api/files`, por instituição) |
| Servidor Node (opcional) | Desenvolvimento local (SQLite) e processamento de tarefas assíncronas |

O código do cliente usa uma API de documentos (`src/lib/db.ts`) que fala só com o Worker; as regras de acesso
estão em `src/shared/dbPolicy.ts` e são aplicadas no servidor.

## Começar

```bash
npm install
npm run dev          # servidor local com SQLite em .data/
npm test
npm run lint
```

Variáveis de ambiente: ver `.env.example`.

## Publicar

Passo a passo em [`docs/CLOUDFLARE_DEPLOY.md`](docs/CLOUDFLARE_DEPLOY.md). Cópias de segurança e restauro em
[`docs/BACKUP_AND_RESTORE.md`](docs/BACKUP_AND_RESTORE.md).

Diagnóstico de configuração em produção: `GET /api/health/diagnostics`.

## Documentação

- [`docs/DATA_STANDARDS_GUIDE.md`](docs/DATA_STANDARDS_GUIDE.md) — convenções de dados.
- [`docs/COOKIE_POLICY_SUMMARY.md`](docs/COOKIE_POLICY_SUMMARY.md) — política de cookies.
