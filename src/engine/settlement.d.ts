export type Network = 'devnet' | 'mainnet'
export interface NetworkInfo {
  key: Network
  label: string
  test: boolean
  mint: string
  genesis: string
  cluster: string
}
export const USDC_DECIMALS: 6
export const TOKEN_PROGRAM: string
export const ASSOCIATED_TOKEN_PROGRAM: string
export const SYSTEM_PROGRAM: string
export const MEMO_PROGRAM: string
export const BASE_FEE_LAMPORTS: number
export const TOKEN_ACCOUNT_BYTES: number
export const NETWORKS: Record<Network, NetworkInfo>
export function isNetwork(value: unknown): value is Network
export function base58Encode(bytes: Uint8Array): string
export function base58Decode(text: string): Uint8Array | null
export function isOnCurve(bytes: Uint8Array): boolean
export function readWalletAddress(
  text: unknown
): { ok: true; address: string } | { ok: false; error: string }
export function usdToBaseUnits(priceUsd: number): bigint
export function formatUsdc(base: bigint | number | string): string
export function formatSol(lamports: bigint | number | string): string
export function newReference(random?: Uint8Array): string
export function associatedTokenAddress(owner: string, mint: string): Promise<string>
export interface InstructionKey {
  pubkey: string
  isSigner: boolean
  isWritable: boolean
}
export interface PlainInstruction {
  programId: string
  keys: InstructionKey[]
  data: Uint8Array
}
export function settlementInstructions(input: {
  payer: string
  payee: string
  mint: string
  amount: bigint | number | string
  reference: string
}): Promise<{ source: string; destination: string; instructions: PlainInstruction[] }>
export function readSignedTransaction(
  bytes: Uint8Array
): { signature: string; signatures: number; feePayer: string; blockhash: string } | null
export function explorerUrl(network: Network, signature: string): string
export type VerifyCode =
  | 'not_found'
  | 'malformed'
  | 'failed'
  | 'wrong_signer'
  | 'missing_reference'
  | 'unexpected_transfer'
  | 'wrong_mint'
  | 'wrong_amount'
  | 'wrong_recipient'
export interface ExpectedTransfer {
  signature?: string
  payer: string
  payee: string
  mint: string
  amount: bigint | number | string
  reference: string
}
export function verifyTransfer(
  tx: unknown,
  expected: ExpectedTransfer
):
  { ok: true; slot: number; blockTime: number | null } | { ok: false; code: VerifyCode; reason: string }
