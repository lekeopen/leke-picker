import type { CanonicalDistManifestResult } from './canonicalDistManifest.cjs'

export type WindowsCandidateTarget = 'modern-x64' | 'win7-x64' | 'win7-ia32'

export interface CandidateEvidenceInput {
  artifactPath: string
  target: WindowsCandidateTarget
  sourceDistPath: string
  extractedDistPath: string
}

export interface CandidateArtifact {
  bytes: number
  sha256: string
}

export interface CandidateEvidence {
  schemaVersion: 1
  target: WindowsCandidateTarget
  commit: string
  version: string
  artifact: CandidateArtifact
  sourceDist: CanonicalDistManifestResult
  packagedDist: CanonicalDistManifestResult
}

export function createCandidateEvidence(input: CandidateEvidenceInput): Readonly<CandidateEvidence>
export function serializeCandidateEvidence(evidence: CandidateEvidence): string
export function writeCandidateEvidence(outputPath: string, evidence: CandidateEvidence): void
