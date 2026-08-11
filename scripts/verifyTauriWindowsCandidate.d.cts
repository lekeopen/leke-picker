import type { CanonicalDistManifestResult } from './canonicalDistManifest.cjs'
import type { VerifiedCandidatePackage } from './contentAddressedCandidate.cjs'
import type { CandidateEvidence } from './createWindowsCandidateEvidence.cjs'

export type PortableExecutableArchitecture = 'x64' | 'ia32' | 'arm64' | 'unknown'

export interface EmbeddedAssetRecord {
  schemaVersion: 1
  mode: 'tauri-asset-resolver'
  version: string
  embeddedAssets: CanonicalDistManifestResult
}

export interface StableArtifactIdentity {
  bytes: number
  sha256: string
}

export interface StableFileIdentity {
  device: string
  inode: string
  mode: string
  links: string
  modified: string
  changed: string
  created: string
}

export interface StablePathArtifact extends StableArtifactIdentity {
  path: string
  fileIdentity: StableFileIdentity
}

export interface PathArtifact extends StableArtifactIdentity {
  path: string
}

export interface VerificationRecord {
  schemaVersion: 1
  method: 'nsis-silent-install+tauri-asset-resolver'
  artifact: PathArtifact
  commit: string
  version: string
  machine: '0x8664'
  architecture: 'x64'
  installedExecutable: StablePathArtifact
  embeddedManifest: CanonicalDistManifestResult
}

export function normalizeVerificationRecord(record: unknown): VerificationRecord
export function createCandidateEvidenceRecord(
  verificationRecord: unknown,
  sourceDistManifest: CanonicalDistManifestResult,
): Readonly<CandidateEvidence>
export function verifyPackagedCandidateRecords(
  candidate: VerifiedCandidatePackage,
): Readonly<{
  verification: VerificationRecord
  evidence: CandidateEvidence
}>
export function parseEmbeddedAssetAuditOutput(stdout: string): EmbeddedAssetRecord
export function readPortableExecutableArchitecture(executablePath: string): PortableExecutableArchitecture
export function resolveTauriMainBinaryName(tauriConfig: Record<string, unknown>, cargoToml: string): string
export function verifyEmbeddedAssetRecord(
  record: EmbeddedAssetRecord,
  sourceDistPath: string,
  expectedVersion: string,
): Readonly<EmbeddedAssetRecord>
export function withStableArtifact<T>(
  artifactPath: string,
  staleOutputPaths: string[],
  operation: (
    identity: Readonly<StableArtifactIdentity>,
    fileIdentity: Readonly<StableFileIdentity>,
  ) => T,
): Readonly<{
  artifact: Readonly<StableArtifactIdentity>
  fileIdentity: Readonly<StableFileIdentity>
  result: T
}>
export function assertStableFileRecord(
  record: Readonly<StablePathArtifact>,
  currentArtifact: Readonly<StableArtifactIdentity>,
  currentFileIdentity: Readonly<StableFileIdentity>,
  label: string,
): void
