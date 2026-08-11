const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { readdirSync, readFileSync, statSync, writeFileSync } = require('node:fs')
const { relative, resolve, sep } = require('node:path')

const EXPECTED_BASE = '/products/leke-picker/app/'
const FORBIDDEN_CONTENT = /clarity\.ms|uupelkp00u|(?:\/Users\/|\/private\/|\/Volumes\/|[A-Za-z]:\\Users\\)|(?:ghp_|github_pat_)[A-Za-z0-9_]+/u
const TEXT_EXTENSIONS = new Set(['.css', '.html', '.js', '.json', '.svg', '.txt', '.xml'])

function walkFiles(root, directory = root) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name)
    return entry.isDirectory() ? walkFiles(root, path) : [path]
  })
}

function fileExtension(path) {
  const dot = path.lastIndexOf('.')
  return dot === -1 ? '' : path.slice(dot)
}

function verifyWebDistribution(directory) {
  const root = resolve(directory)
  const indexPath = resolve(root, 'index.html')
  const html = readFileSync(indexPath, 'utf8')

  if (!html.includes('<meta name="robots" content="noindex, nofollow" />')) {
    throw new Error('online distribution must be excluded from search indexing')
  }
  if (!html.includes(`${EXPECTED_BASE}assets/`)) {
    throw new Error(`online distribution assets must use ${EXPECTED_BASE}`)
  }

  const files = walkFiles(root)
    .filter((path) => relative(root, path) !== 'distribution-manifest.json')
    .sort()

  for (const path of files) {
    if (TEXT_EXTENSIONS.has(fileExtension(path))) {
      const source = readFileSync(path, 'utf8')
      if (FORBIDDEN_CONTENT.test(source)) {
        throw new Error(`${relative(root, path)} contains forbidden distribution content`)
      }
    }
  }

  const packageMetadata = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const sourceDirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { encoding: 'utf8' }).trim().length > 0
  const manifest = {
    schemaVersion: 1,
    product: 'leke-picker',
    version: packageMetadata.version,
    base: EXPECTED_BASE,
    sourceCommit,
    sourceDirty,
    files: files.map((path) => {
      const bytes = readFileSync(path)
      return {
        path: relative(root, path).split(sep).join('/'),
        size: statSync(path).size,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }
    }),
  }

  writeFileSync(resolve(root, 'distribution-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

if (require.main === module) {
  const directory = process.argv[2]
  if (!directory) {
    throw new Error('usage: node scripts/verifyWebDistribution.cjs <distribution-directory>')
  }
  const manifest = verifyWebDistribution(directory)
  console.log(`Verified ${manifest.files.length} files for ${manifest.base}`)
}

module.exports = { verifyWebDistribution }
