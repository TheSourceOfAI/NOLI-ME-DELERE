export type RecordKind = 'run' | 'ruleset' | 'cases'
export interface VaultRecord {
  id: string
  kind: RecordKind
  createdAt: string
  kemCt: string
  salt: string
  iv: string
  ct: string
}
export interface Vault {
  format: 'source-vault/1'
  vaultId: string
  createdAt: string
  kem: 'ML-KEM-768'
  publicKey: string
  wrap: { kdf: 'PBKDF2-SHA-256'; iterations: number; salt: string; iv: string; ct: string }
  records: VaultRecord[]
}
export interface VaultKeys {
  seed: Uint8Array
  publicKey: Uint8Array
  secretKey: Uint8Array
}
export interface OpenedRecord<T = unknown> {
  id: string
  kind: RecordKind
  createdAt: string
  title: string
  payload: T
}
export class VaultError extends Error {
  code: string
  constructor(code: string, message: string)
}
export const VAULT_FORMAT: 'source-vault/1'
export const RECOVERY_FORMAT: 'source-recovery/1'
export const DEFAULT_ITERATIONS: number
export const RECORD_KINDS: readonly RecordKind[]
export const MAX_VAULT_BYTES: number
export function toBase64(bytes: Uint8Array): string
export function fromBase64(text: string): Uint8Array
export function fingerprint(publicKey: Uint8Array): Promise<string>
export function createVault(args: {
  passphrase: string
  iterations?: number
  now?: string
}): Promise<{ vault: Vault; keys: VaultKeys }>
export function unlockWithPassphrase(vault: Vault, passphrase: string): Promise<VaultKeys>
export function exportRecovery(vault: Vault, keys: VaultKeys): Promise<string>
export function parseRecovery(text: string): Uint8Array
export function unlockWithRecovery(vault: Vault, recoveryText: string): VaultKeys
export function changePassphrase(
  vault: Vault,
  keys: VaultKeys,
  passphrase: string,
  iterations?: number
): Promise<Vault>
export function sealRecord(
  vault: Vault,
  args: { kind: RecordKind; title: string; payload: unknown; now?: string }
): Promise<VaultRecord>
export function openRecord(vault: Vault, keys: VaultKeys, record: VaultRecord): Promise<OpenedRecord>
export function addRecord(vault: Vault, record: VaultRecord): Vault
export function removeRecord(vault: Vault, id: string): Vault
export function exportCiphertext(vault: Vault): string
export function parseVault(text: string): Vault
export function restoreVault(args: {
  ciphertext: string
  recovery: string
  passphrase: string
  iterations?: number
}): Promise<{ vault: Vault; keys: VaultKeys; recordCount: number }>
export function wipeKeys(keys: VaultKeys | null | undefined): void
