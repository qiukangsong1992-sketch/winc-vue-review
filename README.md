# Vue Review for Winc

为 Windows、macOS 和 Linux 上的 Winc 提供轻量的 Vue 单文件组件高亮和转到定义。支持模板变量、组件、项目别名、npm 包和当前文件内的样式类。点击具名导入可沿静态转导出定位声明。未显式导入的组件可以按前缀查找，内置 Ant Design Vue、Vant、Element Plus 和 Element UI 规则。需要 Winc 0.4.0 或更高版本和 Node.js 18 或更高版本。

[安装与使用](plugins/vue-review/README.md) · [MIT 许可证](plugins/vue-review/LICENSE) · [第三方许可](plugins/vue-review/THIRD-PARTY-NOTICES.txt)

## 开发与验证

先进入 `plugins/vue-review` 目录。直接运行 `node --test test.cjs` 可测试打包后的服务。修改源码后，在本目录依次执行 `npm install`、`npm run build`、`npm test`。重新分发时请保留第三方许可声明，并在更新依赖时核对版本与许可。

- `server.cjs` 接收 LSP 请求，管理文档缓存和位置转换。
- `analyze.cjs` 解析脚本声明、模板作用域和高亮标记。
- `styles.cjs` 识别模板类名、匹配当前文件的选择器，并对样式块着色。
- `resolve.cjs` 在跳转时解析相对路径、项目别名、公共组件子路径和 npm 包入口。
- `exports.cjs` 按需查找具名导出、跟踪转导出并缓存声明位置。
- `prefixes.cjs` 匹配内置和自定义标签前缀，仅在请求跳转时检查对应组件库。
- `vue-review.cjs` 是构建产物，修改源码后重新生成即可。

在源码目录使用 `winc plugin check .` 校验清单。创建 ZIP 时把 plugin.json、vue-review.cjs、vue-review-islands.json、README.md、LICENSE、THIRD-PARTY-NOTICES.txt 放在压缩包根目录。服务脚本路径通过插件设置传入，单独使用 Winc 0.4.0 的自动打包可能漏掉脚本。
