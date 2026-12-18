/**
 * Build the two runtime artifacts from the TypeScript sources:
 *   - dist/host/index.js   — ESM Host plugin entry (self-contained)
 *   - dist/client/index.js — DSH Client module wrapped in window.__ModuleLoader__.load
 *
 * The Client bundle externalizes only `react`, which the DSH browser module
 * table provides; the Host bundle only references Node built-ins.
 */
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const hostOut = path.join(dist, 'host', 'index.js')
const clientOut = path.join(dist, 'client', 'index.js')
const MODULE_ID = '@moving-hawk/dsh-pi-ai-oauth'

function indent(text, pad) {
  return text.split('\n').map(line => (line.length > 0 ? pad + line : line)).join('\n')
}

function assert(condition, message) {
  if (!condition) throw new Error(`build: ${message}`)
}

await rm(dist, { recursive: true, force: true })
await mkdir(path.dirname(hostOut), { recursive: true })
await mkdir(path.dirname(clientOut), { recursive: true })

// Host: bundle the TypeScript sources into one ESM file.
await build({
  entryPoints: [path.join(root, 'src/host/index.ts')],
  outfile: hostOut,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  logLevel: 'silent',
})

// Client: classic JSX + bundled local modules, externalizing the React module
// supplied by the browser module table. The wrapper registers the lazy factory.
const clientBuild = await build({
  entryPoints: [path.join(root, 'src/client/index.ts')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  globalName: '__dshPiAiOAuth',
  target: ['es2022'],
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  external: ['react'],
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  logLevel: 'silent',
})
const clientBundle = clientBuild.outputFiles[0].text
assert(clientBundle.includes('__dshPiAiOAuth'), 'client bundle has no global export object')
assert(!/window\s*\.\s*open\s*\(/.test(clientBundle), 'client bundle must not call window.open')

const required = [...clientBundle.matchAll(/\b(?:__)?require\(\s*(["'])([^"']+)\1\s*\)/g)].map(match => match[2])
const externalRequests = [...new Set(required)]
assert(externalRequests.includes('react'), 'client bundle does not request the external react module')
assert(externalRequests.every(id => id === 'react'), `client bundle requests unexpected externals: ${externalRequests.join(', ')}`)

const wrappedClient = `window.__ModuleLoader__.load({
  id: '${MODULE_ID}',
  factory(require) {
${indent(clientBundle.trimEnd(), '    ')}
    return __dshPiAiOAuth;
  },
});
`
await writeFile(clientOut, wrappedClient)

// Smoke-test the generated Host module: it must import and expose the plugin.
const hostModule = await import(`${pathToFileURL(hostOut).href}?build=${Date.now()}`)
assert(typeof hostModule.apply === 'function', 'host bundle does not export apply()')
assert(Array.isArray(hostModule.inject), 'host bundle does not export inject[]')
assert(hostModule.inject.includes('webServer'), 'host bundle must inject webServer')
assert(hostModule.inject.includes('authorization'), 'host bundle must inject authorization')
assert(hostModule.inject.includes('credentials'), 'host bundle must inject credentials')

// Smoke-test the generated Client registration and factory with a fake window.
let registration
const fakeWindow = {
  __ModuleLoader__: {
    load(value) { registration = value },
  },
}
// eslint-disable-next-line no-new-func -- deliberate syntax/registration smoke test
new Function('window', wrappedClient)(fakeWindow)
assert(registration !== undefined, 'client bundle did not call window.__ModuleLoader__.load')
assert(registration.id === MODULE_ID, `client registration id is ${String(registration.id)}`)
assert(typeof registration.factory === 'function', 'client registration has no factory()')
const clientExports = registration.factory((id) => {
  assert(id === 'react', `client factory requested unexpected module ${String(id)}`)
  return {
    createElement() { return null },
    Fragment: 'Fragment',
    useState() { return [undefined, () => {}] },
    useEffect() {},
    useRef() { return { current: undefined } },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useId() { return 'test-id' },
  }
})
assert(typeof clientExports.apply === 'function', 'client factory exports no apply()')
assert(Array.isArray(clientExports.inject) && clientExports.inject.includes('slots'), 'client plugin must inject slots')

// Smoke-test apply(): the OAuth section and its nav icon must pair up by id.
const registrations = []
clientExports.apply({
  slots: {
    inject(_key, callback) { callback(); return () => {} },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
})
const section = registrations.find(entry => entry.options.name === 'settings.section')
const icon = registrations.find(entry => entry.options.name === 'settings.section.icon')
assert(section !== undefined, 'client apply() registers no settings.section')
assert(icon !== undefined, 'client apply() registers no settings.section.icon')
assert(icon.options.id === section.options.id, 'settings.section.icon id must equal the settings.section id')
assert(typeof icon.component === 'function', 'settings.section.icon registrant is not a component')

console.log(`built ${path.relative(root, hostOut)} (${(await stat(hostOut)).size} bytes)`)
console.log(`built ${path.relative(root, clientOut)} (${Buffer.byteLength(wrappedClient)} bytes)`)
console.log('client external modules:', externalRequests.join(', '))
