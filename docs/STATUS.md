# 移植对照与验收记录

## 2026-12-05 本机核验

| 检查 | 实际结果 |
| --- | --- |
| Photoshop 2023 | Photoshop.exe 文件版本为 24.7，Build 为 20230719.r.643 efe3886。已启动测试进程，未获得宿主脚本结果文件。Windows 窗口控制工具重试后仍在初始化时返回 setup refresh had errors。 |
| UXP Developer Tool | 常见安装目录与 32/64 位卸载注册项均未发现。面板加载、真实画布读取和新图层回写待宿主验收。 |
| Photoshop 2024 / 2025 | 25.x、26.x 为代码兼容目标。2025 命名目录内未找到 Photoshop.exe。两版均未实测。 |
| 开发环境 | Node.js 20.18.1、TypeScript 5.7.3、Python 3.12.16（项目 venv）、Git 2.49.0.windows.1。 |
| 固定源码 | 上游 v1.53.0，提交 `0217cd2197fcadbd70d7e63af25e29cc21cb7c8b`。非浅克隆，标签可达 1,772 个提交，debugpy、websockets 子模块分别固定为 `7ac3d1f`、`624a36c`。参考工作区检查无修改。 |
| 真实服务 | 用户启动已有 ComfyUI 后，8188 的 system_stats 返回 HTTP 200，版本为 0.47.0。Bridge 的连接接口返回 HTTP 200，实际完成 HTTP、WebSocket、模型发现和风格匹配。服务启动前相同接口返回连接拒绝。 |
| 模型 | 识别 7 个模型文件、21 个 LoRA、7 个匹配风格。Krea 2 Turbo 自动选中 int8_convrot、qwen3vl_4b_fp8_scaled 和 qwen_image_vae。Flux 2 Klein 4B 选中 Qwen3-4B-Q4_K_M.gguf 和 flux2-vae。SDXL、Illustrious、NoobAI 均有匹配预设。 |
| 真实清单上的本地构图 | 用 1024² 测试尺寸和真实节点清单分别编译 Generate、Refine、Fill、Refine Region。7 个风格共 28 张图，所有引用的节点类型均存在。未加载模型权重，未提交到真实队列。 |
| 自动化 | npm test 严格构建和 3 项适配器测试通过。Python 6 项通过，覆盖图像布局、PNG 和蒙版协议、上游构图，以及隔离的 HTTP/WebSocket 协议往返。协议测试的图像由测试服务返回。 |
| GPU 出图及视觉一致性 | 用户要求将 GPU 留给并行项目。本轮没有真实扩散图像、效果对照或 Photoshop 端到端通过记录。 |

## UI 与功能对照

以下路径相对上游的 `ai_diffusion`。状态描述区分代码接入和实际验收。

| 上游界面或功能 | 对照源码 | 当前移植进度 |
| --- | --- | --- |
| 工作区、连接、设置入口 | ui/diffusion.py、ui/widget.py | 生成工作区和回环连接。多工作区切换、欢迎页、完整设置未移植。 |
| 风格行、正负提示词、强度、主操作、进度、错误 | ui/generation.py、ui/region.py | 已按原有上下顺序实现第一版。读取上游图标及中文词条，提供中英文。尺寸、主题、折叠、快捷键等交互尚未逐项对齐。 |
| 生成、优化 | backend/workflow.py、backend/resolution.py | 使用原版提示词合并、采样、工作尺寸和构图器。选区外 alpha 限制、偏移回填、结果预览及应用代码已接入。 |
| Fill、Expand、Add Content、Remove Content、Replace Background、Refine Region | ui/generation.py、backend/workflow.py | Imaging 路径上传合成画布或图层及逐像素蒙版，采用上游 context 和 inpaint 逻辑；已核验 Fill、Refine Region 构图。各模式仍缺少真实出图验收。 |
| Styles、模型管理 | ui/style.py、style.py、backend/resources.py、backend/comfy_client.py | 已接入原版预设、架构推断、文本编码器/VAE 匹配、提示词 LoRA 解析与缺失资源诊断。本地风格 JSON 由上游加载器读取；创建、编辑、复制的面板未移植。 |
| 队列、历史、应用 | ui/generation.py、model/jobs.py | 当前任务排队/执行进度、错误、单结果预览、应用和丢弃。多任务队列控制、跨会话历史和批量结果待开发。 |
| Edit、自定义生成 | ui/actions.py、ui/custom_workflow.py | 上游核心含对应分支，PS 的图像引用、参数绑定、图导入与管理未接入。 |
| Control Layers、Regions | ui/control.py、ui/region.py、layer.py | 尚缺图层关联、控制图管理、区域提示词 UI 及宿主联动。 |
| Upscale、Animation、Live | ui/upscale.py、ui/animation.py、ui/live.py | 尚缺独立工作区、帧映射、文档事件订阅与延迟合并。 |

## 核心复用与宿主边界

- 资源注册表和架构规则位于 backend/resources.py，使用纯 Python 和固定版本预设。工作流图构建器本身仍引用图像类型，不能将整个 backend 当作零 Qt 依赖的包。
- 工作尺寸、风格、采样、图像编解码、模型发现与 ComfyUI HTTP/WebSocket 客户端沿用上游实现。项目 venv 提供 PyQt5，Bridge 的事件循环处理 Qt 网络事件。构建脚本仅在运行副本中替换 Krita 的扩展注册入口和日志、数据目录。
- Krita 的 Document、Node 及 Qt 控件由 Photoshop UXP 适配器和面板承担。文档切换、裁剪坐标、图层透明度与选区采用宿主数据，不依赖 Krita 测试占位模块。

## 兼容路径与后续验收

Adobe 在 24.2 记录了 Imaging Beta，在 24.4 记录了 Beta 构建的模块更名。版本号不能单独证明零售版暴露了所需方法。插件逐项检查 imaging 和 imaging_beta，选区功能另查 getSelection。宿主启动版本来自 UXP host.version。[Adobe Photoshop API 变更记录](https://developer.adobe.com/photoshop/uxp/ps_reference/changelog/)

Imaging 路径可读取合成或指定图层，使用实际 sourceBounds 对齐透明区域。在选区内将上游输出 alpha 限制在捕获的蒙版覆盖范围。网络等待位于 Modal 外，新建图层和像素写入位于 Modal 内。24.0–24.3 及未提供完整 Imaging 的构建采用 PNG 交换路径，仅面向无选区的 8 位 sRGB 合成画布；该路径尚未在早期小版本验证。[Adobe Imaging 文档](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/imaging)

Manifest v5 使用 API v2、限定域名的 HTTP 权限及项目交换目录的用户选择权限。合成画布 PNG 通过另存副本导出，结果通过跨文档复制图层应用；交换文件逐个清理。WebSocket 由 Bridge 连接到 ComfyUI，UXP 面板使用 fetch，进度来自上游任务事件。控件使用 UXP HTML 和内置 Spectrum slider、progressbar。[Adobe Document API](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/classes/document)

下一次宿主验收需记录实际选择的像素路径，覆盖透明图层、羽化和非矩形选区、颜色配置、文档切换、生成失败及重试。GPU 可用后，再分别记录 PS 2023 的完整生成回写与同参数上游效果；2024、2025 继续单独标记为未实测。
