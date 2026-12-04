# Photoshop AI Diffusion

面向 Photoshop 2023–2025 的 Krita AI Diffusion v1.53.0 移植工程。当前提供生成面板、选区绘画、风格匹配、结果预览和应用的第一版实现。已连接本机 ComfyUI 并核验工作流，Photoshop 面板加载和真实扩散出图仍待验收。[功能对照与测试记录](docs/STATUS.md)

## 在当前机器启动

1. 保持现有 ComfyUI 运行。项目默认连接 `http://127.0.0.1:8188`。
2. 在项目根目录执行 `.venv\Scripts\python.exe -m bridge.server`。Bridge 在 `127.0.0.1:7823` 监听。若已有 ComfyUI 使用其他端口，可传 `--comfy-port 端口号`。
3. 在 UXP Developer Tool 中使用 **Add Plugin** 选择 `dist/plugin/manifest.json`，Load 后从 Photoshop 的「插件」菜单打开 **AI 图像生成**。本机尚未确认有可用的 UXP Developer Tool。
4. 点击「连接」查询节点、模型和预设。面板底部显示当前 Photoshop 版本和像素路径。显示 PNG 时，选择工程内的 `.runtime/exchange` 作为交换目录。

**只读核验**可直接执行 `.venv\Scripts\python.exe -m bridge.inspect_models`。它查询真实模型、节点和 WebSocket 连通性，在 CPU 上构建工作流，不向 ComfyUI 提交任务。「连接」同样不会触发生成。

## 绘画流程

待 GPU 可用时，打开文档并选择风格、输入提示词。无选区时，强度 100% 按文档尺寸文生图，低于 100% 时读取合成画布或当前图层进行优化。有选区时，Imaging 路径读取选区灰度值，按上游规则计算上下文并进入填充或局部优化。扩展模式作用于已扩大的画布上的选区，面板不会自动更改文档尺寸。

生成期间可以继续使用 Photoshop。收到结果后，预览下方的「应用到新图层」将结果写回发起任务时的文档与坐标。切换文档或改变画布尺寸后，应用会要求回到原文档及原尺寸。Bridge 保留完成结果五分钟，应用或丢弃后释放结果。当前面板一次处理一个任务。

单次取样上下文上限为 8,388,608 像素。Imaging 路径按 8 位 sRGB 交换，优先读取选区上下文；PNG 兼容路径支持无选区的 8 位 sRGB 合成画布。完整画布的 16/32 位 HDR 保真、复杂颜色配置和大画布分块仍待实现或实测。

## 从源码构建

在工程根目录运行 `scripts\setup.cmd`。需要 Git（含 Git LFS）、Node.js/npm 与 Python 3.11 或 3.12。可通过 `PSAI_PYTHON` 指定解释器的绝对路径。本机已建立项目内的 Python 3.12 虚拟环境。

脚本获取完整的 v1.53.0 参考仓库及子模块，校验 Git 提交，安装独立依赖，生成上游核心的运行副本，并编译面板。后续只改面板时执行 `npm run build` 即可。开发服务器和插件均使用本机回环地址。

| 目录 | 内容 |
| --- | --- |
| `reference/krita-ai-diffusion` | 上游完整历史和固定标签，构建时只读 |
| `plugin` | Manifest v5、面板、TypeScript 宿主适配 |
| `bridge` | 本地 API、任务状态、Qt 事件处理、上游工作流和 ComfyUI 客户端适配 |
| `scripts` | 环境准备、固定核心构建、面板打包 |
| `tests` | 像素及协议测试、独立的 Photoshop 宿主测试脚本 |
| `.runtime/core`、`.runtime/data` | 生成的核心副本、日志和本项目的风格目录 |
| `dist/plugin` | 可加载的插件目录，包含许可证、图标及上游中文词表 |

运行 `npm test` 和 `.venv\Scripts\python.exe -m unittest discover -s tests -v` 验证构建与协议。Photoshop 内的像素测试可从「文件 → 脚本 → 浏览」选择 `tests/photoshop-smoke.psjs`，它在专用小文档内检查像素读写与矩形选区，不执行扩散推理。

## 许可证

工程采用 GNU GPL v3。保留上游版权声明及子模块各自的许可证。[许可证](LICENSE) · [来源和修改说明](NOTICE.md)
