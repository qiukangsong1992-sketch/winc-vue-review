const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { parseScript, bindings } = require('./analyze.cjs')
const { resolveImport } = require('./resolve.cjs')

const MAX_BYTES = 256 * 1024
const MAX_FILES = 64
const MAX_REEXPORTS = 3
const indexes = new Map()

// Babel 的行号从 1 开始，列号与 LSP 一样按 UTF-16 计算。只保留位置，不缓存语法树。
function declaration(node, name = node.name) {
  const { line, column } = node.loc.start
  return {
    range: {
      start: { line: line - 1, character: column },
      end: { line: line - 1, character: column + name.length }
    }
  }
}

// 先收集模块内绑定，再关联导出名，兼容先导出后声明和先导入再转出的写法。
function indexExports(text, jsx) {
  const ast = parseScript(text, { jsx })
  const result = new Map()
  if (!ast) return result
  const locals = new Map()
  const stars = new Set()

  for (const statement of ast.program.body) {
    if (statement.type === 'ImportDeclaration') {
      for (const item of statement.specifiers) {
        if (item.type === 'ImportNamespaceSpecifier') continue
        const exported = item.imported?.name ?? item.imported?.value ?? 'default'
        locals.set(item.local.name, { specifier: statement.source.value, exported })
      }
    } else if (statement.type === 'ExportAllDeclaration') {
      stars.add(statement.source.value)
    }

    const node = statement.declaration || statement
    const ids = node.declarations?.flatMap(item => bindings(item.id)) || [node.id]
    for (const id of ids) {
      if (id?.type !== 'Identifier') continue
      const target = declaration(id)
      locals.set(id.name, target)
      if (statement.type === 'ExportNamedDeclaration') result.set(id.name, target)
    }
  }

  for (const statement of ast.program.body) {
    if (statement.type === 'ExportDefaultDeclaration') {
      const node = statement.declaration
      const name = node.type === 'Identifier' ? node.name : node.id?.name
      // 匿名对象或函数没有可点击的声明名，定位到 export default 所在行。
      result.set('default', locals.get(name) || declaration(statement, 'export'))
    }
    if (statement.type !== 'ExportNamedDeclaration') continue
    for (const item of statement.specifiers) {
      if (item.type !== 'ExportSpecifier') continue
      const name = item.exported.name ?? item.exported.value
      const original = item.local.name ?? item.local.value
      if (statement.source) {
        result.set(name, { specifier: statement.source.value, exported: original })
      } else if (locals.has(original)) {
        result.set(name, locals.get(original))
      }
    }
  }

  // 部分组件库同时从同一文件具名导入并 export *。只走已知同名绑定，不遍历星号分支。
  for (const [name, target] of locals) {
    if (!result.has(name) && target.exported === name && stars.has(target.specifier)) {
      result.set(name, target)
    }
  }
  return result
}

// 打开的模块以编辑器内容为准。磁盘模块每次校验文件状态，改写或替换后重新索引。
function readIndex(file, uri, document) {
  let stamp
  if (document) {
    stamp = document.version
  } else {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > MAX_BYTES) return
    stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  }
  const cached = indexes.get(uri)
  // 命中后移到队尾。缓存满时只淘汰最久没有使用的模块。
  indexes.delete(uri)
  if (cached?.stamp === stamp) {
    indexes.set(uri, cached)
    return cached.entries
  }

  const text = document ? document.getText() : fs.readFileSync(file, 'utf8')
  if (Buffer.byteLength(text) > MAX_BYTES) return
  const entries = indexExports(text, /\.[cm]?[jt]sx$/i.test(file))
  if (indexes.size >= MAX_FILES) indexes.delete(indexes.keys().next().value)
  indexes.set(uri, { stamp, entries })
  return entries
}

// 首个导入目标不计入转导出次数。循环、超限或无法确认导出时交回编辑器原生查找。
function findExport(file, name, documents) {
  const visited = new Set()
  for (let depth = 0; depth <= MAX_REEXPORTS; depth++) {
    const uri = pathToFileURL(file).href
    if (name === 'default' && /\.vue$/i.test(file)) {
      const start = { line: 0, character: 0 }
      return { uri, range: { start, end: start } }
    }
    if (!/\.[cm]?[jt]sx?$/i.test(file)) return null
    const key = `${uri}#${name}`
    if (visited.has(key)) return null
    visited.add(key)

    const target = readIndex(file, uri, documents.get(uri))?.get(name)
    if (!target) return null
    if (target.range) return { uri, range: target.range }
    if (depth === MAX_REEXPORTS) return null
    file = resolveImport(file, target.specifier)
    if (!file) return null
    name = target.exported
  }
}

// 文件重新打开时版本号可能从头开始，不能沿用上一次会话的索引。
function forgetExports(uri) {
  indexes.delete(uri)
}

module.exports = { findExport, forgetExports }
