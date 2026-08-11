export interface ElectronBuilderPlan {
  artifactName: string
  builderArgs: string[]
  environment: NodeJS.ProcessEnv
  packageDirectory: string
  outputDirectory: string
  architecture: 'x64' | 'ia32'
}

export interface CanonicalDistManifestResult {
  sha256: string
  files: unknown[]
  totalBytes: number
  canonicalText: string
}

export interface DirectProductionBuildCommand {
  label: string
  args: string[]
}

export function createDirectProductionBuildCommands(
  projectRoot?: string,
  resolveModule?: (specifier: string) => string,
): DirectProductionBuildCommand[]

export function createElectronBuilderPlan(
  packageMetadata: Record<string, any>,
  cliArgs: string[],
): ElectronBuilderPlan

export function runElectronBuildPrepackage(dependencies: {
  cliArgs: string[]
  packageMetadata: Record<string, any>
  runBuildPipeline(): void
  readPackageMetadata(): Record<string, any>
  verifySourceApproval(): void
  createDistManifest(): CanonicalDistManifestResult
}): { packageMetadata: Record<string, any>; distManifest: CanonicalDistManifestResult }

export function findExactInstallerArtifact(outputDirectory: string, artifactName: string): string

export function invalidateInstallerEvidenceForCli(
  cliArgs: string[],
  root?: string,
): Readonly<{ evidencePath: string; target: 'win7-x64' | 'win7-ia32' }> | null

export function runElectronInstallerCandidate(candidate: {
  approvalManifest?: unknown
  architecture?: 'x64' | 'ia32'
  artifactName: string
  evidencePath: string
  outputDirectory: string
  packageDirectory: string
  sourceDistManifest: { sha256: string }
  sourceDistPath: string
  target: 'win7-x64' | 'win7-ia32'
}, dependencies?: Record<string, (...args: any[]) => any>): unknown

export function writeEvidenceAtomically(outputPath: string, evidence: unknown): void
