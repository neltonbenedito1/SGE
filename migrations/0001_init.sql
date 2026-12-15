-- SysEdu (SGE) - esquema inicial D1 (substitui o Firestore)
-- Armazenamento de documentos: uma linha por documento, `collection` = caminho da coleção
-- (ex.: "estudantes" ou "tenants/{id}/historicoLeitura"). Os dados vivem em JSON.
-- `tenant_id` é uma coluna gerada (indexável) usada para o isolamento multi-tenant.

CREATE TABLE IF NOT EXISTS documents (
  collection TEXT NOT NULL,
  id         TEXT NOT NULL,
  data       TEXT NOT NULL CHECK (json_valid(data)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  tenant_id  TEXT GENERATED ALWAYS AS (
    CASE
      WHEN collection = 'tenants' THEN id
      ELSE COALESCE(json_extract(data, '$.tenant_id'), json_extract(data, '$.tenantId'))
    END
  ) VIRTUAL,
  PRIMARY KEY (collection, id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_documents_tenant  ON documents (collection, tenant_id);
CREATE INDEX IF NOT EXISTS idx_documents_updated ON documents (collection, updated_at);

-- Índices de expressão para os filtros mais frequentes (podem ser ampliados conforme o uso real)
CREATE INDEX IF NOT EXISTS idx_documents_email
  ON documents (collection, json_extract(data, '$.email'));
CREATE INDEX IF NOT EXISTS idx_documents_status
  ON documents (collection, tenant_id, json_extract(data, '$.status'));
CREATE INDEX IF NOT EXISTS idx_documents_created
  ON documents (collection, tenant_id, json_extract(data, '$.createdAt'));
