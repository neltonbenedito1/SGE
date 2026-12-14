/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Acesso a dados do Worker sobre D1 (substitui os helpers Firestore REST).
 * Mantém as assinaturas antigas (fsGetDoc/fsSetDoc/fsPatchDoc/fsDeleteDoc/fsQueryWhereEq).
 */

import { firestore, setStoreDriver } from '../../server/db/store';
import type { D1Like } from './dataService';

export function bindDb(db: D1Like | undefined | null): boolean {
  if (!db) return false;
  setStoreDriver(db);
  return true;
}

export async function fsGetDoc(collection: string, docId: string, _env?: unknown): Promise<Record<string, any> | null> {
  const snap = await firestore.collection(collection).doc(docId).get();
  return snap.exists ? { id: snap.id, ...(snap.data() as Record<string, any>) } : null;
}

/** Substitui o documento. */
export async function fsSetDoc(collection: string, docId: string, data: Record<string, any>, _env?: unknown): Promise<boolean> {
  await firestore.collection(collection).doc(docId).set(clean(data));
  return true;
}

/** Atualiza só os campos indicados (cria o documento se não existir). */
export async function fsPatchDoc(collection: string, docId: string, data: Record<string, any>, _env?: unknown): Promise<boolean> {
  const c = clean(data);
  if (Object.keys(c).length === 0) return true;
  await firestore.collection(collection).doc(docId).set(c, { merge: true });
  return true;
}

export async function fsDeleteDoc(collection: string, docId: string, _env?: unknown): Promise<boolean> {
  await firestore.collection(collection).doc(docId).delete();
  return true;
}

export async function fsQueryWhereEq(
  collection: string,
  field: string,
  value: string,
  limitCount = 200,
  _env?: unknown,
): Promise<Array<Record<string, any>>> {
  const snap = await firestore.collection(collection).where(field, '==', value).limit(limitCount).get();
  return snap.docs.map((d: any) => ({ id: d.id, ...(d.data() as Record<string, any>) }));
}

function clean(data: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) if (v !== undefined) out[k] = v;
  return out;
}
