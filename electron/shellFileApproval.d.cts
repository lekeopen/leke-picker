export const approvedRuntimeShellPaths: readonly string[]

export interface ElectronShellApprovalEntry {
  path: string
  sha256: string
}

export interface ElectronShellApprovalManifest {
  format: string
  files: ElectronShellApprovalEntry[]
}

export function createElectronShellApprovalManifest(
  sources: Record<string, string | Uint8Array>,
): ElectronShellApprovalManifest

export function findElectronShellFileApprovalViolations(
  sources: Record<string, string | Uint8Array>,
  manifest: unknown,
): string[]

export function inspectElectronShellApprovalManifestText(serialized: string): {
  manifest: unknown
  violations: string[]
}

export function serializeElectronShellApprovalManifest(
  manifest: unknown,
): string
