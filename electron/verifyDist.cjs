'use strict'

const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createPackagedFileAllowlist } = require('./securityPolicy.cjs')
const { verifyElectronShellPolicy } = require('./verifyShellPolicy.cjs')
const { createCanonicalDistManifest } = require('../scripts/canonicalDistManifest.cjs')

const distRoot = path.resolve(__dirname, '..', 'dist')
const allowedFileUrls = createPackagedFileAllowlist(distRoot)
const indexUrl = pathToFileURL(path.join(distRoot, 'index.html')).href
const shellPolicy = verifyElectronShellPolicy(path.resolve(__dirname, '..'))
const distManifest = createCanonicalDistManifest(distRoot)

if (!allowedFileUrls.has(indexUrl)) throw new Error('Built dist is missing index.html')
process.stdout.write(`Verified ${allowedFileUrls.size} regular dist files with no link escape.\n`)
process.stdout.write(
  `Verified ${shellPolicy.approvedPaths.length} Electron runtime shell files against explicit SHA-256 approvals and the AST defense-in-depth policy.\n`,
)
process.stdout.write(`Canonical dist manifest ${distManifest.sha256} (${distManifest.files.length} files, ${distManifest.totalBytes} logical bytes).\n`)
