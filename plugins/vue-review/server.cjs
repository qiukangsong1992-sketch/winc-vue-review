const fs = require('node:fs')
const { fileURLToPath, pathToFileURL } = require('node:url')
const { createConnection, TextDocuments, TextDocumentSyncKind } = require('vscode-languageserver/node')
const { TextDocument } = require('vscode-languageserver-textdocument')
const { analyze, tokenTypes, findExport } = require('./analyze.cjs')
const { resolveImport } = require('./resolve.cjs')

const connection = createConnection(process.stdin, process.stdout)
const documents = new TextDocuments(TextDocument)
const cache = new Map()

connection.onInitialize(() => ({
  serverInfo: { name: 'Vue Review', version: '0.3.2' },
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    definitionProvider: true,
    semanticTokensProvider: {
      legend: { tokenTypes, tokenModifiers: [] },
      full: true
    }
  }
}))

// 文档由编辑器同步。修改后等下一次请求再解析，关闭标签页时释放缓存。
documents.onDidChangeContent(({ document }) => cache.delete(document.uri))
documents.onDidClose(({ document }) => cache.delete(document.uri))

function getAnalysis(document) {
  if (!cache.has(document.uri)) cache.set(document.uri, analyze(document.getText()))
  return cache.get(document.uri)
}

connection.languages.semanticTokens.on(({ textDocument }) => {
  const document = documents.get(textDocument.uri)
  if (!document) return { data: [] }
  const data = []
  let line = 0
  let column = 0
  // LSP 用相对于上个标记的行列差传位置。多行注释和字符串交给编辑器原有配色。
  for (const { start, end, type } of getAnalysis(document).colors) {
    const position = document.positionAt(start)
    if (position.line !== document.positionAt(end).line) continue
    const lines = position.line - line
    const characters = lines === 0 ? position.character - column : position.character
    data.push(lines, characters, end - start, tokenTypes.indexOf(type), 0)
    line = position.line
    column = position.character
  }
  return { data }
})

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
  if (!target.specifier) return location(document, target)

  try {
    const file = resolveImport(fileURLToPath(document.uri), target.specifier)
    if (!file) return null
    const uri = pathToFileURL(file).href
    if (target.exported) {
      // 没找到直接导出时让 Winc 继续原生查找，避免把文件头误当成声明。
      if (!/\.[cm]?[jt]sx?$/i.test(file)) return null
      const source = documents.get(uri) || TextDocument.create(uri, '', 0, fs.readFileSync(file, 'utf8'))
      const declaration = findExport(source.getText(), target.exported, file.endsWith('x'))
      return declaration ? location(source, declaration) : null
    }
    // 直接点击路径或默认导入的组件时，目标就是文件本身。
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
