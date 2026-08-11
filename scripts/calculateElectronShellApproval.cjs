'use strict'

const fs = require('node:fs')
const path = require('node:path')
const {
  approvedRuntimeShellPaths,
  createElectronShellApprovalManifest,
  serializeElectronShellApprovalManifest,
} = require('../electron/shellFileApproval.cjs')

const projectRoot = path.resolve(__dirname, '..')
const runtimeShellSources = Object.fromEntries(approvedRuntimeShellPaths.map((runtimePath) => [
  runtimePath,
  fs.readFileSync(path.join(projectRoot, ...runtimePath.split('/'))),
]))
const manifest = createElectronShellApprovalManifest(runtimeShellSources)

process.stdout.write(serializeElectronShellApprovalManifest(manifest))
