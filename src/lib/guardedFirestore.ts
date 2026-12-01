/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drop-in Firestore write wrappers that enforce the expired-account read-only lock
 * and show the "Função indisponível" notification when blocked.
 */

import {
  addDoc as fsAddDoc,
  setDoc as fsSetDoc,
  updateDoc as fsUpdateDoc,
  deleteDoc as fsDeleteDoc,
  writeBatch as fsWriteBatch,
  CollectionReference,
  DocumentReference,
  Firestore,
  SetOptions,
  WithFieldValue,
  DocumentData,
  WriteBatch,
  UpdateData,
  FieldPath,
} from 'firebase/firestore';
import { assertWriteAllowed } from './expiredLock';

export function addDoc<AppModelType, DbModelType extends DocumentData>(
  reference: CollectionReference<AppModelType, DbModelType>,
  data: WithFieldValue<AppModelType>
): Promise<DocumentReference<AppModelType, DbModelType>> {
  assertWriteAllowed(reference?.path);
  return fsAddDoc(reference, data);
}

export function setDoc<AppModelType, DbModelType extends DocumentData>(
  reference: DocumentReference<AppModelType, DbModelType>,
  data: WithFieldValue<AppModelType>
): Promise<void>;
export function setDoc<AppModelType, DbModelType extends DocumentData>(
  reference: DocumentReference<AppModelType, DbModelType>,
  data: Partial<AppModelType> & Record<string, any>,
  options: SetOptions
): Promise<void>;
export function setDoc(
  reference: DocumentReference<any, any>,
  data: any,
  options?: SetOptions
): Promise<void> {
  assertWriteAllowed(reference?.path);
  return options ? fsSetDoc(reference, data, options) : fsSetDoc(reference, data);
}

export function updateDoc<AppModelType, DbModelType extends DocumentData>(
  reference: DocumentReference<AppModelType, DbModelType>,
  data: UpdateData<DbModelType>
): Promise<void>;
export function updateDoc<AppModelType, DbModelType extends DocumentData>(
  reference: DocumentReference<AppModelType, DbModelType>,
  field: string | FieldPath,
  value: unknown,
  ...moreFieldsAndValues: unknown[]
): Promise<void>;
export function updateDoc(
  reference: DocumentReference<any, any>,
  fieldOrData: any,
  ...rest: unknown[]
): Promise<void> {
  assertWriteAllowed(reference?.path);
  return (fsUpdateDoc as any)(reference, fieldOrData, ...rest);
}

export function deleteDoc<AppModelType, DbModelType extends DocumentData>(
  reference: DocumentReference<AppModelType, DbModelType>
): Promise<void> {
  assertWriteAllowed(reference?.path);
  return fsDeleteDoc(reference);
}

export function writeBatch(firestore: Firestore): WriteBatch {
  const batch = fsWriteBatch(firestore);
  const guardedBatch: WriteBatch = {
    set(reference: any, data: any, options?: any) {
      assertWriteAllowed(reference?.path);
      return options ? batch.set(reference, data, options) : batch.set(reference, data);
    },
    update(reference: any, fieldOrData: any, ...rest: any[]) {
      assertWriteAllowed(reference?.path);
      return (batch.update as any)(reference, fieldOrData, ...rest);
    },
    delete(reference: any) {
      assertWriteAllowed(reference?.path);
      return batch.delete(reference);
    },
    commit() {
      assertWriteAllowed();
      return batch.commit();
    },
  } as WriteBatch;
  return guardedBatch;
}
