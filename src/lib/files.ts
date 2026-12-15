/** Cliente para upload/remoção de ficheiros no R2 via Worker (/api/files). */
import { getAuthHeaders } from './session';

export interface UploadedFile { key: string; url: string; size: number; contentType: string }

export async function uploadFile(file: File | Blob, name?: string): Promise<UploadedFile> {
  const fileName = name || (file as File).name || 'ficheiro';
  const headers = { ...(await getAuthHeaders()), 'Content-Type': file.type || 'application/octet-stream' } as Record<string, string>;
  const res = await fetch(`/api/files?name=${encodeURIComponent(fileName)}`, { method: 'PUT', headers, body: file, credentials: 'include' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || 'Falha no upload do ficheiro.');
  return data as UploadedFile;
}

export async function deleteFile(key: string): Promise<void> {
  const res = await fetch(`/api/files/${key}`, { method: 'DELETE', headers: await getAuthHeaders(), credentials: 'include' });
  if (!res.ok) throw new Error('Falha ao apagar o ficheiro.');
}

/** Descarrega um ficheiro protegido (envia a sessão) e devolve um object URL. */
export async function fetchFileObjectUrl(key: string): Promise<string> {
  const res = await fetch(`/api/files/${key}`, { headers: await getAuthHeaders(), credentials: 'include' });
  if (!res.ok) throw new Error('Ficheiro indisponível.');
  return URL.createObjectURL(await res.blob());
}
