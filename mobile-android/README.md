# SysEdu SGE — App Android

App nativo (Kotlin + Jetpack Compose) para o SGE, com o mesmo tema (tokens de `src/index.css`), os mesmos módulos do menu web e sincronização bidirecional.

## Como obter o APK
1. GitHub → **Actions → Android APK → Run workflow** (ou push em `mobile-android/**`).
2. Descarregue o artefacto `sysedu-sge-debug-apk` e instale o `.apk` no telemóvel.

Local (precisa de JDK 17 + Android SDK): `cd mobile-android && ./gradlew assembleDebug`.
Outra API: `./gradlew assembleDebug -PSGE_API_URL=https://seu-dominio`.

## Login
- E-mail + palavra-passe → `POST /api/mobile/auth/login`
- ou token `syse_…` gerado na web (Token de Acesso Mobile) → `POST /api/mobile/auth/token-login`

## Segurança
- Token e sessão em `EncryptedSharedPreferences` (AES-256, chave no Android Keystore)
- Desbloqueio com **biometria ou código/PIN/padrão do telemóvel** (`BiometricPrompt`, `BIOMETRIC_WEAK | DEVICE_CREDENTIAL`) ao abrir e após X segundos em segundo plano (configurável)
- `FLAG_SECURE` (sem capturas de ecrã / miniaturas), HTTPS obrigatório, backup desativado
- Logout apaga a base local

## Sincronização (web ⇄ app)
- **App → web:** escrita offline-first; cada alteração entra numa *outbox* idempotente e é enviada (só os campos alterados) via `/api/mobile/sync/push`: imediatamente, ao voltar a rede (WorkManager) e a cada ciclo.
- **Web → app:** `/api/mobile/sync/delta` por coleção com marca de água `updated_at`, a cada ~20 s com o app aberto e a cada 15 min em segundo plano.
- Exclusões feitas na web são reconciliadas numa sincronização completa (botão ↻, ou a cada ~2 min).
- Alterações locais pendentes nunca são sobrescritas por dados remotos; conflitos resolvem-se por campo (último a escrever ganha).

## Limitações conhecidas (do backend atual)
1. `delta` devolve no máximo 250 documentos por coleção e não tem cursor → coleções maiores ficam incompletas. Recomenda-se adicionar paginação por cursor em `src/worker.ts` / `server.ts`.
2. `delta` não devolve exclusões (tombstones); o app compensa com reconciliação.
3. `push` **não valida o papel do utilizador** no servidor (só o tenant). O app respeita permissões na UI, mas o servidor deveria também aplicá-las.
4. Sem listeners em tempo real: o token mobile não é uma sessão Firebase, por isso usa-se polling curto.
5. Pautas (médias/situação) são só de consulta no app: o cálculo depende de regras da web.
6. Ainda fora desta versão: leitor de QR (presença/crachá), biblioteca PDF, plano de aulas avançado, upload de anexos, permissões granulares por módulo (`hasPermission`), e painel super-admin.

## Actualização: tempo real, QR, PDF, anexos, permissões, super-admin, pautas

- **Tempo real:** o app abre uma sessão Firebase (custom token de `POST /api/mobile/auth/firebase-token`) e ouve mudanças por colecção; ao receber um evento faz logo um delta pela API. Exige o segredo `FIREBASE_SERVICE_ACCOUNT_JSON` no Worker (`wrangler secret put`); sem ele cai para consulta periódica. Faça deploy dos índices: `firebase deploy --only firestore:indexes`.
- **Leitor QR:** menu "Leitor QR (presença)" (admin/director/docente) — mesmas regras de agenda, tolerância e duplicados da web.
- **Biblioteca PDF:** botão "Ler PDF" no livro (edição activa mais recente, Base64 ou URL https).
- **Anexos:** imagem/PDF até 10 MB nos pedidos de suporte, via Firebase Storage (precisa de sessão em tempo real).
- **Permissões:** `GET /api/mobile/permissions` (papel + `modulo_acessos` + categorias globais); o servidor impõe o mesmo no push.
- **Super-admin:** painel com instituições, mapa e suspender/reactivar.
- **Pautas:** edição com a fórmula da web (escola/instituto/universidade). A publicação (notificações) e a retificação de pautas publicadas ficam só na web.
