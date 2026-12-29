/**
 * Contract for a managed secret-store adapter.
 *
 * Implementations must store only the AES-GCM envelope, enforce the supplied
 * TTL, restrict access to the stream worker, and never log values.
 */
export interface PendingRtmpCredentialVault {
  putPendingEncryptedCredential(userId: string, encryptedCredential: string, ttlSeconds: number): Promise<void>;
  promotePendingCredential(userId: string, streamId: string): Promise<void>;
  deletePendingCredential(userId: string): Promise<void>;
  getEncryptedCredential(streamId: string): Promise<string>;
  deleteCredential(streamId: string): Promise<void>;
}
