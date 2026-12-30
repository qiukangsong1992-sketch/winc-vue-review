// 属性名用主题的属性色，保留模板中对象属性原有的紫色。样式值只覆盖能确定类别的部分。
function colorDeclaration(line, base, color) {
  const property = /^\s*([\w-]+)\s*:/.exec(line)
  if (!property) return
  const start = base + property[0].indexOf(property[1])
  color(start, start + property[1].length, 'attribute')

  // 一次识别完整的颜色、数字或标识符，避免把色值中的数字和变量名里的序号单独着色。
  const values = line.slice(property[0].length)
  const tokens = /#[\w-]+|([+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?)([a-z]+|%)?|v-bind\([^)]*\)|[\p{L}_-][\p{L}\d_-]*/giu
  for (const match of values.matchAll(tokens)) {
    const offset = base + property[0].length + match.index
    const end = offset + match[0].length
    if (match[1]) {
      // 44px 和 100% 都分成数值和单位，单位沿用主题的绿色字符串色。
      const unit = offset + match[1].length
      color(offset, unit, 'number')
      if (match[2]) color(unit, end, 'string')
      continue
    }

    const word = match[0]
    if (word.startsWith('#')) {
      // Winc 没有独立的 CSS 色值类型，借用主题的蓝色函数色。
      if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(word)) color(offset, end, 'function')
      continue
    }

    // flex、center、space-between 等普通属性值与单位同色。
    // 函数名、变量、Vue 绑定表达式和减号保留原有配色，避免把它们误当成属性值。
    if (word === '-' || word.startsWith('--') || word.endsWith(')')) continue
    if (values[match.index + word.length] === '(' || ['$', '@'].includes(values[match.index - 1])) continue
    if (word.toLowerCase() === 'important' && /!\s*$/.test(values.slice(0, match.index))) {
      color(offset, end, 'keyword')
      continue
    }
    color(offset, end, 'string')
  }
}

// 同一次扫描为类名跳转和样式高亮提供位置，不运行预处理器，也不读取外部样式。
function indexStyles(blocks, color) {
  const classes = new Map()
  for (const block of blocks) {
    if (block.tag !== 'style') continue
    const opening = block.loc.start.offset + 1
    color(opening, opening + block.tag.length, 'namespace')
    const closing = /<\/style\s*>$/i.exec(block.loc.source)
    if (closing) {
      const start = block.loc.start.offset + closing.index + 2
      color(start, start + block.tag.length, 'namespace')
    }

    const loc = block.children[0]?.loc
    if (!loc) continue

    // 保留 UTF-16 偏移。先遮住注释、字符串、属性选择器和 URL，避免把图片路径当成代码。
    const ignored = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\[[^\]]*\]|\burl\((?:\\.|[^)\\])*\)/gi
    let css = loc.source.replace(ignored, value => ' '.repeat(value.length))
    const lang = block.props.find(prop => prop.name === 'lang')?.value?.content
    if (lang === 'scss' || lang === 'less') {
      css = css.replace(/\/\/[^\r\n]*/g, value => ' '.repeat(value.length))
    }

    // 左花括号之前是选择器，分号或右花括号之前是声明。最后一条声明可以省略分号。
    let cursor = 0
    for (const boundary of css.matchAll(/[;{}]/g)) {
      const base = cursor
      cursor = boundary.index + 1
      const header = css.slice(base, boundary.index)
      const offset = loc.start.offset + boundary.index
      if (boundary[0] !== ';') color(offset, offset + 1, 'operator')
      if (boundary[0] !== '{') {
        colorDeclaration(header, loc.start.offset + base, color)
        continue
      }
      if (header.trimStart().startsWith('@')) continue

      for (const part of header.matchAll(/[^,]+/g)) {
        const selector = part[0]
        for (const match of selector.matchAll(/\.([_\p{L}-][_\p{L}\p{M}\d-]*)/gu)) {
          const name = match[1]
          const start = loc.start.offset + base + part.index + match.index + 1
          // 点号保留标点色，类名使用标签色，跳转范围和着色范围一致。
          color(start - 1, start, 'operator')
          color(start, start + name.length, 'label')

          // 同一元素上的组合类可以帮助区分不同表单中的 .required、.active。
          const before = selector.slice(0, match.index).match(/[.\w-]*$/)[0]
          const after = selector.slice(match.index + match[0].length).match(/^[.\w-]*/)[0]
          const companions = (before + after).split('.').filter(Boolean)
          if (!classes.has(name)) classes.set(name, [])
          classes.get(name).push({
            start,
            end: start + name.length,
            simple: selector.trim() === '.' + name,
            companions
          })
        }
      }
    }
    // 编辑过程中尚未输入分号和右花括号时也能看到当前属性的颜色。
    if (cursor < css.length) colorDeclaration(css.slice(cursor), loc.start.offset + cursor, color)
  }
  return classes
}

// 先选独立规则，再选和当前标签其他类名相符的组合规则。仍有多处时交给 Winc 列表选择。
function linkClasses(names, classes, reference) {
  const onElement = new Set(names.map(item => item.name))
  for (const { name, start } of names) {
    const candidates = classes.get(name)
    if (!candidates) continue
    let selectors = candidates.filter(item => item.simple)
    if (!selectors.length) {
      selectors = candidates.filter(item => item.companions.some(other => onElement.has(other)))
    }
    if (!selectors.length) selectors = candidates
    reference(start, start + name.length, { selectors })
  }
}

// 静态 class 和绑定表达式中的字符串都可能含多个类名。保留每个词各自的点击范围。
function classWords(names, source, start) {
  const quoted = /^['"\x60]/.test(source)
  if (quoted) {
    source = source.slice(1, -1)
    start++
  }
  for (const word of source.matchAll(/\S+/g)) {
    names.push({ name: word[0], start: start + word.index })
  }
}

// 只收集表达式中会成为类名的部分。判断条件、对象值和普通函数参数继续按脚本变量处理。
function boundClasses(names, node, text, base) {
  if (!node) return
  function add(item) {
    const start = base + item.start
    classWords(names, text.slice(start, base + item.end), start)
  }

  switch (node.type) {
    case 'StringLiteral':
      add(node)
      break
    case 'TemplateLiteral':
      if (!node.expressions.length) add(node)
      break
    case 'ObjectExpression':
      for (const prop of node.properties) {
        if (prop.type !== 'ObjectProperty') continue
        if (!prop.computed || prop.key.type === 'StringLiteral') add(prop.key)
      }
      break
    case 'ArrayExpression':
      for (const item of node.elements) boundClasses(names, item, text, base)
      break
    case 'ConditionalExpression':
      boundClasses(names, node.consequent, text, base)
      boundClasses(names, node.alternate, text, base)
      break
    case 'LogicalExpression':
      if (node.operator !== '&&') boundClasses(names, node.left, text, base)
      boundClasses(names, node.right, text, base)
      break
  }
}

module.exports = { indexStyles, linkClasses, classWords, boundClasses }
