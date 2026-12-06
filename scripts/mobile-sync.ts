/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Script de Sincronização Bidirecional com o Aplicativo Mobile (SysEdu SGE)
 * Conecta-se à implantação real na Cloudflare Workers / Express e ao Firebase Firestore (sentinel-fef50)
 * para verificar integridade da Web, autenticar sessão mobile com auto-emissão de token,
 * validar handshake e sincronizar deltas bidirecionais.
 *
 * Uso:
 *   npx tsx scripts/mobile-sync.ts --verify
 *   npx tsx scripts/mobile-sync.ts --export-manifest
 *   npx tsx scripts/mobile-sync.ts --email=<EMAIL> --password=<SENHA> [--pull] [--since=<ISO_DATE>]
 *   npx tsx scripts/mobile-sync.ts --token=<SYSE_MOBILE_TOKEN> [--pull] [--url=<API_URL>]
 */

import fs from 'fs';
import path from 'path';
import { initializeApp, getApps } from 'firebase/app';
import {
  initializeFirestore,
  collection,
  getDocs,
  query,
  where,
  limit,
  doc,
  setDoc,
  serverTimestamp,
} from 'firebase/firestore';

const DEFAULT_CLOUDFLARE_URL = 'https://sge.neltonbenedito1.workers.dev';
const MANIFEST_OUTPUT_PATH = path.join(process.cwd(), 'mobile-sync.manifest.json');

interface CliOptions {
  workerUrl: string;
  verify: boolean;
  exportManifest: boolean;
  pull: boolean;
  tenantId: string;
  since: string;
  mobileToken: string;
  email: string;
  password: string;
  platform: string;
  collections: string[];
}

function parseArgs(argv: string[]): CliOptions {
  const getFlag = (prefix: string) => {
    const match = argv.find((a) => a.startsWith(prefix));
    return match ? match.slice(prefix.length).trim() : '';
  };

  const collectionsRaw = getFlag('--collections=');
  const defaultCollections = [
    'tenants',
    'configuracoes',
    'escolas',
    'turmas',
    'docentes',
    'estudantes',
    'calendario',
    'planoAulas',
    'atividades',
    'pautas',
    'assiduidade_logs',
    'livros',
    'faturas_estudantes',
    'notificacoes',
  ];

  const mobileToken = getFlag('--token=') || process.env.SYSEDU_MOBILE_TOKEN || '';
  const email = getFlag('--email=') || process.env.SYSEDU_MOBILE_EMAIL || '';
  const password = getFlag('--password=') || process.env.SYSEDU_MOBILE_PASSWORD || '';
  const hasAuthFlow = Boolean(mobileToken || (email && password));
  const verify = argv.includes('--verify') || (!argv.includes('--pull') && !argv.includes('--export-manifest') && !hasAuthFlow);

  return {
    workerUrl: (getFlag('--url=') || process.env.CLOUDFLARE_WORKER_URL || DEFAULT_CLOUDFLARE_URL).replace(/\/+$/, ''),
    verify,
    exportManifest: argv.includes('--export-manifest') || verify,
    pull: argv.includes('--pull'),
    tenantId: getFlag('--tenant='),
    since: getFlag('--since='),
    mobileToken,
    email,
    password,
    platform: getFlag('--platform=') || 'android',
    collections: collectionsRaw ? collectionsRaw.split(',').map((s) => s.trim()).filter(Boolean) : defaultCollections,
  };
}

function loadFirebaseConfig() {
  const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) {
    throw new Error('firebase-applet-config.json não encontrado na raiz do projeto.');
  }
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

async function verifyCloudflareDeployment(workerUrl: string) {
  console.log(`\n[1/3] A verificar implantação Cloudflare em: ${workerUrl}`);

  const [healthRes, homeRes, mobileCfgRes] = await Promise.all([
    fetch(`${workerUrl}/health`),
    fetch(`${workerUrl}/`),
    fetch(`${workerUrl}/api/mobile/sync/config`),
  ]);

  if (!healthRes.ok) {
    throw new Error(`Healthcheck Cloudflare falhou com HTTP ${healthRes.status}`);
  }
  const healthJson = await healthRes.json();
  console.log(`  ✔ /health OK (${healthJson.service || 'Worker'})`);

  const homeHtml = await homeRes.text();
  if (!homeRes.ok || !homeHtml.includes('<div id="root">')) {
    throw new Error(`HTML inicial inválido em ${workerUrl}/ (HTTP ${homeRes.status})`);
  }

  const scriptMatches = Array.from(homeHtml.matchAll(/src="(\/assets\/[^"]+\.js)"/g)).map((m) => m[1]);
  for (const scriptPath of scriptMatches.slice(0, 5)) {
    const assetRes = await fetch(`${workerUrl}${scriptPath}`);
    const contentType = assetRes.headers.get('content-type') || '';
    if (!assetRes.ok || contentType.includes('text/html')) {
      throw new Error(`Chunk ${scriptPath} retornou tipo inválido (${contentType}, HTTP ${assetRes.status})`);
    }
  }
  console.log(`  ✔ HTML e ${scriptMatches.length} bundle(s) JS validados sem fallback HTML`);

  const mobileCfg = mobileCfgRes.ok ? await mobileCfgRes.json() : null;
  if (mobileCfg) {
    console.log(`  ✔ /api/mobile/sync/config disponível (schemaVersion=${mobileCfg.schemaVersion})`);
  } else {
    console.log(`  ! /api/mobile/sync/config ainda não publicado (HTTP ${mobileCfgRes.status}); será usado o manifesto local.`);
  }

  return { healthJson, mobileCfg };
}

function buildMobileSyncManifest(workerUrl: string, firebaseConfig: any) {
  return {
    generatedAt: new Date().toISOString(),
    architecture: 'SHARED',
    syncMode: 'BOTH_BIDIRECTIONAL_REALTIME',
    cloudflareWorkerUrl: workerUrl,
    endpoints: {
      health: `${workerUrl}/health`,
      mobileConfig: `${workerUrl}/api/mobile/sync/config`,
      mobileTokenLogin: `${workerUrl}/api/mobile/auth/token-login`,
      mobileLogin: `${workerUrl}/api/mobile/auth/login`,
      mobileBootstrap: `${workerUrl}/api/mobile/me/bootstrap`,
      mobileTokensMe: `${workerUrl}/api/mobile/tokens/me`,
      mobileHandshake: `${workerUrl}/api/mobile/sync/handshake`,
      mobileDeltaPull: `${workerUrl}/api/mobile/sync/delta`,
      mobileOutboxPush: `${workerUrl}/api/mobile/sync/push`,
      sessionCreate: `${workerUrl}/api/auth/session/create`,
      sessionVerify: `${workerUrl}/api/auth/session/verify`,
      forgotPasswordRequest: `${workerUrl}/api/auth/forgot-password/request-otp`,
      forgotPasswordReset: `${workerUrl}/api/auth/forgot-password/verify-and-reset`,
      qrGenerate: `${workerUrl}/api/presenca/generate-qr`,
      qrValidate: `${workerUrl}/api/presenca/validate-qr`,
      bookSynopsis: `${workerUrl}/api/biblioteca/generate-synopsis`,
      uploadValidate: `${workerUrl}/api/upload/validate-file`,
    },
    firebase: {
      projectId: firebaseConfig.projectId,
      appId: firebaseConfig.appId,
      authDomain: firebaseConfig.authDomain,
      firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
      storageBucket: firebaseConfig.storageBucket,
      messagingSenderId: firebaseConfig.messagingSenderId,
      oAuthClientId: firebaseConfig.oAuthClientId,
    },
    tenantPartitioning: {
      defaultField: 'tenant_id',
      exceptions: {
        planoAulas: 'tenantId',
      },
    },
    conflictResolution: {
      pautas: 'server_timestamp_guard',
      faturas_estudantes: 'server_authoritative_stripe_webhook',
      assiduidade_logs: 'append_only_idempotent',
      notificacoes: 'monotonic_read_merge',
      planoAulas: 'field_level_merge',
    },
  };
}

async function performMobileHandshake(workerUrl: string, mobileToken: string, platform: string, tenantId?: string) {
  const res = await fetch(`${workerUrl}/api/mobile/sync/handshake`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${mobileToken}`,
      'x-mobile-token': mobileToken,
      'x-app-platform': platform,
    },
    body: JSON.stringify({
      platform,
      tenantId: tenantId || undefined,
      lastSyncWatermark: null,
    }),
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.ok) {
    throw new Error(payload.error || `Handshake mobile falhou (HTTP ${res.status})`);
  }
  console.log(`  ✔ Handshake bidirecional OK (uid=${payload.uid || 'sessão'}, tenant=${payload.tenantId || tenantId || 'global'})`);
  return payload;
}

async function loginMobileSessionAndReceiveToken(
  workerUrl: string,
  email: string,
  password: string,
  platform: string
): Promise<{ mobileToken: string; tenantId: string; userId: string; bootstrap: any }> {
  console.log(`\n[Mobile Login] A autenticar utilizador mobile em ${workerUrl}/api/mobile/auth/login...`);
  const res = await fetch(`${workerUrl}/api/mobile/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-app-platform': platform,
    },
    body: JSON.stringify({
      email,
      password,
      platform,
      includeMobileToken: true,
    }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.ok) {
    throw new Error(payload.error || `Falha no login mobile (HTTP ${res.status})`);
  }

  const deliveredToken = String(payload.mobileToken || payload.token || '').trim();
  if (!deliveredToken) {
    throw new Error('O backend autenticou o utilizador mas não entregou o mobileToken à sessão.');
  }

  const resolvedTenant = String(payload.user?.tenant_id || payload.instituicao?.id || '');
  const resolvedUserId = String(payload.user?.id || 'user');
  console.log(`  ✔ Login válido: ${payload.user?.nome} (${payload.user?.role}) | Instituição: ${payload.instituicao?.nome || resolvedTenant}`);
  console.log(`  ✔ Token mobile gerado automaticamente pelo backend: ${payload.tokenHint || deliveredToken.slice(0, 14) + '...'}`);
  console.log(`  ✔ Bootstrap recebido: ${payload.escolas?.length ?? 0} escolas, ${payload.docentes?.length ?? 0} docentes, ${payload.turmas?.length ?? 0} turmas, ${payload.estudantes?.length ?? 0} estudantes, ${payload.notificacoes?.length ?? 0} notificações`);

  const outPath = path.join(process.cwd(), `mobile-user-bootstrap-${resolvedUserId}.json`);
  const { mobileToken: _omitRaw1, token: _omitRaw2, ...safeSnapshot } = payload;
  fs.writeFileSync(outPath, JSON.stringify({ ...safeSnapshot, tokenDelivered: true }, null, 2), 'utf8');
  console.log(`  ✔ Snapshot completo (sem token bruto) salvo em: ${outPath}`);

  await performMobileHandshake(workerUrl, deliveredToken, platform, resolvedTenant);
  return {
    mobileToken: deliveredToken,
    tenantId: resolvedTenant,
    userId: resolvedUserId,
    bootstrap: payload,
  };
}

async function syncWithMobileToken(workerUrl: string, mobileToken: string, platform: string) {
  console.log(`\n[Token Sync] A autenticar e obter todos os dados do utilizador em ${workerUrl}...`);
  const res = await fetch(`${workerUrl}/api/mobile/auth/token-login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${mobileToken}`,
      'x-mobile-token': mobileToken,
      'x-app-platform': platform,
    },
    body: JSON.stringify({ token: mobileToken }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.ok) {
    throw new Error(payload.error || `Falha ao autenticar token mobile (HTTP ${res.status})`);
  }

  const resolvedTenant = String(payload.user?.tenant_id || payload.instituicao?.id || '');
  console.log(`  ✔ Utilizador: ${payload.user?.nome} (${payload.user?.role}) | Instituição: ${payload.instituicao?.nome} [${payload.instituicao?.tipoInstituicao}]`);
  console.log(`  ✔ Dados sincronizados: ${payload.escolas?.length ?? 0} escolas, ${payload.docentes?.length ?? 0} docentes, ${payload.turmas?.length ?? 0} turmas, ${payload.estudantes?.length ?? 0} estudantes, ${payload.notificacoes?.length ?? 0} notificações`);

  const outPath = path.join(process.cwd(), `mobile-user-bootstrap-${payload.user?.id || 'user'}.json`);
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`  ✔ Snapshot completo salvo em: ${outPath}`);

  await performMobileHandshake(workerUrl, mobileToken, platform, resolvedTenant);
  return { tenantId: resolvedTenant, payload };
}

async function pullTenantSnapshotDelta(firebaseConfig: any, opts: CliOptions) {
  console.log(`\n[3/3] A sincronizar deltas reais para tenant="${opts.tenantId}"...`);
  const snapshotBundle: Record<string, any[]> = {};

  // 1. Preferir API /api/mobile/sync/delta quando houver mobileToken autenticado (Web <-> Mobile idênticos)
  if (opts.mobileToken) {
    let apiSuccessCollections = 0;
    for (const colName of opts.collections) {
      try {
        const params = new URLSearchParams({
          collection: colName,
          tenant_id: opts.tenantId,
          limit: '250',
        });
        if (opts.since) params.set('since', opts.since);

        const res = await fetch(`${opts.workerUrl}/api/mobile/sync/delta?${params.toString()}`, {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${opts.mobileToken}`,
            'x-mobile-token': opts.mobileToken,
            'x-app-platform': opts.platform,
          },
        });
        if (res.ok) {
          const data = await res.json();
          snapshotBundle[colName] = Array.isArray(data.items) ? data.items : [];
          apiSuccessCollections += 1;
          console.log(`  ✔ [API Delta] ${colName}: ${snapshotBundle[colName].length} registo(s)`);
          continue;
        }
      } catch {
        // fallback ao Firestore abaixo
      }
    }

    if (apiSuccessCollections === opts.collections.length) {
      const snapshotOut = path.join(process.cwd(), `mobile-sync-delta-${opts.tenantId}.json`);
      fs.writeFileSync(
        snapshotOut,
        JSON.stringify({ tenantId: opts.tenantId, transport: 'mobile-sync-api', syncedAt: new Date().toISOString(), data: snapshotBundle }, null, 2),
        'utf8'
      );
      console.log(`  ✔ Delta bidirecional guardado em: ${snapshotOut}`);
      return;
    }
  }

  // 2. Fallback direto ao Firestore SDK para coleções não servidas via API
  const app = getApps().length ? getApps()[0] : initializeApp({
    apiKey: firebaseConfig.apiKey,
    authDomain: firebaseConfig.authDomain,
    projectId: firebaseConfig.projectId,
    storageBucket: firebaseConfig.storageBucket,
    messagingSenderId: firebaseConfig.messagingSenderId,
    appId: firebaseConfig.appId,
  });

  const db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, firebaseConfig.firestoreDatabaseId);

  for (const colName of opts.collections) {
    if (Array.isArray(snapshotBundle[colName])) continue;
    const partitionField = colName === 'planoAulas' ? 'tenantId' : 'tenant_id';
    const updatedField = colName === 'planoAulas' ? 'updatedAt' : 'updated_at';
    const constraints: any[] = [where(partitionField, '==', opts.tenantId), limit(250)];
    if (opts.since) {
      constraints.push(where(updatedField, '>', opts.since));
    }

    try {
      const q = colName === 'tenants'
        ? query(collection(db, 'tenants'), where('id', '==', opts.tenantId), limit(1))
        : query(collection(db, colName), ...constraints);
      const snap = await getDocs(q);
      snapshotBundle[colName] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      console.log(`  ✔ [Firestore] ${colName}: ${snapshotBundle[colName].length} registo(s)`);
    } catch (err: any) {
      console.warn(`  ! ${colName}: aviso ao consultar (${err?.message || err})`);
    }
  }

  // Regista ponto de controlo real da sincronização mobile no Firestore (apenas quando explicitamente solicitado --pull)
  const syncMarkerPath = `mobile_sync_state_${opts.tenantId}`;
  try {
    await setDoc(
      doc(db, 'system_config', syncMarkerPath),
      {
        tenant_id: opts.tenantId,
        last_pull_at: new Date().toISOString(),
        server_timestamp: serverTimestamp(),
        worker_url: opts.workerUrl,
      },
      { merge: true }
    );
  } catch {
    // Não falha se o ambiente CLI estiver apenas em modo leitura
  }

  const snapshotOut = path.join(process.cwd(), `mobile-sync-delta-${opts.tenantId}.json`);
  fs.writeFileSync(
    snapshotOut,
    JSON.stringify({ tenantId: opts.tenantId, syncedAt: new Date().toISOString(), data: snapshotBundle }, null, 2),
    'utf8'
  );
  console.log(`  ✔ Delta guardado em: ${snapshotOut}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const firebaseConfig = loadFirebaseConfig();

  if (opts.email && opts.password && !opts.mobileToken) {
    const session = await loginMobileSessionAndReceiveToken(
      opts.workerUrl,
      opts.email,
      opts.password,
      opts.platform
    );
    opts.mobileToken = session.mobileToken;
    if (!opts.tenantId && session.tenantId) {
      opts.tenantId = session.tenantId;
    }
  } else if (opts.mobileToken) {
    const verified = await syncWithMobileToken(opts.workerUrl, opts.mobileToken, opts.platform);
    if (!opts.tenantId && verified.tenantId) {
      opts.tenantId = verified.tenantId;
    }
  }

  if (opts.verify) {
    await verifyCloudflareDeployment(opts.workerUrl);
  }

  if (opts.exportManifest) {
    console.log(`\n[2/3] A gerar manifesto de sincronização mobile...`);
    const manifest = buildMobileSyncManifest(opts.workerUrl, firebaseConfig);
    fs.writeFileSync(MANIFEST_OUTPUT_PATH, JSON.stringify(manifest, null, 2), 'utf8');
    console.log(`  ✔ Manifesto atualizado em: ${MANIFEST_OUTPUT_PATH}`);
  }

  if (opts.pull) {
    if (!opts.tenantId) {
      throw new Error('Para --pull indique --tenant=<TENANT_ID> ou autentique-se com --email/--password ou --token.');
    }
    await pullTenantSnapshotDelta(firebaseConfig, opts);
  }

  console.log('\n[SysEdu Mobile Sync] Concluído com sucesso.');
}

main().catch((err) => {
  console.error('\n[SysEdu Mobile Sync] Erro:', err?.message || err);
  process.exit(1);
});
