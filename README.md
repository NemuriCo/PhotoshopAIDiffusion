# Photoshop AI Diffusion

面向 Photoshop 2023–2025 的 Krita AI Diffusion v1.53.0 移植工程。当前已接入生成、放大、实时预览、动画和自定义工作流五个工作区。已连接本机 ComfyUI 核验工作流，0.9.0 已在 Photoshop 24.7 实测关键帧导入、透明边缘、图层回写与撤销。0.9.1 已在 Photoshop 24.7 脚本窗口内验证安装包的中文默认值、风格菜单和强度步进。实机截图与原版对照。0.10.0 已在 Photoshop 24.7 验证按曝光时长导入动画与单帧写入。0.11.0 已在 Photoshop 24.7 对照原版自定义工作流的参数步进、重置和菜单，并验证多图层输出及画布尺寸修改可以一次撤销。逐版截图见中文界面对照。0.12.1 已在 Photoshop 24.7 使用本机模型完成 512×512 文生图与四倍放大，两项输出均逐像素核对。局部填充、扩图与局部优化已验证选区读取及图层回写，模型推理仍待验收。自定义工作流已在真实 ComfyUI 验证重复执行、实时预览、停止后应用和双帧时间轴输出。实机画布与结果对照。正式停靠面板仍待验收。选区回写实测对照。实际生成图[功能对照与测试记录](docs/STATUS.md)

## 安装到 Photoshop 2023

在工程根目录双击 `install-ccx.cmd`。它校验与工程版本匹配的 CCX，调用本机已有的 Adobe Unified Plugin Installer Agent（UPIA）安装或更新，再查询 Photoshop 2023 的注册列表。双击运行会保留窗口，按键后关闭。仅查询注册情况可在 PowerShell 执行 `.\install-ccx.cmd --verify-only`。[Adobe 命令行安装说明](https://helpx.adobe.com/creative-cloud/apps/integration-with-other-apps/manage-plugins/install-plugins-using-upia-tool.html)

本机 Photoshop 24.7 已由用户安装并打开 0.1.0 面板，Photoshop UXP 日志确认插件已启用。当前更新包位于 `dist/packages/PhotoshopAIDiffusion-0.12.8.ccx`。可沿用安装 0.1.0 时成功的方式更新。若 UPIA 返回 `-631`，安装器缺少登录会话。[Adobe 错误码说明](https://helpx.adobe.com/uk/creative-cloud/apps/troubleshoot/plugin-installation-issues/plugin-installation-errors-using-exman-or-upia.html)

更新后重新打开 Photoshop 2023，在「增效工具／插件」菜单选择 **Photoshop AI Diffusion → AI 图像生成**（英文标签 **AI Image Generation**）。

0.12.8 支持「仅生成激活图层区域（使用图层透明度作为遮罩）」。强度 100% 时显示「生成 区域」，降低强度后显示「优化 区域」。若画布已有选区，则优先使用选区。区域开关、选用的风格和生成强度会随 PSD 保存。此功能需要同时加载本版插件和项目 Bridge。生成区域 · 优化区域

0.12.7 的区域标题和折叠行会显示首个关联图层的实际缩略图，保留图层位置与透明度。在 Photoshop 里直接改色后，预览随文档历史刷新。点击通用提示词仍可识别原版通用图标。活动区域 · 原地改色后

0.12.6 的生成面板只展开当前区域的提示词和控制层。点击其他区域的摘要可切换 Photoshop 活动图层，点击通用提示词可编辑所有区域共用的文字。链条按钮可将多个绘画图层绑定到同一区域，保存 PSD 后可恢复。更新包并重启项目 Bridge 即可使用多图层控制。区域编辑同宽实测 · 通用提示词同宽实测

0.12.5 的控制层高级设置支持拖动强度和生效区间的两个端点。使用预设时可以查看对应数值，勾选「使用自定义值」后可直接调整。含半透明边缘的低权重区域会按其实际覆盖面积参与筛选。更新已有部署时同时重启项目 Bridge。高级设置同宽对照 · 实机与工作流验收

0.12.4 将控制模式、来源图层、五档强度和高级设置收在一行。窄面板展开高级设置后可以从画布或区域生成控制图。自定义强度与生效范围会随 PSD 保存。360 像素实机对照 · 480 像素同宽对照

0.12.3 支持随 PSD 保存区域提示词、图层绑定、控制层及其作用范围。Photoshop 24.7 实测重开后能区分同名图层，按区域生成的分割图与 Krita 原版逐像素一致。480 像素同宽界面对照 · 分割图对照

0.12.2 会把普通和编辑模式各自的正负提示词、自定义重绘的填充方式及上下文设置随 PSD 保存。Photoshop 24.7 已实测关闭、打开其他文档，再重开原 PSD。生成面板原版与实机对照 · 重开后的字段记录

0.12.1 会把生成历史的结果图像、位置、种子、提示词与应用标记写入 PSD。在 Photoshop 24.7 保存、关闭、清空测试队列并重开文档后，可从历史恢复结果到新图层。文档默认保留 20 MiB 压缩结果，达到预算后先移除最早的结果。重开 PSD 实测

0.12.0 的生成历史按原版显示时间、提示词和缩略图。右击缩略图或点击其菜单按钮可恢复提示词、强度、样式和种子。保存 PSD 后可将结果与当前画布合成，另存为 PNG。仅点击「复制提示语」「复制提示词（计算后）」或「信息复制到剪贴板」时写入系统剪贴板。历史界面 · 右键菜单

0.11.1 会把编辑过的自定义工作流、参数、生成模式和参数区高度写入 Photoshop 文档。保存 PSD 后重开，进入自定义工作区即可恢复。工作流已从外部清单移除时，面板会读取 PSD 中的工作流。文档重开实测

自定义工作流工具栏使用原版图标。导入按钮读取选定的工作流 JSON，参数沿用文件中的名称、分组和默认值。「打开Web UI以创建自定义工作流」仅在点击后通过 Photoshop 打开本机 ComfyUI；地址限制为 HTTP 的 `127.0.0.1` 或 `localhost`。实机界面对照

## 连接本地 Bridge

1. 保持现有 ComfyUI 运行。项目默认连接 `http://127.0.0.1:8188`。
2. 在项目根目录执行 `.venv\Scripts\python.exe -m bridge.server`。Bridge 在 `127.0.0.1:7823` 监听。若已有 ComfyUI 使用其他端口，可传 `--comfy-port 端口号`。
3. 0.2.0 面板打开时自动连接，失败后可点击「连接」重试。面板分别显示 Bridge、ComfyUI 状态及模型、LoRA、风格数量。切换风格可查看采样器、调度器、步数和 CFG。齿轮按钮打开风格编辑器。保存的用户风格位于本项目的 `.runtime/data/styles`。使用 PNG 路径的宿主只在需要读写像素时请求选择 `.runtime/exchange`。CCX 仅包含面板，Bridge 从项目独立启动。

**只读核验**可直接执行 `.venv\Scripts\python.exe -m bridge.inspect_models`。它查询真实模型、节点和 WebSocket 连通性，在 CPU 上构建工作流，不向 ComfyUI 提交任务。「连接」同样不会触发生成。

默认采用上游简体中文词表。齿轮打开设置，可重连、编辑风格或显示负面提示词。每次发布时保存相同工作区和宽度的对比图。逐版中文界面对照

## 绘画流程

0.6.0 的项目运行副本需包含原版控制预设读取器和选区处理函数。首次从旧工作区升级可运行 `.venv\Scripts\python.exe scripts\prepare_core.py` 并启动新版 Bridge。本机已更新运行副本。

「+ 区域」将已有 Photoshop 图层与区域提示词关联，「新建区域图层」创建一层供绘制蒙版。「+ 控制图层」可指定控制模式、图层、作用范围和强度。切换风格后，资源不足的模式会显示提示。分块放大可通过「使用提示词」一并使用区域和控制条件。

从工作区菜单选择「放大」可查看服务器提供的放大模型。选择倍率后检查目标尺寸，开启「细化放大后的图像」可指定风格、图像引导及分块重叠。实际提交会占用 GPU；只切换工作区和调整参数不会提交任务。结果可从历史中打开为新文档。

从工作区菜单选择「实时」会打开暂停的预览面板，初始强度为 30%。点击播放才开始提交实时任务。红色录制按钮会启动实时生成。请先保存文档。停止录制时，插件将收到的帧作为逐帧图层组导入视频时间轴，PNG 源帧保存在项目交换目录。暂停后仍可应用最近的预览。具备 Imaging 接口时，可将结果写入当前像素图层或新图层；PNG 路径支持写入新图层。

使用生成工作区时，打开文档并选择风格、输入提示词。无选区时，强度 100% 按文档尺寸文生图，低于 100% 时读取合成画布或当前图层进行优化。有选区时，Imaging 路径读取选区灰度值，按上游规则计算上下文并进入填充或局部优化。扩展模式作用于已扩大的画布上的选区，面板不会自动更改文档尺寸。

生成期间可以继续使用 Photoshop。收到结果后，选择当前文档的历史缩略图可预览和再次应用。「应用到新图层」将结果写回发起任务时的文档与坐标。应用后保留历史，丢弃则删除对应结果。Bridge 按上游内存预算淘汰较旧的图像。0.12.1 可在重开 PSD 后从文档恢复已保存的扩散结果，放大和预处理结果仍使用会话历史。可继续提交不同文档的任务。点击生成按钮右侧的队列按钮可设置批次、固定种子、分辨率及加入队列的位置，也可取消本面板发起的任务。

单次取样上下文上限为 8,388,608 像素。Imaging 路径按 8 位 sRGB 交换，优先读取选区上下文；PNG 兼容路径支持无选区的 8 位 sRGB 合成画布。完整画布的 16/32 位 HDR 保真、复杂颜色配置和大画布分块仍待实现或实测。

## 从源码构建

在工程根目录运行 `scripts\setup.cmd`。需要 Git（含 Git LFS）、Node.js/npm 与 Python 3.11 或 3.12。可通过 `PSAI_PYTHON` 指定解释器的绝对路径。本机已建立项目内的 Python 3.12 虚拟环境。

脚本获取完整的 v1.53.0 参考仓库及子模块，校验 Git 提交，安装独立依赖，生成上游核心的运行副本，并编译面板。后续只改面板时执行 `npm run build` 即可。开发服务器和插件均使用本机回环地址。

### 一键构建 CCX

在已完成上述环境准备的工程中，双击根目录的 `package-ccx.cmd`，或在 PowerShell 执行 `.\package-ccx.cmd`。脚本重建面板，检查插件 ID、版本、单宿主声明、权限和运行文件，再输出 `dist/packages/PhotoshopAIDiffusion-<版本>.ccx`。若只需打包已有构建，可运行 `.venv\Scripts\python.exe scripts\package_ccx.py`。两个入口均无需 UXP Developer Tool 或 Photoshop 开发者模式。

安装包遵循 Adobe Developer Distribution 文档的 ZIP 兼容方式，将插件目录的内容直接置于归档根目录。打包脚本重新读取归档，逐文件比对构建内容并输出 SHA-256。[Adobe 插件包结构说明](https://developer.adobe.com/developer-distribution/creative-cloud/docs/guides/submission/overview) · [Adobe 单宿主分发要求](https://developer.adobe.com/uxp/guides/how-to/distribution/package/)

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
