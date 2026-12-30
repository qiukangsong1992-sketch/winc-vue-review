const fs = require('node:fs')
const path = require('node:path')
const { parse } = require('jsonc-parser')

// 只在用户发起跳转时检查文件，避免启动时扫描整个项目。
function findSource(base) {
  for (const name of [base, path.join(base, 'index')]) {
    for (const suffix of ['', '.vue', '.ts', '.js', '.tsx', '.jsx', '.mjs', '.cjs']) {
      const file = name + suffix
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file
    }
  }
}

// 支持 @/*、@components/* 等单星号映射，精确匹配优先，其次取最长前缀。
function matchAlias(specifier, options, directory) {
  const paths = options.paths
  if (!paths || typeof paths !== 'object') return

  const keys = Object.keys(paths).sort((a, b) => b.split('*')[0].length - a.split('*')[0].length)
  const key = keys.find(name => name === specifier) || keys.find(name => {
    const [prefix, suffix] = name.split('*')
    return suffix !== undefined && specifier.startsWith(prefix) && specifier.endsWith(suffix)
  })
  if (!key || !Array.isArray(paths[key])) return

  const [prefix, suffix = ''] = key.split('*')
  const part = specifier.slice(prefix.length, specifier.length - suffix.length)
  const root = path.resolve(directory, options.baseUrl || '.')
  for (const pattern of paths[key]) {
    if (typeof pattern !== 'string') continue
    const file = findSource(path.resolve(root, pattern.replace('*', () => part)))
    if (file) return file
  }
  // 显式配置指向不存在的文件时，不能误跳到同名的 src 文件。
  return null
}

// 从当前组件向上找配置。只读取 JSON，不运行项目里的 Vite 或 Webpack 脚本。
function resolveImport(from, specifier) {
  let directory = path.dirname(from)
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return findSource(path.resolve(directory, specifier))
  }

  while (true) {
    let project = fs.existsSync(path.join(directory, 'package.json'))
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const config = path.join(directory, name)
      if (!fs.existsSync(config)) continue
      project = true
      const options = parse(fs.readFileSync(config, 'utf8'))?.compilerOptions
      if (!options) continue
      const file = matchAlias(specifier, options, directory)
      if (file !== undefined) return file
    }

    if (project) {
      if (specifier.startsWith('@/')) return findSource(path.join(directory, 'src', specifier.slice(2)))
      return
    }
    const parent = path.dirname(directory)
    if (directory === parent) return
    directory = parent
  }
}

module.exports = { resolveImport }
