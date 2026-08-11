export interface ArtifactIdentity {
  bytes: number
  sha256: string
}

export interface ContentAddressedArtifact extends ArtifactIdentity {
  path: string
}

export interface CandidateBundleFile extends ArtifactIdentity {
  path: 'evidence.json' | 'installer.exe' | 'verification.json'
  bytes: number
  sha256: string
}

export interface CreatedCandidatePackage {
  path: string
  bundleHash: string
  archive: ArtifactIdentity
  files: CandidateBundleFile[]
}

export interface VerifiedCandidatePackage extends CreatedCandidatePackage {
  evidence: unknown
  evidenceText: string
  verification: unknown
  verificationText: string
}

export function stageContentAddressedFile(input: {
  sourcePath: string
  stagingRoot: string
  filename: string
  label: string
}): Readonly<ContentAddressedArtifact>

export function createCandidatePackage(input: {
  installerPath: string
  evidencePath: string
  verificationPath: string
  buildRoot: string
  packageRoot: string
}): Readonly<CreatedCandidatePackage>

export function verifyCandidatePackage(packagePath: string): Readonly<VerifiedCandidatePackage>

export function verifyContentAddressedFile(
  record: ContentAddressedArtifact,
  stagingRoot: string,
  filename: string,
  label: string,
): Readonly<ContentAddressedArtifact>
