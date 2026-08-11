export interface DesktopVersionMetadata {
  packageMetadata: Record<string, any>
  packageLockMetadata: Record<string, any>
  tauriConfig: Record<string, any>
  cargoToml: string
  legacyMetadata: Record<string, any>
}

export function findDesktopVersionViolations(metadata: DesktopVersionMetadata): string[]
export function readProjectVersionMetadata(projectRoot: string): DesktopVersionMetadata
