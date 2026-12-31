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

// 只读取静态入口。优先选择适合前端 import 的文件，不载入或执行依赖里的代码。
function packageEntry(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return
  const choices = Array.isArray(value)
    ? value
    : [value.import, value.browser, value.default, value.require]
  for (const choice of choices) {
    const entry = packageEntry(choice)
    if (entry) return entry
  }
}

function findPackageFile(folder, subpath) {
  const manifest = path.join(folder, 'package.json')
  const pkg = fs.existsSync(manifest) ? parse(fs.readFileSync(manifest, 'utf8')) : {}
  const key = subpath ? './' + subpath : '.'
  let entry = pkg?.exports?.[key]
  if (!subpath && entry === undefined) entry = pkg?.exports

  const candidates = subpath
    ? [packageEntry(entry), subpath]
    : [packageEntry(entry), pkg?.module, pkg?.main, 'index']
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue
    // 包声明的入口必须留在该包目录内。保留目录联接路径，避免打开同一文件的两个副本。
    const base = path.resolve(folder, candidate)
    if (!base.startsWith(folder + path.sep)) continue
    const file = findSource(base)
    if (file) return file
  }
}

// 先比较安装位置，再按候选顺序选择。子项目里的组件库优先于工作区根目录的同前缀库。
function findPackageDirectory(directory, names) {
  while (true) {
    for (const name of names) {
      const folder = path.join(directory, 'node_modules', name)
      if (fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return { folder, name }
    }
    const parent = path.dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

function resolvePackage(directory, specifier) {
  const parts = specifier.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) return
  const scoped = specifier.startsWith('@')
  if (scoped && (parts[0] === '@' || parts.length < 2)) return
  const name = parts.slice(0, scoped ? 2 : 1).join('/')
  const subpath = parts.slice(scoped ? 2 : 1).join('/')

  const installed = findPackageDirectory(directory, [name])
  if (installed) return findPackageFile(installed.folder, subpath)
}

// 相对路径和项目别名优先。只有未被项目配置匹配的包名才会查找第三方入口。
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
      break
    }
    const parent = path.dirname(directory)
    if (directory === parent) break
    directory = parent
  }
  return resolvePackage(path.dirname(from), specifier)
}

module.exports = { resolveImport, findPackageDirectory, findPackageFile }
