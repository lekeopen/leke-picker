'use strict'

const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
const packageJson = JSON.parse(read('package.json'))

assert(packageJson.license === 'Apache-2.0', 'package.json license must be Apache-2.0')
assert(packageJson.private === true, 'package must stay protected from accidental npm publication')
assert(packageJson.homepage === 'https://lekeopen.com/products/leke-picker', 'homepage must use the official product page')
assert(packageJson.repository?.url === 'https://github.com/lekeopen/leke-picker.git', 'repository URL is inconsistent')
const packageLock = JSON.parse(read('package-lock.json'))
assert(packageLock.packages?.['']?.license === 'Apache-2.0', 'package-lock metadata is inconsistent')

const license = read('LICENSE')
assert(license.includes('Apache License') && license.includes('Version 2.0, January 2004'), 'LICENSE is not Apache-2.0')
assert(read('NOTICE').includes('天水乐可信息技术有限公司'), 'NOTICE is missing the copyright owner')

const trademarks = read('TRADEMARKS.md')
assert(trademarks.includes('unofficial') && trademarks.includes('not produced, reviewed, endorsed, or supported'), 'brand policy must distinguish unofficial builds')
assert(trademarks.includes('does not grant rights'), 'brand policy must separate code and brand rights')

const readme = read('README.md')
assert(readme.includes('[Apache License 2.0](LICENSE)'), 'README must state the source license')
assert(readme.includes('[TRADEMARKS.md](TRADEMARKS.md)'), 'README must link the brand policy')

for (const name of ['CONTRIBUTING.md', 'SECURITY.md']) {
  assert(read(name).trim().length > 0, `${name} must not be empty`)
}

console.log('Verified public repository governance contract.')

function assert(condition, message) {
  if (!condition) throw new Error(message)
}
