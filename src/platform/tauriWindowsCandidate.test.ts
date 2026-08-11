/// <reference types="node" />

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assertStableFileRecord,
  parseEmbeddedAssetAuditOutput,
  readPortableExecutableArchitecture,
  resolveTauriMainBinaryName,
  verifyEmbeddedAssetRecord,
  withStableArtifact,
} from '../../scripts/verifyTauriWindowsCandidate.cjs'
import { createCanonicalDistManifest } from '../../scripts/canonicalDistManifest.cjs'

type WorkflowStep = {
  id?: string
  uses?: string
  run?: string
  shell?: string
  with?: Record<string, string>
}

type Workflow = {
  name: string
  'run-name'?: string
  on: Record<string, unknown>
  permissions: Record<string, string>
  jobs: Record<string, {
    'runs-on': string
    steps: WorkflowStep[]
  }>
}

const workflowPath = resolve('.github/workflows/windows-candidate.yml')
const verifierPath = resolve('scripts/verifyTauriWindowsCandidate.cjs')

describe('modern Tauri Windows candidate policy', () => {
  it('runs only when manually dispatched', () => {
    const workflow = readWorkflow()

    expect(workflow.name).toBe('Windows candidate')
    expect(workflow.on).toEqual({ workflow_dispatch: {} })
    expect(workflow).not.toHaveProperty('run-name')
  })

  it('is read-only and contains no publish operation', () => {
    const workflow = readWorkflow()

    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(Object.keys(workflow.jobs)).toEqual(['modern-x64'])

    const steps = workflow.jobs['modern-x64'].steps
    for (const step of steps) {
      if (step.uses) {
        const [repository, revision, extra] = step.uses.split('@')
        expect(repository).toMatch(/^[\w.-]+\/[\w.-]+$/)
        expect(revision).toMatch(/^[a-f0-9]{40}$/)
        expect(extra).toBeUndefined()
        expect(repository).not.toMatch(/release/i)
      }
      expect(step.run ?? '').not.toMatch(/(?:^|\s)(?:git\s+(?:push|tag)|gh\s+release)(?:\s|$)/i)
    }
  })

  it('pins Windows x64 toolchains and orders all gates before upload', () => {
    const workflow = readWorkflow()
    const job = workflow.jobs['modern-x64']
    const stepIds = job.steps.map((step) => step.id)

    expect(job['runs-on']).toBe('windows-latest')
    expect(stepIds).toEqual([
      'checkout',
      'setup-node',
      'setup-rust',
      'install-node-dependencies',
      'test-web',
      'build-web',
      'test-rust',
      'check-rust',
      'build-tauri',
      'resolve-installer',
      'verify-package',
      'create-evidence',
      'create-package',
      'verify-upload',
      'upload-candidate',
    ])

    expect(stepById(job.steps, 'checkout').with).toEqual({
      'persist-credentials': 'false',
    })
    expect(stepById(job.steps, 'setup-node').with).toMatchObject({
      'node-version': '24.16.0',
      cache: 'npm',
    })
    expect(stepById(job.steps, 'setup-rust').with).toMatchObject({
      toolchain: '1.88.0',
      targets: 'x86_64-pc-windows-msvc',
    })
    expect(stepById(job.steps, 'install-node-dependencies').run).toBe('npm ci')
    expect(stepById(job.steps, 'test-web').run).toBe('npm test -- --run')
    expect(stepById(job.steps, 'build-web').run).toBe('npm run build')
    expect(stepById(job.steps, 'test-rust').run).toBe(
      'cargo test --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc',
    )
    expect(stepById(job.steps, 'check-rust').run).toBe(
      'cargo check --locked --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc',
    )
    const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
    expect(packageJson.scripts['tauri:build:modern']).toBe(
      'tauri build --target x86_64-pc-windows-msvc --bundles nsis --ci -- --locked',
    )
    expect(stepById(job.steps, 'build-tauri').run).toBe('npm run tauri:build:modern')
    expect(stepById(job.steps, 'verify-package').run).toBe(
      'node scripts/verifyTauriWindowsCandidate.cjs verify "$env:TAURI_INSTALLER" dist release/tauri-candidate/install release/windows/candidate-evidence/modern-x64-verification.json',
    )
    expect(stepById(job.steps, 'create-evidence').run).toBe(
      'node scripts/verifyTauriWindowsCandidate.cjs evidence release/windows/candidate-evidence/modern-x64-verification.json release/windows/candidate-evidence/modern-x64.json',
    )
    expect(stepById(job.steps, 'create-package').run).toContain(
      'verifyTauriWindowsCandidate.cjs package release/windows/candidate-evidence/modern-x64-verification.json release/windows/candidate-evidence/modern-x64.json',
    )
    expect(stepById(job.steps, 'verify-upload').run).toContain(
      'verifyTauriWindowsCandidate.cjs upload-check "${{ steps.create-package.outputs.candidate-package }}"',
    )
    expect(stepById(job.steps, 'upload-candidate').with?.path).toBe(
      '${{ steps.verify-upload.outputs.candidate-package }}',
    )
    expect(stepById(job.steps, 'upload-candidate').with?.path).not.toContain('*')
  })

  it('uses the Tauri embedded frontend without a bundle.resources evidence sidecar', () => {
    const config = JSON.parse(readFileSync(resolve('src-tauri/tauri.conf.json'), 'utf8'))

    expect(config.bundle.targets).toContain('nsis')
    expect(config.bundle).not.toHaveProperty('resources')
  })

  it('passes the generated include_bytes path explicitly to a macro-expanded format string', () => {
    const buildScript = readFileSync(resolve('src-tauri/build.rs'), 'utf8')

    expect(buildScript).not.toContain('include_bytes!({source_literal})')
    expect(buildScript).toContain('include_bytes!({}).to_vec()')
    expect(buildScript).toMatch(/asset_key,\s*source_literal,\s*sha256,/u)
  })
})

describe('Tauri Windows installed-package verifier', () => {
  it('accepts exactly one embedded-audit JSON value from stdout and rejects extra output', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    try {
      const output = `${JSON.stringify(createEmbeddedAssetRecord(fixture.sourceDistPath))}\n`
      expect(parseEmbeddedAssetAuditOutput(output)).toEqual(
        createEmbeddedAssetRecord(fixture.sourceDistPath),
      )
      expect(() => parseEmbeddedAssetAuditOutput(`log line\n${output}`)).toThrow(/stdout/i)
      expect(() => parseEmbeddedAssetAuditOutput(`${output}\n`)).toThrow(/stdout/i)
      expect(() => parseEmbeddedAssetAuditOutput('')).toThrow(/stdout/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('resolves the installed executable from Cargo unless Tauri overrides it', () => {
    expect(resolveTauriMainBinaryName({}, '[package]\nname = "leke-picker"\nversion = "1.0.1"\n')).toBe(
      'leke-picker',
    )
    expect(resolveTauriMainBinaryName(
      { mainBinaryName: '乐可点名' },
      '[package]\nname = "leke-picker"\n',
    )).toBe('乐可点名')
  })

  it('accepts only an asset-resolver record matching the source canonical dist', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    try {
      const record = createEmbeddedAssetRecord(fixture.sourceDistPath)
      const result = verifyEmbeddedAssetRecord(record, fixture.sourceDistPath, '1.0.1')

      expect(result.version).toBe('1.0.1')
      expect(result.embeddedAssets.sha256).toBe(createCanonicalDistManifest(fixture.sourceDistPath).sha256)
      expect(result.embeddedAssets.files.map((file) => file.path)).toEqual([
        'assets/app.js',
        'index.html',
      ])
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects an installed executable that is not x64', () => {
    const fixture = createInstalledCandidateFixture(0x014c)
    try {
      expect(readPortableExecutableArchitecture(fixture.executablePath)).toBe('ia32')
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects a mismatched embedded product version', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    try {
      expect(() => verifyEmbeddedAssetRecord(
        createEmbeddedAssetRecord(fixture.sourceDistPath, '1.0.2'),
        fixture.sourceDistPath,
        '1.0.1',
      )).toThrow(/embedded asset record version/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects wrong embedded bytes even when an installed dist sidecar is correct', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    const wrongEmbeddedDist = join(fixture.root, 'wrong-embedded-dist')
    mkdirSync(join(wrongEmbeddedDist, 'assets'), { recursive: true })
    writeFileSync(join(wrongEmbeddedDist, 'assets', 'app.js'), 'wrong embedded bytes')
    writeFileSync(join(wrongEmbeddedDist, 'index.html'), '<div id="root"></div>\n')
    try {
      expect(createCanonicalDistManifest(join(fixture.installRoot, 'dist')).sha256).toBe(
        createCanonicalDistManifest(fixture.sourceDistPath).sha256,
      )
      expect(() => verifyEmbeddedAssetRecord(
        createEmbeddedAssetRecord(wrongEmbeddedDist),
        fixture.sourceDistPath,
        '1.0.1',
      )).toThrow(/embedded canonical dist/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects an installer changed during verification', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    const installerPath = join(fixture.root, 'candidate-installer.exe')
    writeFileSync(installerPath, 'original installer bytes')
    try {
      expect(() => withStableArtifact(installerPath, [], () => {
        writeFileSync(installerPath, 'replacement installer bytes')
      })).toThrow(/installer changed during verification/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('handles a byte-identical in-place installer rewrite according to observable file identity', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    const installerPath = join(fixture.root, 'candidate-installer.exe')
    const installerBytes = 'byte-identical installer contents'
    writeFileSync(installerPath, installerBytes)
    try {
      const before = readObservableFileSnapshot(installerPath)
      let after: ReturnType<typeof readObservableFileSnapshot> | undefined
      let result: ReturnType<typeof withStableArtifact> | undefined
      let error: unknown

      try {
        result = withStableArtifact(installerPath, [], () => {
          writeFileSync(installerPath, installerBytes)
          after = readObservableFileSnapshot(installerPath)
        })
      } catch (caught) {
        error = caught
      }

      expect(after).toBeDefined()
      if (sameObservableFileSnapshot(before, after!)) {
        expect(error).toBeUndefined()
        expect(result?.artifact).toEqual({
          bytes: Buffer.byteLength(installerBytes),
          sha256: createHash('sha256').update(installerBytes).digest('hex'),
        })
      } else {
        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toMatch(/installer changed during verification/i)
      }
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects a byte-identical x64 installed EXE replacement after verification', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    const replacementPath = join(fixture.root, 'replacement.exe')
    try {
      const verified = withStableArtifact(fixture.executablePath, [], () => undefined)
      writeFileSync(replacementPath, readFileSync(fixture.executablePath))
      rmSync(fixture.executablePath)
      renameSync(replacementPath, fixture.executablePath)
      const replaced = withStableArtifact(fixture.executablePath, [], () => undefined)

      expect(readPortableExecutableArchitecture(fixture.executablePath)).toBe('x64')
      expect(replaced.artifact).toEqual(verified.artifact)
      expect(replaced.fileIdentity).not.toEqual(verified.fileIdentity)
      expect(() => assertStableFileRecord(
        {
          path: 'leke-picker.exe',
          ...verified.artifact,
          fileIdentity: verified.fileIdentity,
        },
        replaced.artifact,
        replaced.fileIdentity,
        'Installed application executable',
      )).toThrow(/installed application executable changed after candidate verification/i)
    } finally {
      fixture.cleanup()
    }
  })

  it('invalidates old records before a failed verification transaction', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    const installerPath = join(fixture.root, 'candidate-installer.exe')
    const staleVerification = join(fixture.root, 'old-verification.json')
    const staleEvidence = join(fixture.root, 'old-evidence.json')
    writeFileSync(installerPath, 'installer bytes')
    writeFileSync(staleVerification, '{}\n')
    writeFileSync(staleEvidence, '{}\n')
    try {
      expect(() => withStableArtifact(
        installerPath,
        [staleVerification, staleEvidence],
        () => { throw new Error('verification failed') },
      )).toThrow('verification failed')
      expect(existsSync(staleVerification)).toBe(false)
      expect(existsSync(staleEvidence)).toBe(false)
    } finally {
      fixture.cleanup()
    }
  })

  it('rejects the legacy mode-less verifier invocation without creating output', () => {
    const fixture = createInstalledCandidateFixture(0x8664)
    const invalidInstaller = join(fixture.root, 'not-an-installer.exe')
    const requestedInstallRoot = join(fixture.root, 'requested-install')
    const outputPath = join(fixture.root, 'verification.json')
    writeFileSync(invalidInstaller, 'not an NSIS installer')

    try {
      const result = spawnSync(process.execPath, [
        verifierPath,
        invalidInstaller,
        fixture.sourceDistPath,
        requestedInstallRoot,
        outputPath,
      ], { encoding: 'utf8' })

      expect(result.status).not.toBe(0)
      expect(() => readFileSync(outputPath, 'utf8')).toThrow()
    } finally {
      fixture.cleanup()
    }
  })
})

function readWorkflow(): Workflow {
  return JSON.parse(readFileSync(workflowPath, 'utf8')) as Workflow
}

function stepById(steps: WorkflowStep[], id: string): WorkflowStep {
  const step = steps.find((candidate) => candidate.id === id)
  if (!step) throw new Error(`Missing workflow step: ${id}`)
  return step
}

function createInstalledCandidateFixture(machine: number) {
  const root = mkdtempSync(join(tmpdir(), 'leke-tauri-candidate-'))
  const sourceDistPath = join(root, 'source-dist')
  const installRoot = join(root, 'installed')
  const executablePath = join(installRoot, 'leke-picker.exe')
  for (const distPath of [sourceDistPath, join(installRoot, 'dist')]) {
    mkdirSync(join(distPath, 'assets'), { recursive: true })
    writeFileSync(join(distPath, 'assets', 'app.js'), 'same packaged frontend')
    writeFileSync(join(distPath, 'index.html'), '<div id="root"></div>\n')
  }
  writePortableExecutable(executablePath, machine)

  return {
    root,
    sourceDistPath,
    installRoot,
    executablePath,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function createEmbeddedAssetRecord(distPath: string, version = '1.0.1') {
  return {
    schemaVersion: 1 as const,
    mode: 'tauri-asset-resolver' as const,
    version,
    embeddedAssets: createCanonicalDistManifest(distPath),
  }
}

function readObservableFileSnapshot(filePath: string) {
  const stats = statSync(filePath, { bigint: true })
  return {
    bytes: Number(stats.size),
    identity: {
      device: stats.dev.toString(10),
      inode: stats.ino.toString(10),
      mode: stats.mode.toString(10),
      links: stats.nlink.toString(10),
      modified: stats.mtimeNs.toString(10),
      changed: stats.ctimeNs.toString(10),
      created: stats.birthtimeNs.toString(10),
    },
  }
}

function sameObservableFileSnapshot(
  left: ReturnType<typeof readObservableFileSnapshot>,
  right: ReturnType<typeof readObservableFileSnapshot>,
) {
  return left.bytes === right.bytes
    && Object.keys(left.identity).every((key) => (
      left.identity[key as keyof typeof left.identity]
        === right.identity[key as keyof typeof right.identity]
    ))
}

function writePortableExecutable(filePath: string, machine: number): void {
  const contents = Buffer.alloc(128)
  contents.write('MZ', 0, 'ascii')
  contents.writeUInt32LE(64, 0x3c)
  contents.write('PE\0\0', 64, 'binary')
  contents.writeUInt16LE(machine, 68)
  writeFileSync(filePath, contents)
}
