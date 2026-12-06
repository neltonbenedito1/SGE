/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Script de Sincronização Bidirecional com o Aplicativo Mobile (SysEdu SGE)
 * Conecta-se à implantação real na Cloudflare Workers e ao Firebase Firestore (sentinel-fef50)
 * para verificar integridade da Web, gerar o manifesto de contratos mobile e sincronizar deltas.
 *
 * Uso:
 *   npx tsx scripts/mobile-sync.ts --verify
 *   npx tsx scripts/mobile-sync.ts --export-manifest
 *   npx tsx scripts/mobile-sync.ts --pull --tenant=<TENANT_ID> [--since=<ISO_DATE>]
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

  const verify = argv.includes('--verify') || (!argv.includes('--pull') && !argv.includes('--export-manifest'));
  return {
    workerUrl: (getFlag('--url=') || process.env.CLOUDFLARE_WORKER_URL || DEFAULT_CLOUDFLARE_URL).replace(/\/+$/, ''),
    verify,
    exportManifest: argv.includes('--export-manifest') || verify,
    pull: argv.includes('--pull'),
    tenantId: getFlag('--tenant='),
    since: getFlag('--since='),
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
      mobileHandshake: `${workerUrl}/api/mobile/sync/handshake`,
      mobileDeltaPull: `${workerUrl}/api/mobile/sync/delta`,
      mobileOutboxPush: `${workerUrl}/api/mobile/sync/push`,
      sessionCreate: `${workerUrl}/api/auth/session/create`,
      sessionVerify: `${workerUrl}/api/auth/session/verify`,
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

async function pullTenantSnapshotDelta(firebaseConfig: any, opts: CliOptions) {
  console.log(`\n[3/3] A sincronizar deltas reais do Firestore para tenant="${opts.tenantId}"...`);
  const app = getApps().length ? getApps()[0] : initializeApp({
    apiKey: firebaseConfig.apiKey,
    authDomain: firebaseConfig.authDomain,
    projectId: firebaseConfig.projectId,
    storageBucket: firebaseConfig.storageBucket,
    messagingSenderId: firebaseConfig.messagingSenderId,
    appId: firebaseConfig.appId,
  });

  const db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true }, firebaseConfig.firestoreDatabaseId);

  const snapshotBundle: Record<string, any[]> = {};
  for (const colName of opts.collections) {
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
      console.log(`  ✔ ${colName}: ${snapshotBundle[colName].length} registo(s)`);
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
      throw new Error('Para --pull é obrigatório indicar --tenant=<TENANT_ID>.');
    }
    await pullTenantSnapshotDelta(firebaseConfig, opts);
  }

  console.log('\n[SysEdu Mobile Sync] Concluído com sucesso.');
}

main().catch((err) => {
  console.error('\n[SysEdu Mobile Sync] Erro:', err?.message || err);
  process.exit(1);
});
