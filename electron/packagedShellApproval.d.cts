export function verifyPackagedElectronShell(
  packageDirectory: string,
  approvalManifest: unknown,
): {
  main: string
  runtimePaths: string[]
}

export function verifyPackagedElectronPayloadArchitecture(
  packageDirectory: string,
  expectedArchitecture: 'x64' | 'ia32',
): {
  architecture: 'x64' | 'ia32'
  executable: string
  machine: string
}

export function extractPackagedElectronDist(
  packageDirectory: string,
  extractedDistPath: string,
): string
