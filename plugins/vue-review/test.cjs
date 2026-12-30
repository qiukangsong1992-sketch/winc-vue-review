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
function startServer(script = path.join(__dirname, 'vue-review.cjs')) {
  const child = spawn(process.execPath, [script, '--stdio'], {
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
  assert.deepEqual(server.args, ['${setting:serverPath}', '--stdio'])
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
