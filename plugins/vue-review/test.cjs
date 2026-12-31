const assert = require('node:assert/strict')
const { test } = require('node:test')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const manifest = require('./plugin.json')

// 使用实际打包文件，按编辑器的收发顺序验证协议，不依赖全局安装的语言服务。
function startServer(script = path.join(__dirname, 'vue-review.cjs'), prefixes = '{}') {
  const args = [script, '--stdio', '--component-prefixes=' + prefixes]
  const child = spawn(process.execPath, args, {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, NODE_PATH: '' }
  })
  let id = 0
  let buffer = Buffer.alloc(0)

  function send(method, params, requestId) {
    const json = JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })
    child.stdin.write('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json)
  }

  // 流可能拆分中文字符，收到完整的字节数后再转成文本。
  async function request(method, params) {
    send(method, params, ++id)
    while (true) {
      const header = buffer.indexOf('\r\n\r\n')
      if (header >= 0) {
        const length = Number(buffer.toString('ascii', 0, header).match(/Content-Length: (\d+)/i)[1])
        const end = header + 4 + length
        if (buffer.length >= end) {
          const message = JSON.parse(buffer.toString('utf8', header + 4, end))
          buffer = buffer.subarray(end)
          if (message.id !== id) continue
          assert.ifError(message.error)
          return message.result
        }
      }
      const [chunk] = await once(child.stdout, 'data')
      buffer = Buffer.concat([buffer, chunk])
    }
  }
  return { child, request, send }
}

function position(text, search, skip = 0) {
  const index = text.indexOf(search)
  assert.notEqual(index, -1, search)
  const lines = text.slice(0, index + skip).split('\n')
  return { line: lines.length - 1, character: lines.at(-1).length }
}

function decode(data, types, text) {
  const lines = text.split('\n')
  const colors = []
  let line = 0
  let column = 0
  let end = 0
  for (let i = 0; i < data.length; i += 5) {
    line += data[i]
    column = (data[i] ? 0 : column) + data[i + 1]
    assert.ok(data[i] || column >= end, '同一行的标记不能重叠')
    end = column + data[i + 2]
    assert.ok(end <= lines[line].length)
    colors.push([lines[line].slice(column, end), types[data[i + 3]]])
  }
  return colors
}

test('三平台默认路径匹配 Winc 配置目录，并允许手动选择服务文件', () => {
  const setting = manifest.contributes.settings.find(item => item.key === 'serverPath')
  const server = manifest.contributes.languageServers.find(item => item.language === 'vue')
  const suffix = `winc/plugins/${manifest.id}/vue-review.cjs`
  assert.deepEqual([...manifest.platforms].sort(), ['linux', 'macos', 'windows'])
  assert.equal(setting.type, 'choice')
  assert.equal(setting.default ?? '', '')
  assert.equal(setting.discover.browse, 'file')
  assert.deepEqual(setting.discover.auto, {
    windows: `~/AppData/Roaming/${suffix}`,
    macos: `~/Library/Application Support/${suffix}`,
    linux: `~/.config/${suffix}`
  })
  assert.equal(server.command, 'node')
  const prefixes = manifest.contributes.settings.find(item => item.key === 'componentPrefixes')
  assert.equal(prefixes.type, 'string')
  assert.equal(prefixes.default, '{}')
  assert.deepEqual(server.args, [
    '${setting:serverPath}', '--stdio', '--component-prefixes=${setting:componentPrefixes}'
  ])
})

test('从含空格的安装路径启动，并通过 @ 跳转到中文目录', { timeout: 10000 }, async t => {
  // 用临时目录模拟本机安装位置，避免读取或覆盖用户已安装的插件。
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'Vue Review 测试 '))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const platform = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform]
  const setting = manifest.contributes.settings.find(item => item.key === 'serverPath')
  const script = path.join(home, setting.discover.auto[platform].slice(2))
  fs.mkdirSync(path.dirname(script), { recursive: true })
  fs.copyFileSync(path.join(__dirname, 'vue-review.cjs'), script)

  // 用已有的打包产物充当导入目标，验证默认 src 别名、目录入口和 URI 编码。
  const project = path.join(home, '示例项目 #1')
  const target = path.join(project, 'src', '组件', 'index.cjs')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(path.join(__dirname, 'package.json'), path.join(project, 'package.json'))
  fs.copyFileSync(script, target)

  const { child, request, send } = startServer(script)
  t.after(() => child.kill())
  await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  send('initialized', {})
  const uri = pathToFileURL(path.join(project, '首页.vue')).href
  const text = [
    '<template><UserCard /></template>',
    '<script setup>',
    "import UserCard from '@/组件'",
    '</script>'
  ].join('\n')
  send('textDocument/didOpen', { textDocument: { uri, languageId: 'vue', version: 1, text } })
  const hit = await request('textDocument/definition', {
    textDocument: { uri },
    position: position(text, 'UserCard')
  })
  assert.equal(hit.uri, pathToFileURL(target).href)
})

test('按需跳转到公共组件和 npm 入口，找不到具名导出时不误跳', { timeout: 15000 }, async t => {
  // 在临时工作区模拟上层依赖、项目内依赖和目录联接，不依赖机器上安装的 UI 库。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Vue Review 依赖 '))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const project = path.join(root, 'apps', 'web')
  const modules = path.join(project, 'node_modules')
  const shared = path.join(root, '公共组件')

  function fixture(relative, metadata) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // 跳转只依赖文件是否存在，入口用空文件即可。
    fs.writeFileSync(file, metadata ? JSON.stringify(metadata) : '')
    return pathToFileURL(file).href
  }

  fixture('apps/web/package.json', {})
  fixture('apps/web/tsconfig.json', { compilerOptions: { paths: { local: ['src/local.vue'] } } })
  const local = fixture('apps/web/src/local.vue')
  fixture('apps/web/node_modules/local/index.js')
  fixture('公共组件/src/DataTable/index.vue')
  fixture('公共组件/src/DataTable/index.js')
  fixture('公共组件/src/TextInput.vue')
  const link = path.join(modules, 'shared-ui')
  fs.symlinkSync(shared, link, process.platform === 'win32' ? 'junction' : 'dir')
  fixture('node_modules/@ui/drag/package.json', {
    exports: { '.': { import: './esm/index.mjs', require: './lib/index.cjs' } }
  })
  const drag = fixture('node_modules/@ui/drag/esm/index.mjs')
  fixture('node_modules/@ui/drag/lib/index.cjs')
  fixture('apps/web/node_modules/ui/package.json', { module: 'es/index.mjs', main: 'index.js' })
  const ui = fixture('apps/web/node_modules/ui/es/index.mjs')
  fixture('apps/web/node_modules/ui/index.js')
  fixture('node_modules/ui/index.js')
  fixture('apps/web/node_modules/crop/package.json', { main: './dist/crop.js' })
  const crop = fixture('apps/web/node_modules/crop/dist/crop.js')

  const { child, request, send } = startServer()
  t.after(() => child.kill())
  await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  send('initialized', {})
  const uri = pathToFileURL(path.join(project, 'src', '页面.vue')).href
  const text = [
    '<template>',
    '  <data-table></data-table><TextInput /><DragBox /><MyCrop />',
    '  <UiButton /><Local /><GlobalCard />',
    '</template>',
    '<script>',
    "import DataTable from 'shared-ui/src/DataTable'",
    "import TextInput from 'shared-ui/src/TextInput'",
    "import DragBox from '@ui/drag'",
    "import Crop from 'crop'",
    "import { Button as UiButton } from 'ui'",
    "import Local from 'local'",
    "import Missing from 'ui/missing'",
    "import Escape from 'ui/../../src/local.vue'",
    'export default { components: { MyCrop: Crop } }',
    '</script>'
  ].join('\n')
  send('textDocument/didOpen', { textDocument: { uri, version: 1, languageId: 'vue', text } })

  function jump(word, skip = 1) {
    return request('textDocument/definition', { textDocument: { uri }, position: position(text, word, skip) })
  }

  // 保留 node_modules 中的联接路径，避免编辑器另开真实路径下的同一文件。
  const linked = file => pathToFileURL(path.join(link, file)).href
  for (const where of ['<data-table', '/data-table', 'DataTable', 'shared-ui/src/DataTable']) {
    assert.equal((await jump(where))?.uri, linked('src/DataTable/index.vue'))
  }
  assert.equal((await jump('TextInput'))?.uri, linked('src/TextInput.vue'))
  assert.equal((await jump('DragBox'))?.uri, drag)
  assert.equal((await jump('import DragBox', 8))?.uri, drag)
  assert.equal((await jump('@ui/drag'))?.uri, drag)
  assert.equal((await jump('MyCrop'))?.uri, crop)
  assert.equal((await jump('Local'))?.uri, local)
  assert.equal((await jump("'ui'"))?.uri, ui)
  assert.equal(await jump('UiButton'), null)
  assert.equal(await jump('as UiButton', 4), null)
  assert.equal(await jump('GlobalCard'), null)
  assert.equal(await jump('ui/missing'), null)
  assert.equal(await jump('ui/../../'), null)
})

test('本地和 npm 具名导出按需追踪，限制层数、文件大小并更新缓存', { timeout: 15000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Vue Review 转导出 '))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 依赖只在临时项目里创建。入口含有抛错语句，跳转时只能静态解析。
  function fixture(relative, content) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf8')
    return pathToFileURL(file).href
  }

  fixture('package.json', '{}')
  const entry = fixture('node_modules/ui/index.js', [
    "import { default as Card } from './card'",
    'export { Card as Panel }',
    "import { Dialog } from './dialog'",
    "export * from './dialog'",
    "throw new Error('do not execute')"
  ].join('\n'))
  const card = fixture('node_modules/ui/card/index.js', '\nconst Card = {}\nexport default Card')
  const dialog = fixture('node_modules/ui/dialog.js', 'export const Dialog = {}')
  const barrel = fixture('src/api/index.ts', [
    "export { default as client } from './client'",
    "export { read as getData } from './read'",
    "export { default as LocalCard } from './Card.vue'",
    "export { cycle } from './cycle'",
    "export { big } from './large'",
    "export { atLimit, tooDeep } from './one'"
  ].join('\n'))
  const client = fixture('src/api/client.ts', '\nexport default { load() {} }')
  const read = fixture('src/api/read.ts', 'export function read() {}')
  const localCard = fixture('src/api/Card.vue', '')
  fixture('src/api/cycle.ts', "export { cycle } from './index'")
  fixture('src/api/large.ts', 'export const big = 1\n//' + 'x'.repeat(256 * 1024))
  fixture('src/api/one.ts', "export { atLimit, tooDeep } from './two'")
  fixture('src/api/two.ts', "export { atLimit, tooDeep } from './three'")
  const third = fixture('src/api/three.ts', "export class atLimit {}\nexport { tooDeep } from './four'")
  fixture('src/api/four.ts', 'export const tooDeep = 1')

  const { child, request, send } = startServer()
  t.after(() => child.kill())
  await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  send('initialized', {})
  const uri = pathToFileURL(path.join(root, '首页.vue')).href
  const text = [
    '<template><my-panel /><LocalCard /><Dialog /></template>',
    '<script setup>',
    "import { Panel as MyPanel, Dialog, Unknown } from 'ui'",
    "import { client, getData, LocalCard, cycle, big, atLimit, tooDeep } from '@/api'",
    '</script>'
  ].join('\n')
  send('textDocument/didOpen', { textDocument: { uri, languageId: 'vue', version: 1, text } })

  function jump(word, skip = 1) {
    return request('textDocument/definition', { textDocument: { uri }, position: position(text, word, skip) })
  }

  for (const word of ['my-panel', 'Panel as', 'MyPanel']) {
    const hit = await jump(word)
    assert.equal(hit.uri, card)
    assert.deepEqual(hit.range.start, { line: 1, character: 6 })
  }
  assert.equal((await jump("'ui'")).uri, entry)
  assert.equal((await jump('@/api')).uri, barrel)
  assert.equal((await jump('LocalCard')).uri, localCard)
  assert.equal((await jump('Dialog')).uri, dialog)
  assert.equal((await jump('client')).uri, client)
  assert.equal((await jump('client')).range.start.line, 1)
  assert.equal((await jump('getData')).uri, read)
  assert.equal((await jump('atLimit')).uri, third)
  for (const word of ['cycle', 'big', 'tooDeep', 'Unknown']) {
    assert.equal(await jump(word), null)
  }

  // 先验证重新写入的磁盘文件，再验证未保存的修改和关闭文档后的回退。
  fixture('src/api/read.ts', '\n\nexport function read() {}')
  assert.equal((await jump('getData')).range.start.line, 2)
  send('textDocument/didOpen', {
    textDocument: { uri: read, languageId: 'typescript', version: 1, text: '\nexport const read = 1' }
  })
  assert.equal((await jump('getData')).range.start.line, 1)
  send('textDocument/didChange', {
    textDocument: { uri: read, version: 2 },
    contentChanges: [{ text: 'export const other = 1' }]
  })
  assert.equal(await jump('getData'), null)
  send('textDocument/didClose', { textDocument: { uri: read } })
  assert.equal((await jump('getData')).range.start.line, 2)
})

test('全局组件按前缀跳转，已导入、局部注册和 setup 声明优先', { timeout: 20000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Vue Review 前缀 '))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 模拟多个 UI 库共存。只在临时项目放置静态声明，不依赖外部安装。
  function fixture(relative, text) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text, 'utf8')
    return pathToFileURL(file).href
  }

  const ant = fixture('node_modules/ant-design-vue/index.js', 'export const Empty = {}')
  const vant = fixture('node_modules/vant/index.js', 'export const CheckboxGroup = {}')
  const plus = fixture('node_modules/element-plus/index.js', 'export const ElFormItem = {}')
  const legacy = fixture('app/node_modules/element-ui/packages/form-item/index.js', 'export default {}')
  const custom = fixture('node_modules/@company/ui/index.js', 'export const QyTable = {}, QyEmpty = {}')
  const local = fixture('local.vue', '')

  async function open(prefixes, text, file = 'Page.vue') {
    const { child, request, send } = startServer(undefined, prefixes)
    t.after(() => child.kill())
    await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
    send('initialized', {})
    const uri = pathToFileURL(path.join(root, file)).href
    send('textDocument/didOpen', { textDocument: { uri, languageId: 'vue', version: 1, text } })
    return async word => {
      const hit = await request('textDocument/definition', {
        textDocument: { uri }, position: position(text, word, 1)
      })
      return hit?.uri
    }
  }

  const tags = [
    '<template>',
    '  <a-empty></a-empty><AEmpty /><van-checkbox-group /><VanCheckboxGroup />',
    '  <el-form-item /><ElFormItem /><qy-table /><QyTable /><a-unknown /><qy-ui-table />',
    '</template>'
  ].join('\n')
  const jump = await open('{}', tags)
  assert.equal(await jump('a-empty'), ant)
  assert.equal(await jump('/a-empty'), ant)
  assert.equal(await jump('AEmpty'), ant)
  assert.equal(await jump('van-checkbox-group'), vant)
  assert.equal(await jump('VanCheckboxGroup'), vant)
  assert.equal(await jump('el-form-item'), plus)
  assert.equal(await jump('a-unknown'), undefined)
  assert.equal(await jump('qy-table'), undefined)

  const nearest = await open('{}', tags, 'app/Child.vue')
  assert.equal(await nearest('ElFormItem'), legacy)
  const settings = JSON.stringify({
    'qy-': { package: '@company/ui', exportPrefix: 'Qy' },
    'qy-ui-': { package: '@company/ui', exportPrefix: 'Qy' },
    'a-': { package: '@company/ui', exportPrefix: 'Qy' },
    'van-': false
  }, null, 2).replaceAll('\n', ' ')
  const configured = await open(settings, tags)
  assert.equal(await configured('a-empty'), custom)
  assert.equal(await configured('qy-table'), custom)
  assert.equal(await configured('QyTable'), custom)
  assert.equal(await configured('qy-ui-table'), custom)
  assert.equal(await configured('van-checkbox-group'), undefined)
  assert.equal(await configured('ElFormItem'), plus)

  const localTags = await open(settings, [
    tags,
    '<script setup>',
    "import AEmpty from './local.vue'",
    'const ElFormItem = {}',
    '</script>',
    '<script>',
    "import OwnTable from './local.vue'",
    'export default { components: { QyTable: OwnTable } }',
    '</script>'
  ].join('\n'))
  assert.equal(await localTags('a-empty'), local)
  assert.equal(await localTags('QyTable'), local)
  assert.equal(await localTags('el-form-item'), pathToFileURL(path.join(root, 'Page.vue')).href)

  const malformed = await open('{', tags)
  assert.equal(await malformed('AEmpty'), ant)
})

test('高亮、定义、增量同步和关闭', { timeout: 10000 }, async t => {
  const { child, request, send } = startServer()
  t.after(() => child.kill())
  const init = await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  const { semanticTokensProvider, definitionProvider, completionProvider } = init.capabilities
  assert.equal(definitionProvider, true)
  assert.equal(completionProvider, undefined)
  const types = semanticTokensProvider.legend.tokenTypes
  send('initialized', {})

  const uri = pathToFileURL(path.join(__dirname, '示例.vue')).href
  const textDocument = { uri }
  const text = [
    '<template>',
    '  <div class="普通文本">中文😀<user-card v-if="show" v-model="value" @click="save(value)" />',
    '    <i v-for="product in PRODUCTS" :key="product.id">{{ product.name }}</i>',
    '    <van-form><UserCard></UserCard></van-form>',
    '  </div>',
    '</template>',
    '<script setup lang="ts">',
    "import UserCard from './server.cjs'",
    'const show: boolean = true',
    'const value = 1',
    'const PRODUCTS = []',
    'function save(n: number) {}',
    '</script>'
  ].join('\r\n')
  send('textDocument/didOpen', { textDocument: { uri, languageId: 'vue', version: 1, text } })
  const tokens = await request('textDocument/semanticTokens/full', { textDocument })
  const colors = decode(tokens.data, types, text)
  // 组件与模板块使用命名空间色。原生标签和静态属性留给编辑器，插件不覆盖。
  const componentNames = colors.filter(([, type]) => type === 'namespace').map(([name]) => name)
  assert.deepEqual(componentNames, [
    'template', 'user-card', 'van-form', 'UserCard', 'UserCard', 'van-form', 'template'
  ])
  assert.deepEqual(colors.filter(([, type]) => type !== 'namespace'), [
    ['show', 'property'], ['value', 'property'], ['save', 'function'],
    ['(', 'operator'], ['value', 'property'], [')', 'operator'],
    ['product', 'variable'], ['in', 'keyword'], ['PRODUCTS', 'enumMember'],
    ['product', 'variable'], ['.', 'operator'], ['id', 'property'],
    ['product', 'variable'], ['.', 'operator'], ['name', 'property']
  ])

  function jump(search) {
    return request('textDocument/definition', { textDocument, position: position(text, search, 1) })
  }
  for (const search of ['user-card', 'UserCard', '/UserCard', './server.cjs']) {
    const hit = await jump(search)
    assert.equal(hit.uri, new URL('./server.cjs', uri).href)
  }
  const imported = await request('textDocument/definition', {
    textDocument,
    position: position(text, 'import UserCard', 7)
  })
  assert.equal(imported.uri, new URL('./server.cjs', uri).href)
  assert.deepEqual((await jump('show')).range.start, position(text, 'show: boolean'))
  assert.deepEqual((await jump('product.name')).range.start, position(text, 'product in'))
  assert.equal(await jump('van-form'), null)
  assert.equal(await jump('普通文本'), null)

  const range = { start: position(text, 'show'), end: position(text, 'show', 4) }
  send('textDocument/didChange', {
    textDocument: { uri, version: 2 },
    contentChanges: [{ range, text: 'value' }]
  })
  assert.deepEqual((await jump('show')).range.start, position(text, 'value = 1'))
  const updated = await request('textDocument/semanticTokens/full', { textDocument })
  const refreshed = decode(updated.data, types, text.replace('show', 'value'))
  assert.deepEqual(refreshed.find(([, type]) => type === 'property'), ['value', 'property'])
  send('textDocument/didClose', { textDocument })
  assert.equal(await jump('show'), null)
  await request('shutdown', null)
  const exited = once(child, 'exit')
  send('exit')
  assert.equal((await exited)[0], 0)
})

test('组件改名时保留固定行高亮，正文、全文和定义跳转位置一致', { timeout: 10000 }, async t => {
  const { child, request, send } = startServer()
  t.after(() => child.kill())
  const init = await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  const provider = init.capabilities.semanticTokensProvider
  assert.equal(init.serverInfo.version, manifest.version)
  assert.equal(provider.range, true)
  assert.equal(provider.full, true)
  const types = provider.legend.tokenTypes
  send('initialized', {})

  const uri = pathToFileURL(path.join(__dirname, '改名.vue')).href
  const textDocument = { uri }
  let version = 1
  let name = 'AppEmptyState'
  let text = [
    '<template>',
    '  <PanelContainer v-if="account">',
    '    中文😀<AppEmptyState v-if="loadError" :description="loadError" />',
    '    <NextCard />',
    '  </PanelContainer>',
    '</template>',
    '<script setup>const loadError = false</script>'
  ].join('\r\n')
  send('textDocument/didOpen', { textDocument: { uri, languageId: 'vue', version, text } })

  const range = { start: { line: 2, character: 0 }, end: { line: 3, character: 0 } }
  function visible(area = range) {
    return request('textDocument/semanticTokens/range', { textDocument, range: area })
  }

  // 固定行在请求范围上方。正文改名时，Winc 仍用这次响应绘制父组件和它的绑定。
  const pinned = [['template', 'namespace'], ['PanelContainer', 'namespace'], ['account', 'property']]
  for (const change of ['', '1', '1', 'backspace', 'backspace']) {
    if (change) {
      const deleting = change === 'backspace'
      const end = position(text, name, name.length)
      const start = deleting ? { ...end, character: end.character - 1 } : end
      const next = deleting ? name.slice(0, -1) : name + change
      send('textDocument/didChange', {
        textDocument: { uri, version: ++version },
        contentChanges: [{ range: { start, end }, text: deleting ? '' : change }]
      })
      text = text.replace(name, next)
      name = next
    }

    const expected = [...pinned, [name, 'namespace'], ['loadError', 'property'], ['loadError', 'property']]
    const first = await visible()
    assert.deepEqual(decode(first.data, types, text), expected)
    const full = await request('textDocument/semanticTokens/full', { textDocument })
    assert.deepEqual(full.data.slice(0, first.data.length), first.data)
    assert.deepEqual(decode(full.data, types, text).at(-1), ['template', 'namespace'])
    const target = await request('textDocument/definition', {
      textDocument, position: position(text, 'loadError')
    })
    assert.deepEqual(target.range.start, position(text, 'loadError = false'))
  }

  // 精确到列的查询只返回相交的标记，空范围不应带出固定行。
  const start = position(text, 'loadError', 2)
  const end = position(text, 'loadError', 5)
  const part = await visible({ start, end })
  assert.deepEqual(decode(part.data, types, text), [['loadError', 'property']])
  const empty = await visible({ start, end: start })
  assert.deepEqual(empty.data, [])

  const next = await visible({ start: range.end, end: { line: 4, character: 0 } })
  const scrolled = decode(next.data, types, text)
  assert.deepEqual(scrolled.slice(0, pinned.length), pinned)
  assert.deepEqual(scrolled.at(-1), ['NextCard', 'namespace'])
  send('textDocument/didClose', { textDocument })
  assert.deepEqual((await visible()).data, [])
})

test('按单个类名跳转，无法确定目标时交还原生查找', { timeout: 10000 }, async t => {
  const { child, request, send } = startServer()
  t.after(() => child.kill())
  await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  send('initialized', {})

  const uri = pathToFileURL(path.join(__dirname, '样式.vue')).href
  const textDocument = { uri }
  const text = [
    '<template>',
    '  <div class="label required unknown shared" :class="{ active: enabled }" />',
    '  <i :class="[ok ? \'first\' : \'second\', { \'has-error\': failed }]" />',
    '  <p v-bind:class="enabled && \'is-on\'" />',
    '</template>',
    '<script setup>',
    "import { missing } from './server.cjs'",
    'const enabled = true',
    'const active = false',
    'function run(enabled) { return enabled }',
    '</script>',
    '<style scoped>',
    '/* .unknown {} */ .other.required {}',
    '.label { content: ".unknown {}" }',
    '.label.required::before {}',
    '.label.active {} .shared {}',
    '.first, .second {}',
    '</style>',
    '<style lang="scss">',
    '.group { :deep(.has-error) {} &.is-on {} }',
    '.shared {}',
    '</style>'
  ].join('\r\n')
  send('textDocument/didOpen', { textDocument: { uri, languageId: 'vue', version: 1, text } })
  function jump(search, skip = 1) {
    return request('textDocument/definition', { textDocument, position: position(text, search, skip) })
  }
  for (const [name, selector] of [
    ['label', '.label {'], ['required', '.required::before'], ['active', '.active'],
    ['first', '.first'], ['second', '.second'], ['has-error', '.has-error'], ['is-on', '.is-on']
  ]) {
    const hits = await jump(name)
    assert.equal(hits.length, 1, name)
    assert.deepEqual(hits[0].range.start, position(text, selector, 1))
    assert.deepEqual(hits[0].range.end, position(text, selector, name.length + 1))
  }
  assert.equal((await jump('shared')).length, 2)
  assert.deepEqual((await jump('enabled')).range.start, position(text, 'enabled = true'))
  assert.equal(await jump('unknown'), null)
  assert.equal(await jump('missing'), null)
  assert.equal(await jump('return enabled', 8), null)
  assert.equal(await jump('enabled = true'), null)

  // 未保存时修改选择器，下一次跳转应使用新文本，不能返回旧行号。
  send('textDocument/didChange', {
    textDocument: { uri, version: 2 },
    contentChanges: [{ text: text.replaceAll('.required', '.optional') }]
  })
  assert.equal(await jump('required'), null)
})

test('样式块单独着色，模板属性和脚本不受影响', { timeout: 10000 }, async t => {
  const { child, request, send } = startServer()
  t.after(() => child.kill())
  const init = await request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
  const types = init.capabilities.semanticTokensProvider.legend.tokenTypes
  send('initialized', {})

  const uri = pathToFileURL(path.join(__dirname, '样式配色.vue')).href
  const textDocument = { uri }
  const text = [
    '<template><div class="confirm-btn" :title="info.width" /></template>',
    '<script setup>const info = { width: "44px" }</script>',
    '<style scoped>',
    '/* .ignored { color: #fff } */',
    '.confirm-btn { width: 100%; height: 44px; background: #f5f5f5; padding: 0 }',
    '.recharge-header { display: flex; align-items: center; justify-content: space-between; }',
    '.row { border: 1px solid var(--line); color: v-bind(theme.color); display: inline flex !important }',
    '</style>',
    '<style lang="scss">',
    '.gap { padding: $gap; width: calc(100% - 4px); }',
    '.card { &:deep(.item) { margin: -.5rem 100vh; content: "99px"; } }',
    '</style>'
  ].join('\r\n')
  send('textDocument/didOpen', { textDocument: { uri, languageId: 'vue', version: 1, text } })
  const tokens = await request('textDocument/semanticTokens/full', { textDocument })
  const colors = decode(tokens.data, types, text)
  assert.deepEqual(colors.slice(0, 5), [
    ['template', 'namespace'], ['info', 'property'], ['.', 'operator'],
    ['width', 'property'], ['template', 'namespace']
  ])
  assert.deepEqual(colors.slice(5, 20), [
    ['style', 'namespace'], ['.', 'operator'], ['confirm-btn', 'label'], ['{', 'operator'],
    ['width', 'attribute'], ['100', 'number'], ['%', 'string'],
    ['height', 'attribute'], ['44', 'number'], ['px', 'string'],
    ['background', 'attribute'], ['#f5f5f5', 'function'],
    ['padding', 'attribute'], ['0', 'number'], ['}', 'operator']
  ])
  // 属性名与普通值必须分色。不能把函数名、变量名和运算符一起染绿。
  assert.deepEqual(colors.slice(20, 30), [
    ['.', 'operator'], ['recharge-header', 'label'], ['{', 'operator'],
    ['display', 'attribute'], ['flex', 'string'],
    ['align-items', 'attribute'], ['center', 'string'],
    ['justify-content', 'attribute'], ['space-between', 'string'], ['}', 'operator']
  ])
  const values = colors.slice(30).filter(([, type]) => ['label', 'number', 'string', 'keyword'].includes(type))
  assert.deepEqual(values, [
    ['row', 'label'], ['1', 'number'], ['px', 'string'], ['solid', 'string'],
    ['inline', 'string'], ['flex', 'string'], ['important', 'keyword'],
    ['gap', 'label'], ['100', 'number'], ['%', 'string'], ['4', 'number'], ['px', 'string'],
    ['card', 'label'], ['item', 'label'], ['-.5', 'number'],
    ['rem', 'string'], ['100', 'number'], ['vh', 'string']
  ])
})

module.exports = { startServer, position, decode }
