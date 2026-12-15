/**
 * Cria o super administrador inicial (ou confirma que já existe) usando o D1 configurado no ambiente.
 * Uso: SUPERADMIN_EMAIL=... SUPERADMIN_PASSWORD=... npx tsx scripts/set-superadmin.ts
 * (O servidor faz o mesmo automaticamente no arranque.)
 */
import { initStoreFromEnv } from '../server/db/init';
import { ensureInitialSuperAdmin } from '../server/security/bootstrapManager';

const driver = await initStoreFromEnv();
const r = await ensureInitialSuperAdmin();
console.log(`[${driver}]`, r);
process.exit(r.reason === 'created' || r.reason === 'already_initialized' ? 0 : 1);
