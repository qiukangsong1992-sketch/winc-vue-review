# Vue Review for Winc

用于阅读本地 Vue 单文件组件，提供转到定义、模板和样式高亮。可以从模板或导入声明跳到本地组件、公共组件源码和 npm 包中的静态声明。按需解析，不启动 TypeScript 项目服务。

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

组件名称着色不要求有 import。跳转时优先使用当前文件的导入和局部声明，未找到时再匹配组件库前缀。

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
| 本地 JS 或 TS 具名导入 | 点击原名或别名，可定位直接声明，也能沿静态转导出跳到源文件。点击路径本身仍打开入口文件。 |
| 顶层声明和常见 Options API 写法 | 可定位脚本顶层变量、函数，以及常见的 data、computed、methods、props 和 components 注册。 |

别名从当前文件向上查找，读到最近一层含 tsconfig.json、jsconfig.json 或 package.json 的目录为止。支持 compilerOptions.baseUrl 与 paths 中的精确匹配和单星号。未匹配时按项目根目录的 src 解析 `@/`。不会执行构建配置，也不会递归读取 extends。

## 跳转到 node_modules

在 Vue 文件中按住 Ctrl 单击（macOS 使用 ⌘ 单击），或使用「转到定义」。下面的包名仅作示例。

| 导入方式 | 可以点击的位置 | 跳转目标 |
| --- | --- | --- |
| 公共组件子路径 `import UserCard from 'shared-ui/src/UserCard'` | 模板里的 `<UserCard>`、`<user-card>`，导入名或路径 | 对应的组件文件。省略扩展名时优先查找 `UserCard.vue`，目录下同时有 `index.vue` 和 `index.js` 时优先打开 `index.vue`。 |
| npm 默认导入 `import Draggable from 'vuedraggable'` | 模板里的 `<Draggable>`，导入名或路径 | 包的入口文件。若发布包只包含编译产物，打开的是构建后的文件。 |
| npm 具名导入 `import { Button as VanButton } from 'vant'` | `Button`、`VanButton` 和对应的模板标签 | 追踪到组件的导出声明。点击 `'vant'` 仍打开 Vant 的入口文件。 |

插件优先使用项目别名，再从当前文件所在目录向上查找最近的同名依赖。支持 `@scope/package`、目录联接和软链接。包入口按常见的 `exports` 配置、`module`、`main` 和 `index` 文件依次查找。

## 按前缀跳转到 UI 组件

即使当前页面没有导入组件，也可以按住 Ctrl 单击开始或结束标签（macOS 使用 ⌘ 单击）。例如 `<a-empty>` 和 `<AEmpty>` 都会查找 Ant Design Vue 的 `Empty`。

| 组件库 | 默认前缀 | 标签示例 |
| --- | --- | --- |
| Ant Design Vue | `a-` | `<a-empty>`、`<a-button>`、`<a-form-model-item>` |
| Vant | `van-` | `<van-button>`、`<VanCheckboxGroup>` |
| Element Plus | `el-` | `<el-form-item>`、`<ElButton>` |
| Element UI | `el-` | `<el-button>`、`<el-option>` |

插件先检查当前文件的导入和局部注册，再查自定义前缀，最后使用内置规则。两个 Element 库共用 `el-`，优先选离当前文件更近的安装目录，同一层优先选 Element Plus。

### 自定义组件库

在 Winc 的「设置 → 插件 → Vue Review → 设置」中找到「组件库前缀映射」。填写单行 JSON，例如将 `<qy-table>` 映射到 `@company/ui` 的 `QyTable`。

```json
{"qy-":{"package":"@company/ui","exportPrefix":"Qy"}}
```

- `package` 是已安装的 npm 包名。去掉标签前缀后，插件将剩余单词首字母大写并拼接，最后在前面加上可选的 `exportPrefix`。例如 `qy-user-card` 对应 `QyUserCard`。
- 自定义前缀用小写字母开头、以短横线结尾。多条自定义规则同时匹配时，较长的前缀优先。
- 如果项目同时安装了两个 Element 库，可用 `{"el-":{"package":"element-ui"}}` 指定 Element UI。用 `{"a-":false}` 可关闭某个前缀，填 `{}` 恢复内置规则。
- 修改配置后，若当前会话仍使用旧规则，请重启 Vue 语言服务。

前缀只能推断候选组件库，插件不会读取全局注册脚本或执行项目代码。组件库未安装、没有匹配的声明或仅提供运行时注册时，Winc 可以继续原生查找。

## 具名导入与转导出

- 在 `import { accountApi } from '@/api'` 中点击 `accountApi`，如果入口通过 `export { default as accountApi } from './account'` 汇总接口，插件会继续跳到 `account` 模块的默认导出。
- 在 `import { Empty } from 'ant-design-vue'` 中点击 `Empty`，如果入口先导入组件再统一导出，插件会沿着导入关系查找组件声明。最终位置由安装版本提供的文件决定。
- 仅在请求跳转时解析目标模块。入口之后最多跟踪 3 次转导出，每个 JS/TS 文件最大 256 KiB。最多缓存 64 个文件的导出信息，编辑器已同步的未保存内容优先于磁盘文件。

插件不会扫描依赖目录或执行第三方代码。遇到循环、超过限制、无法静态确认目标或缺少文件时，交给 Winc 原生查找。只含 `export *` 的入口不会逐个搜索子模块。

## 范围和限制

未匹配前缀且没有局部声明的全局组件、动态组件和运行时生成的导出不会自动追踪。具名导出追踪支持静态 ES 模块语法，不推断 CommonJS 赋值，也不模拟构建工具的全部条件与插件规则。组件库版本不同，跳转目标可能是源码或发布包中的构建产物。

样式仅查当前组件内写出的类选择器，不展开预处理器拼接、外部样式表和运行时生成的类名。没有完整类型与作用域推断，因此同名变量、插槽解构和复杂成员访问可能无法精确定位。尚未闭合的表达式可能暂时沿用原配色。
