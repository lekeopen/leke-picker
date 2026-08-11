export interface ElectronRequestPolicy {
  isPackaged: boolean
  distRoot: string
  devServerUrl: string
  allowedFileUrls?: Set<string>
}

export interface ElectronSavePayload {
  filename: string
  text: string
}

export function isAllowedNavigation(
  targetUrl: string,
  currentUrl: string,
  policy: ElectronRequestPolicy,
): boolean
export function createPackagedFileAllowlist(distRoot: string, fileSystem?: object): Set<string>
export function isAllowedRequest(requestUrl: string, policy: ElectronRequestPolicy): boolean
export function isSafeTxtFilename(filename: unknown): filename is string
export function validateSavePayload(payload: unknown): ElectronSavePayload
