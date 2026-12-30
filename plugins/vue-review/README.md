# Vue Review for Winc

用于阅读本地 Vue 单文件组件，提供转到定义、模板和样式高亮。按需解析当前文档，不启动 TypeScript 项目服务。

**启用前请注意**，Vue Review 会替代官方 JavaScript 插件的 Vue 语言服务，`.vue` 文件将不再有该服务提供的补全和诊断。Vue Review 也不提供重命名功能。

## 安装与启用

支持 Windows、macOS 和 Linux。需要 Winc 0.4.0 或更高版本，并确保 Winc 能找到 Node.js 18 或更高版本的 `node` 命令。插件已包含服务依赖，无需在项目中安装其他包。

1. 在「设置 → 模块」开启「插件」。进入「设置 → 插件 → 添加插件」，选择本地 ZIP，或使用 Git 地址 `https://github.com/qiukangsong1992-sketch/winc-vue-review.git`。启用 Vue Review 时允许启动 `node`。
2. 如果之前手动配置过 Vue 语言服务，执行「打开全局配置文件」命令。在 `lsp.commands` 下如果有 `"vue": "vue-language-server --stdio"`，先记下原值，再只删除这一个属性，注意相邻逗号。保留 `autoStart` 和其他语言设置。手动指定的命令优先于插件，设为 false 会停用 Vue 服务。
3. 重新打开本地项目和 Vue 文件，在状态栏检查服务。如果尚未启动，执行「启动语言服务器」。通过「转到定义」测试已导入组件、模板变量和样式类。
4. 如需切回原来的 Vue 服务，停用 Vue Review，恢复之前的 Vue 命令。其他语言插件可以保留。

### 服务文件位置

「Vue Review 服务文件」默认设为「自动」。Winc 会按系统选择下列目录中的 `plugins/karson1992.vue-review/vue-review.cjs`。

| 系统 | 默认配置目录 |
| --- | --- |
| Windows | `~/AppData/Roaming/winc` |
| macOS | `~/Library/Application Support/winc` |
| Linux | `~/.config/winc` |

如果使用便携版、加载开发插件，或自定义了 `APPDATA`、`XDG_CONFIG_HOME`，请在插件设置中打开「Vue Review 服务文件」，选择「浏览」并选中实际安装目录内的 `vue-review.cjs`。

详见 [Winc 插件安装](https://winc.si/zh-cn/manual/plugins/) 和 [语言服务器配置](https://winc.si/zh-cn/manual/formatting-and-language-servers/)。

## 代码配色（可选）

Vue Review 默认沿用你当前的 Winc 主题。无需切换主题或修改配色，即可使用语法高亮和转到定义。

如果想用金色区分原生标签、用青绿色标出 Vue 组件，可以在 Winc 的深色主题列表中选择插件自带的 `Vue Review Islands`。

下表展示了 `Vue Review Islands` 的配色。使用其他主题时，实际颜色由所选主题决定。

| 代码位置 | 主题字段 | 颜色 |
| --- | --- | --- |
| 原生标签 div、span | tag | #D5B778 |
| template、组件名、第三方标签 | namespace | #2FBAA3 |
| v-if 和 v-model 中的绑定、对象属性 | property | #C77DBB |
| v-for 声明和使用的循环变量 | variable | #A9B7C6 |
| v-for 中的 in 和 of | keyword | #CF8E6D |
| style 中的类选择器名称 | tag | #D5B778 |
| CSS 属性名 | attribute | #BCBEC4 |
| CSS 属性值，如 flex、center、space-between | string | #6AAB73 |
| CSS 数值及单位 | number、string | #2AACB8、#6AAB73 |
| CSS 十六进制色值 | function | #56A8F5 |

样式高亮仅作用于 Vue 文件内的 `<style>` 块。插件复用现有主题颜色，独立样式文件由编辑器处理。

组件名称着色不要求有 import。只有能找到静态导入目标的组件才提供文件跳转。

## 和 Winc 原生跳转的关系

Winc 0.4.0 会先查询已就绪的语言服务。插件返回位置时使用插件结果，查询失败、没有结果或没有可用服务时，普通「转到定义」会沿用原生文本查找。两者的结果不会合并。Vue Review 在脚本中只处理静态导入声明，局部变量、普通函数调用和未解析到的具名导出都交给原生查找。

## 阅读代码时能做什么

| 位置 | 效果 |
| --- | --- |
| `v-if`、`v-model`、`:key`、`@click`、`{{ ... }}` | 区分变量、属性、调用和字面量。颜色取决于主题，普通静态属性保留原样。 |
| `v-for="product in PRODUCTS"` 内的 `product.name` | 点击 product 跳到本层循环变量，name 作为属性高亮。 |
| `class="label required"` | 两个类名分别跳转到当前组件的 style。优先独立规则，再匹配同一元素上的组合类。多个候选由 Winc 列出。 |
| `:class="{ active: enabled }"` | active 跳样式，enabled 跳脚本。支持数组、条件表达式和可直接读出的字符串类名。 |
| `<UserCard>`、`<user-card>`、导入名、导入路径 | 直接打开本地导入文件，支持相对路径、省略常见扩展名和目录下的 index 文件。 |
| JS 或 TS 具名导入 | 定位到直接导出的变量、函数或类。点击路径本身可打开文件开头。 |
| 顶层声明和常见 Options API 写法 | 可定位脚本顶层变量、函数，以及常见的 data、computed、methods、props 和 components 注册。 |

别名从当前文件向上查找，读到最近一层含 tsconfig.json、jsconfig.json 或 package.json 的目录为止。支持 compilerOptions.baseUrl 与 paths 中的精确匹配和单星号。未匹配时按项目根目录的 src 解析 `@/`。不会执行构建配置，也不会递归读取 extends。

## 范围和限制

只跟踪静态本地导入。全局注册、自动导入的 UI 库标签、npm 包源码、动态组件和多层转导出不会自动追踪。样式仅查当前组件内写出的类选择器，不展开预处理器拼接、外部样式表和运行时生成的类名。没有完整类型与作用域推断，因此同名变量、插槽解构和复杂成员访问可能无法精确定位。尚未闭合的表达式可能暂时沿用原配色。
