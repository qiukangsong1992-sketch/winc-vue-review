const fs = require('node:fs')
const path = require('node:path')
const { findPackageDirectory, findPackageFile } = require('./resolve.cjs')
const { findExport } = require('./exports.cjs')

const defaults = [
  { prefix: 'a-', packages: ['ant-design-vue'], exportPrefix: '' },
  { prefix: 'van-', packages: ['vant'], exportPrefix: '' },
  { prefix: 'el-', packages: ['element-plus', 'element-ui'], exportPrefix: 'El' }
]

// 配置只接受包名，不允许把路径或命令当成组件库。错误配置不应影响其他跳转和高亮。
function prefixRules(raw) {
  if (!raw || raw === '{}') return defaults
  let config
  try {
    config = JSON.parse(raw)
  } catch {
    console.warn('组件库前缀映射的 JSON 格式错误，已使用内置规则。')
    return defaults
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return defaults

  const custom = []
  for (const [prefix, rule] of Object.entries(config)) {
    if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*-$/.test(prefix)) continue
    if (rule === false) {
      custom.push({ prefix, packages: [] })
      continue
    }
    const name = rule?.package
    const exportPrefix = rule?.exportPrefix ?? ''
    if (typeof name !== 'string' || !/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(name)) continue
    if (typeof exportPrefix !== 'string' || !/^[\w$]*$/.test(exportPrefix)) continue
    custom.push({ prefix, packages: [name], exportPrefix })
  }
  // 较具体的自定义前缀先匹配，例如 my-ui- 优先于 my-。
  custom.sort((a, b) => b.prefix.length - a.prefix.length)
  return [...custom, ...defaults]
}

// Ant Design Vue 1.x 的部分子组件仅挂在父组件上，入口没有单独导出。
const antChildren = new Map([
  ['FormItem', 'form/FormItem.js'],
  ['FormModelItem', 'form-model/FormItem.js'],
  ['SelectOption', 'vc-select/Option.js'],
  ['SelectOptGroup', 'vc-select/OptGroup.js'],
  ['ButtonGroup', 'button/button-group.js']
])

function findGlobalComponent(from, tag, rules, documents) {
  // AEmpty、VanCheckboxGroup 和 ElFormItem 与对应的短横线标签共用规则。
  const normalized = tag.replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
  const rule = rules.find(item => normalized.startsWith(item.prefix))
  if (!rule?.packages.length) return null
  const suffix = normalized.slice(rule.prefix.length)
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(suffix)) return null

  const installed = findPackageDirectory(path.dirname(from), rule.packages)
  if (!installed) return null
  const { name, folder } = installed
  const component = suffix.replace(/(^|-)([a-z0-9])/g, (_, dash, letter) => letter.toUpperCase())
  const exported = rule.exportPrefix + component

  // Element UI 2.x 发布包自带每个组件的源码入口，避免读取整个 CommonJS 打包文件。
  if (name === 'element-ui') {
    const entry = path.join(folder, 'packages', suffix, 'index.js')
    if (fs.existsSync(entry)) return findExport(entry, 'default', documents)
  }

  if (name === 'ant-design-vue') {
    // 4.x 集中从 components.js 导出，常规入口只做星号转发。
    const barrel = path.join(folder, 'es', 'components.js')
    if (fs.existsSync(barrel)) return findExport(barrel, exported, documents)
    const child = antChildren.get(exported)
    if (child) {
      const entry = path.join(folder, 'es', child)
      if (fs.existsSync(entry)) return findExport(entry, 'default', documents)
    }
  }

  const entry = findPackageFile(folder, '')
  return entry ? findExport(entry, exported, documents) : null
}

module.exports = { prefixRules, findGlobalComponent }
