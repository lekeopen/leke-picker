export interface CanonicalDistManifestFile {
  path: string
  bytes: number
  sha256: string
}

export interface CanonicalDistManifestResult {
  canonicalText: string
  files: CanonicalDistManifestFile[]
  sha256: string
  totalBytes: number
}

export function createCanonicalDistManifest(distRoot: string): CanonicalDistManifestResult
export function renderCanonicalDistManifestReport(result: CanonicalDistManifestResult): string
