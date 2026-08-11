process.env.LEKEOPEN_WEB_DISTRIBUTION = '1'
process.env.NODE_ENV = 'production'

import('vite').then(({ build }) => build({ mode: 'production' })).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
