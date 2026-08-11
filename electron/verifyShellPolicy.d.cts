export function getConfiguredElectronRuntimeShellPaths(packageMetadata: unknown): string[]

export function findElectronBuilderPreflightViolations(
  packageMetadata: unknown,
  cliArgs?: unknown,
): string[]

export function verifyElectronShellPolicy(projectRoot: string, cliArgs?: string[]): Readonly<{
  approvedPaths: readonly string[]
  approvalManifest: unknown
}>
