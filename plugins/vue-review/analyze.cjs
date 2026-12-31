const babel = require('@babel/parser')
const { parse, NodeTypes, ElementTypes } = require('@vue/compiler-dom')
const { indexStyles, linkClasses, classWords, boundClasses } = require('./styles.cjs')

// 所有位置都使用原始字符串的 UTF-16 偏移，中文、表情和 CRLF 无需单独换算。
// 先记录脚本声明，再用模板里的使用位置关联目标。整个过程不启动 TypeScript 服务。
const tokenTypes = [
  'variable', 'property', 'function', 'namespace', 'keyword',
  'operator', 'number', 'string', 'comment', 'enumMember', 'label', 'attribute'
]

function parseScript(code, { jsx = false, tokens = false } = {}) {
  const plugins = ['typescript', 'decorators-legacy']
  if (jsx) plugins.push('jsx')
  try {
    return babel.parse(code, {
      sourceType: 'module',
      plugins,
      errorRecovery: true,
      tokens
    })
  } catch (error) {
    // 正在编辑的表达式可能没有闭合，只跳过这一段。
    if (!(error instanceof SyntaxError)) throw error
  }
}

// 取出解构赋值里的本地名字，例如 const { name: title } = props 中的 title。
function bindings(pattern) {
  switch (pattern.type) {
    case 'Identifier':
      return [pattern]
    case 'RestElement':
      return bindings(pattern.argument)
    case 'AssignmentPattern':
      return bindings(pattern.left)
    case 'ObjectPattern':
      return pattern.properties.flatMap(item => bindings(item.value || item))
    case 'ArrayPattern':
      return pattern.elements.filter(Boolean).flatMap(bindings)
    default:
      return []
  }
}

function analyze(text) {
  // 模板未闭合时保留 Vue 解析器能识别的节点，避免整页高亮一起消失。
  const root = parse(text, { parseMode: 'sfc', onError() {} })
  const declarations = new Map()
  const components = new Map()
  const references = []
  const colors = []
  const styles = indexStyles(root.children, color)

  function reference(start, end, target) {
    if (target) references.push({ start, end, target })
  }

  function color(start, end, type) {
    if (end > start) colors.push({ start, end, type })
  }

  // Vue 允许将同一个导入写成 UserCard 或 user-card。
  function componentKey(name) {
    return name.replaceAll('-', '').toLowerCase()
  }

  function readScript(block) {
    const content = block.children[0]?.loc
    if (!content) return
    const lang = block.props.find(prop => prop.name === 'lang')?.value?.content
    const ast = parseScript(content.source, { jsx: lang !== 'ts' })
    if (!ast) return
    const base = content.start.offset
    const setup = block.props.some(prop => prop.name === 'setup')

    function declare(id) {
      const start = base + id.start
      const target = { start, end: start + id.name.length }
      declarations.set(id.name, target)
      // setup 内声明的同名组件也应优先于全局组件库。
      if (setup && /^[A-Z]/.test(id.name)) components.set(componentKey(id.name), target)
    }

    for (const statement of ast.program.body) {
      if (statement.type !== 'ImportDeclaration') continue
      const specifier = statement.source.value
      if (!specifier) continue
      const target = { specifier }
      reference(base + statement.source.start, base + statement.source.end, target)
      for (const item of statement.specifiers) {
        const exported = item.imported?.name ?? item.imported?.value
        const imported = exported && exported !== 'default' ? { specifier, exported } : target
        declarations.set(item.local.name, imported)
        // import { Button as MyButton } 中，原名和别名都指向同一个导出。
        if (item.imported && item.imported.start !== item.local.start) {
          reference(base + item.imported.start, base + item.imported.end, imported)
        }
        reference(base + item.local.start, base + item.local.end, imported)
        // 模板中的别名也保留原始导出名，避免把具名组件误当成整包的默认组件。
        components.set(componentKey(item.local.name), imported)
      }
    }

    for (const statement of ast.program.body) {
      const node = statement.declaration || statement
      if (node.type === 'VariableDeclaration') {
        for (const item of node.declarations) bindings(item.id).forEach(declare)
      } else if (node.id?.type === 'Identifier') {
        declare(node.id)
      }

      // 兼容普通 script 中 components: { MyCard: ImportedCard } 的注册方式。
      if (statement.type !== 'ExportDefaultDeclaration') continue
      const options = node.type === 'CallExpression' ? node.arguments[0] : node
      for (const group of options?.properties || []) {
        const name = group.key?.name
        let object = group.value
        if (name === 'data') {
          const body = group.body || group.value?.body
          object = body?.body?.find(item => item.type === 'ReturnStatement')?.argument
        }
        for (const item of object?.properties || []) {
          const key = item.key?.name || item.key?.value
          if (typeof key !== 'string') continue
          if (name === 'components') {
            const registration = { start: base + item.key.start, end: base + item.key.end }
            components.set(componentKey(key), declarations.get(item.value?.name) || registration)
          } else if (['data', 'computed', 'methods', 'props'].includes(name) && item.key.name) {
            declare(item.key)
          }
        }
      }
    }
  }

  // 指令值可能是对象、函数调用或多条事件语句。括号让对象字面量按表达式解析。
  function expression(loc, scope, event = false, classes) {
    const code = event ? loc.source : '(' + loc.source + ')'
    const base = loc.start.offset - (event ? 0 : 1)
    const ast = parseScript(code, { tokens: true })
    if (!ast) return
    const tokens = ast.tokens
    if (classes) boundClasses(classes, ast.program.body[0]?.expression, text, base)

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      const start = base + token.start
      const end = base + token.end
      if (start < loc.start.offset || end > loc.end.offset || start === end) continue

      const label = token.type.label
      const name = token.value
      let type = 'operator'
      if (label === 'name') {
        const member = ['.', '?.'].includes(tokens[i - 1]?.type.label)
        const call = tokens[i + 1]?.type.label === '('
        // 循环变量来自当前模板，其他绑定来自组件实例，使用不同的主题颜色。
        if (call) type = 'function'
        else if (member) type = 'property'
        else if (scope.has(name)) type = 'variable'
        else if (/^[A-Z][A-Z_0-9]+$/.test(name)) type = 'enumMember'
        else type = 'property'

        const classKey = classes?.some(item => item.start === start)
        if (!member && !classKey) reference(start, end, scope.get(name) || declarations.get(name))
      } else if (token.type.keyword) {
        type = 'keyword'
      } else if (['string', 'template', 'regexp', '`'].includes(label)) {
        type = 'string'
      } else if (['num', 'bigint', 'decimal'].includes(label)) {
        type = 'number'
      } else if (typeof token.type === 'string') {
        type = 'comment'
      }
      color(start, end, type)
    }
  }

  // 先解析列表来源，再把循环变量放进当前元素和子元素的作用域。兄弟节点互不影响。
  function loopScope(loop, parent) {
    const scope = new Map(parent)
    expression(loop.source.loc, parent)
    let last = 0
    for (const alias of [loop.value, loop.key, loop.index]) {
      if (!alias) continue
      const { start, end, source } = alias.loc
      last = end.offset
      if (!/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(source)) continue
      scope.set(source, { start: start.offset, end: end.offset })
      color(start.offset, end.offset, 'variable')
    }
    if (last) {
      const separator = text.slice(last, loop.source.loc.start.offset).match(/\b(in|of)\b/)
      if (separator) {
        const start = last + separator.index
        color(start, start + 2, 'keyword')
      }
    }
    return scope
  }

  function visit(node, parent) {
    if (node.type === NodeTypes.INTERPOLATION) {
      expression(node.content.loc, parent)
      return
    }
    if (node.type !== NodeTypes.ELEMENT) return

    // Vue 能识别未显式导入的全局组件。组件名使用命名空间色，原生标签沿用编辑器的标签色。
    if (node.tagType === ElementTypes.COMPONENT || node.tag === 'template') {
      // 这里只记下标签。前缀匹配和依赖查找都推迟到用户请求跳转时。
      const target = components.get(componentKey(node.tag)) ||
        (node.tagType === ElementTypes.COMPONENT ? { tag: node.tag } : undefined)
      const opening = node.loc.start.offset + 1
      const closing = node.loc.source.lastIndexOf('</' + node.tag)
      const starts = [opening]
      if (closing >= 0 && node.loc.source.slice(closing + 2).trimEnd() === node.tag + '>') {
        starts.push(node.loc.start.offset + closing + 2)
      }
      for (const start of starts) {
        reference(start, start + node.tag.length, target)
        color(start, start + node.tag.length, 'namespace')
      }
    }

    const classes = []
    for (const prop of node.props) {
      if (prop.type !== NodeTypes.ATTRIBUTE || prop.name !== 'class' || !prop.value) continue
      const { source, start } = prop.value.loc
      classWords(classes, source, start.offset)
    }
    const directives = node.props.filter(prop => prop.type === NodeTypes.DIRECTIVE)
    const loop = directives.find(prop => prop.name === 'for')?.forParseResult
    const scope = loop ? loopScope(loop, parent) : parent
    for (const prop of directives) {
      if (!prop.exp || prop.name === 'for') continue
      const bindsClass = prop.name === 'bind' && prop.arg?.isStatic && prop.arg.content === 'class'
      const variables = prop.name === 'if' ? parent : scope
      expression(prop.exp.loc, variables, prop.name === 'on', bindsClass ? classes : undefined)
    }
    if (classes.length) linkClasses(classes, styles, reference)
    for (const child of node.children) visit(child, scope)
  }

  for (const block of root.children) {
    if (block.tag === 'script') readScript(block)
  }
  for (const block of root.children) {
    if (block.tag === 'template') visit(block, new Map())
  }
  colors.sort((a, b) => a.start - b.start)
  return { colors, references }
}

module.exports = { analyze, tokenTypes, parseScript, bindings }
