const { fileURLToPath, pathToFileURL } = require('node:url')
const { createConnection, TextDocuments, TextDocumentSyncKind } = require('vscode-languageserver/node')
const { TextDocument } = require('vscode-languageserver-textdocument')
const { version } = require('./package.json')
const { analyze, tokenTypes } = require('./analyze.cjs')
const { findExport, forgetExports } = require('./exports.cjs')
const { resolveImport } = require('./resolve.cjs')
const { prefixRules, findGlobalComponent } = require('./prefixes.cjs')

const connection = createConnection(process.stdin, process.stdout)
const documents = new TextDocuments(TextDocument)
const cache = new Map()
const prefixOption = '--component-prefixes='
const rules = prefixRules(process.argv.find(arg => arg.startsWith(prefixOption))?.slice(prefixOption.length))

connection.onInitialize(() => ({
  serverInfo: { name: 'Vue Review', version },
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    definitionProvider: true,
    semanticTokensProvider: {
      legend: { tokenTypes, tokenModifiers: [] },
      full: true,
      range: true
    }
  }
}))

// 文档由编辑器同步。修改后等下一次请求再解析，关闭标签页时释放缓存。
documents.onDidChangeContent(({ document }) => cache.delete(document.uri))
documents.onDidClose(({ document }) => {
  cache.delete(document.uri)
  forgetExports(document.uri)
})

function getAnalysis(document) {
  if (!cache.has(document.uri)) cache.set(document.uri, analyze(document.getText()))
  return cache.get(document.uri)
}

// 标记按起点排序。滚动到文件中部时，二分定位到与可见范围相交的第一个标记。
function firstVisibleToken(colors, from) {
  let low = 0
  let high = colors.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (colors[mid].end <= from) low = mid + 1
    else high = mid
  }
  return low
}

// Winc 先请求可见区域，稍后再请求全文。两次请求和定义跳转共用当前版本的解析结果。
function semanticTokens({ textDocument, range }) {
  const document = documents.get(textDocument.uri)
  if (!document) return { data: [] }

  const from = range ? document.offsetAt(range.start) : 0
  const to = range ? document.offsetAt(range.end) : Infinity
  if (from >= to) return { data: [] }

  const { colors } = getAnalysis(document)
  // Winc 按行请求视口，但顶部固定行可能来自视口上方任意位置。新结果会替换旧高亮，
  // 因此从文档开头返回到视口末尾，避免固定行等到全文请求才恢复颜色。
  let index = 0
  if (range && range.start.character !== 0) index = firstVisibleToken(colors, from)
  const data = []
  let line = 0
  let column = 0
  // 首个标记相对文档开头，后续标记相对上一个标记。范围切到标记中间时返回完整标记。
  while (index < colors.length && colors[index].start < to) {
    const { start, end, type } = colors[index++]
    const position = document.positionAt(start)
    if (position.line !== document.positionAt(end).line) continue
    const lines = position.line - line
    const characters = lines === 0 ? position.character - column : position.character
    data.push(lines, characters, end - start, tokenTypes.indexOf(type), 0)
    line = position.line
    column = position.character
  }
  return { data }
}

connection.languages.semanticTokens.on(semanticTokens)
connection.languages.semanticTokens.onRange(semanticTokens)

function location(document, target) {
  const start = document.positionAt(target.start)
  const end = document.positionAt(target.end)
  return { uri: document.uri, range: { start, end } }
}

connection.onDefinition(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri)
  if (!document || !document.uri.startsWith('file:') || document.languageId !== 'vue') return null
  const offset = document.offsetAt(position)
  const hit = getAnalysis(document).references.find(item => item.start <= offset && offset < item.end)
  if (!hit) return null
  const { target } = hit
  if (target.selectors) return target.selectors.map(selector => location(document, selector))
  if (!target.specifier && !target.tag) return location(document, target)

  try {
    const from = fileURLToPath(document.uri)
    if (target.tag) return findGlobalComponent(from, target.tag, rules, documents)
    const file = resolveImport(from, target.specifier)
    if (!file) return null
    if (target.exported) return findExport(file, target.exported, documents)
    // 直接点击路径或默认导入的组件时，目标就是文件本身。
    const uri = pathToFileURL(file).href
    const start = { line: 0, character: 0 }
    return { uri, range: { start, end: start } }
  } catch (error) {
    // 配置或目标文件可能在点击时被删除、替换或拒绝访问。
    connection.console.warn('无法打开导入文件 ' + error.message)
    return null
  }
})

documents.listen(connection)
connection.listen()
