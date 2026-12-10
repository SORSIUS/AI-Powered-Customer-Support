const fs = require('node:fs')
const { createRequire } = require('node:module')

const fromExpo = createRequire(require.resolve('expo/package.json'))
const cliPackage = fromExpo.resolve('@expo/cli/package.json')
const fromCli = createRequire(cliPackage)
const sourcePath = fromCli.resolve('./build/src/utils/npm.js')
const source = fs.readFileSync(sourcePath, 'utf8')

const original = 'await pipeline(stream, transformStream, (0, _tar().extract)({'
const updated = 'await (0, _tar().extract)({\n        input: _stream().Readable.toWeb(stream.compose(transformStream)),'
if (source.includes(updated)) process.exit(0)

const close = '}, fileList));'
const start = source.indexOf(original)
const end = source.indexOf(close, start)
if (start === -1 || end === -1) {
  throw new Error('Expo CLI template extraction changed. Review the tar 8 compatibility patch.')
}

// Supply the stream explicitly to tar 8. Expo still hashes the input and applies its entry resolver.
const patched = source.slice(0, start) + updated +
  source.slice(start + original.length, end).replace('onentry:', 'onEntry:') +
  '}, fileList);' + source.slice(end + close.length)
fs.writeFileSync(sourcePath, patched)
