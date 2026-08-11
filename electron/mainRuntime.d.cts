export interface ElectronMainRuntime {
  start(): Promise<void>
}

export function createMainRuntime(dependencies: object): ElectronMainRuntime
