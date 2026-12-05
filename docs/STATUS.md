# 移植对照与验收记录

## 0.9.0 实时录制与 Photoshop 24.7 时间轴实测

已接入原版 `LiveWorkspace.toggle_record`、`_save_frame` 和 `_import_animation` 对应的操作。保存文档后点击红色按钮即可开始实时生成与录制。停止播放或录制会等待已开始写入的帧，随后导入。未保存文档时显示原版中文提示。写入中重试同一请求只保留一份帧文件。切换文档时，源文档的待导入帧会保留在面板会话内。

| 检查 | 结果 |
| --- | --- |
| 原版控件与安装包 | 35 张对照图。四个工具按钮顺序与原版一致。实测强度箭头、滑块按键、拖动和种子步进。字体、风格框宽度及提示词边距仍有差异。同宽对照 |
| 实时帧写入 | 项目内的隔离协议测试通过。对收到的 512 × 512 帧按偏移放入 520 × 518 画布，逐像素核对 PNG、透明边缘、重复写入及接续编号。 |
| Photoshop 24.7.0 | 在本机 UXP 脚本中直接加载本版 CCX 的录制模块。真实 8 × 8 PSD 的 30 帧/秒时间轴上，第 0 帧中心读到红色，第 1 帧中心读到蓝色，透明边缘都透出白色背景。帧组名和单条导入历史正确，回退后恢复原背景层。单独测试 PNG 结果写入新图层，中心和边缘取样正确。宿主原始返回 |
| 自动化及真实生成 | 17 项前端及适配器测试、11 项 Python 测试通过。真实 ComfyUI 提供模型清单。用户要求暂缓真实推理，录制按钮在已安装的停靠面板上的完整点击链仍待验收。 |

与原版的宿主差异包括存放帧文件的目录和时间轴表示方式。插件按保存路径区分文档，将无损 PNG 留在项目的 `.runtime/exchange/live-…` 中。导入后每个像素图层只显示一帧，多个图层按原版的 `[Rec] 起止帧: 提示词` 命名分组。已有 Photoshop 帧动画需先转换成视频时间轴。2024、2025 的实现沿用同一套接口，尚未实机验证。[Adobe 分组接口](https://developer.adobe.com/photoshop/uxp/ps_reference/classes/document/) · [时间轴图层定位的动作说明](https://github.com/horshack-dpreview/Photoshop-Timeline-Layer-Resizer/blob/master/Photoshop%20Timeline%20Layer%20Resizer.jsx)

在项目根目录运行 `.venv\Scripts\python.exe -B scripts\check_photoshop_recording.py` 可复现实机检查。脚本从当前 CCX 加载代码，只在项目的独立测试目录创建两个已知颜色的帧和临时 PSD，Photoshop 关闭测试文档后写入 `result.json`。可用位置参数指定其他 Photoshop 可执行文件。已安装面板可先在未保存的空文档中点击红色按钮核对提示；验证真实实时生成仍须等显卡可用。

## 0.8.0 实时预览

按原版 `ui/live.py`、`model/model.py` 和实时采样预设接入播放、暂停、强度、种子、画布变化检测及结果应用。切换到「实时」默认暂停。播放后按当前文档检查画布与参数变化，合并快速编辑，每次最多执行一个实时任务。暂停或切换文档时丢弃晚到的结果。每份文档只保留最近的实时预览。

具备 Imaging 接口时可应用到当前像素图层或创建新图层。写入时使用提交时捕获的文档与坐标。PNG 兼容路径可将局部结果补齐透明边缘后放入新图层。当前区域匹配限直接绑定的图层。录制关键帧、完整动画工作区及自定义工作流还待移植。[Adobe 文档接口](https://developer.adobe.com/photoshop/uxp/ps_reference/classes/document/) · [Adobe 像素写入接口](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/imaging)

本版保存 35 张界面对照图。复核实时工作区时，两侧固定强度 30%、种子 42、同一风格和暂停状态。377 像素图使用原版最小宽度，并匹配两侧视口高度。图中可见原版录制按钮和两侧滑块、数值框的差异。同宽对照 · 逐版目录

15 项面板与宿主适配器测试、11 项 Python 测试通过。隔离传输服务覆盖播放到返回预览、局部结果偏移及两种应用路径。用本机模型与节点清单在 CPU 上构建了 7 个风格的整图和选区实时工作流，共 14 张。没有向真实 ComfyUI 队列提交推理。桌面窗口工具在初始化时两次返回 `setup refresh had errors`，本版未取得 Photoshop 实机截图。

Photoshop 24.7 实机可先在独立文档切到「实时」，核对中文提示、初始强度、种子及窄面板布局。得到 GPU 验收许可后，再播放、绘制一笔、暂停，分别核对当前图层和新图层的坐标、透明度及撤销。

## 0.7.0 风格选择与提示词框

风格选择器沿用原版模型架构图标、最近使用星标和分组顺序。本机 7 个可用风格之外，原版控件初始化时还会保留带警告图标的默认风格 Anima。移植版也显示这一项，提示模型不可用。风格按打开的文档分别选择，已提交的任务更新最近使用列表。风格名称使用预设自带原文。

提示词框使用原版的七点拖动手柄和 1～40 行限制。负面提示词开启时手柄移到下框，拖动改变正面提示词行数，负面框保留一行。生成工作区支持 Shift + Enter 提交。截图验收用真实鼠标事件选择风格、拖动和切换控件；快捷键的提交回调通过隔离测试验证。

新增 30 张界面对照图。原版弹窗与移植弹窗分别直接截取，图中标注各自实际尺寸。测试覆盖按文档切换、最近记录、键盘操作和中文输入法组合输入。Photoshop 内核中的焦点、遮挡、拖动及生成回写仍需实机验收。逐版截图

## 0.6.0 生成模式与逐版截图

生成工作区按选区、强度与风格能力切换模式。「编辑」在 100% 强度下仍读取画布，可使用关联编辑风格。自定义重绘接入预填充、无缝、聚焦和上下文选择。「替换背景」按原选区逐像素反相，沿用原版对扩边、羽化与合成的处理。提示词中的图层名称会解析到 Photoshop 文档中的实际图层。风格编辑器可修改项目内风格的关联编辑风格。

0.6.0 有 22 张逐项对照图。生成、放大、队列、选区模式、自定义重绘均覆盖 300、360、400、432 像素。原版放大与自定义重绘还有 361 和 495 像素的同宽对照。脚本直接检查原版的八个菜单项和自定义面板五个控件的文字、选中值及启用状态。截图与差异记录

面板与宿主适配器测试 10 项、Python 测试 11 项通过。使用本机 7 个风格在 CPU 上构建了 26 张编辑、自定义重绘及背景替换工作流，逐项核对节点类型。Photoshop 24.7 实机截图、图层回写和 GPU 图像效果均待验收。区域专属菜单、实时、动画和自定义工作流工作区仍待开发。

## 0.5.0 队列和中文界面

已按原版 `ui/widget.py::QueuePopup`、`model/model.py::enqueue_jobs` 接入按文档的任务计数、1～10 批、固定种子、重新随机、分辨率倍率、队首、队尾与替换。点击生成后可继续提交其他任务。每个结果保留自己的种子、提交参数、原文档坐标及选区。Ctrl 点击生成会替换本面板当前文档的排队任务。取消执行中任务使用 ComfyUI 按任务 ID 取消的接口。仅取消排队项时，已经开始执行的任务继续执行。[ComfyUI v0.47.0 接口源码](https://github.com/Comfy-Org/ComfyUI/blob/v0.47.0/server.py)

隔离的 HTTP 与 WebSocket 测试实际传递了多个工作流，覆盖种子 0、批次递增、队首优先、跨文档排队替换、执行中取消和重复取消。截图验收使用原版预览控件及实际 CCX。已有五个版本的 36 张对照图。当前图中未包含 Photoshop 实机截图。仍待验收 24.7 的弹出菜单、选择历史结果、新图层回写与真实 GPU 生成。逐版界面对照

## 0.4.0 控制图层与区域

| 原版路径 | Photoshop 实现 | 验证 |
| --- | --- | --- |
| `model/control.py`、`ui/control.py` | 按文档绑定图层 ID，列出 15 种面向用户的模式。能力取决于当前风格架构、IP-Adapter、ControlNet 等实际资源。保留上游五档预设插值，可调整强度和起止区间。支持整幅或区域范围。 | 真实清单上的 7 个风格分别检查；包含仅区域在内，共编译 79 张工作流，未发现缺失节点类型。 |
| `model/region.py::process_regions`、`layer.py::get_mask` | 可绑定已有图层、创建区域绘画图层、修改区域提示词与 Alpha 权重。按 Photoshop 图层顺序处理重叠、低覆盖率、背景补区及几乎完全覆盖画布的区域。 | CPU 测试覆盖位移、重叠、半透明像素、背景、失效绑定及区域级控制。 |
| `backend/workflow.py::prepare_create_control_image` | 从整张画布生成控制图，手部模式读取选区范围。结果应用到新图层后更新绑定。也可在「分割」模式下使用「从区域生成」，按原版颜色顺序在 Bridge 的 CPU 上合成。 | 9 种预处理图按本机节点清单构建成功。隔离 HTTP 测试逐像素核对了从区域生成的分割图。 |

Photoshop 24.7 复核可在独立测试文档中进行。先创建两个部分重叠的彩色图层，分别绑定为区域，给上层输入区域提示词，将 Alpha 权重调至 0.5。添加控制图层，选择「分割 → 从区域生成」，检查新图层的颜色、偏移、边缘和自动绑定。该按钮只需项目 Bridge 进行 CPU 合成；相邻的「生成控制图」会向 ComfyUI 提交预处理任务。切换文档后检查绑定是否隔离，重命名图层后检查绑定是否仍指向原图层。

Imaging 路径读取实际图层像素。PNG 兼容路径在临时副本文档中隔离图层，裁切后导出至项目交换目录。PNG 路径仍限 8 位 sRGB。当前每条区域记录绑定一个图层，绑定随面板会话保留，尚未随 PSD 保存。原版 Krita 矢量姿势编辑器、区域组的多图层链接和区域专属生成仍待移植。新版尚无 Photoshop 实机点击、像素回写及 GPU 推理结果。

## 0.3.0 放大工作区

已接入 `ui/upscale.py`、`model/model.py` 的放大参数及 `backend/workflow.py` 的两条构图路径。工作区提供服务器放大模型、1–4 倍倍率、目标像素尺寸、分块细化、风格、强度、图像引导、自动或手动分块重叠及提示词开关。强度和图像引导的可用状态取决于当前模型架构及资源。

| 验证层级 | 结果 |
| --- | --- |
| 真实服务清单，CPU 构图 | 查询到 NMKD Superscale 和 OmniSR X4。2 个普通放大图及 2×7 个分块细化图均以 512×512 输入、1024×1024 为目标，所引用的节点类型全部存在。 |
| 自动化验证 | 工作区切换、倍率范围、目标尺寸舍入、分块参数、隔离 HTTP/WebSocket 服务返回放大像素、新文档写入失败清理。 |
| GPU 与宿主 | 用户要求暂缓实际推理。放大画质、细化效果、真实文档读写、PNG 兼容路径及 300～400px 实际界面仍待 Photoshop 24.7 验收。 |

与 Krita 的区别：输入读取整张合成画布；应用放大结果时在 Photoshop 打开新文档，源文档及其图层保持原样。输入最多 8 Mi 像素，输出最多 32 Mi 像素。区域提示词尚未接入分块细化。Imaging 输出使用 8 位 sRGB，PNG 路径要求源文档为 8 位 sRGB。新增文档和复制文档所用的宿主接口版本覆盖 24.7；2024、2025 未实测。[Adobe 新文档参数](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/objects/createoptions/documentcreateoptions) · [Adobe 文档复制接口](https://developer.adobe.com/photoshop/uxp/ps_reference/classes/document/)

## 0.2.0 开发与验收

Photoshop 24.7 的 UXP 日志记录了 0.1.0 插件启用，用户已打开面板。首次诊断时 ComfyUI 的队列接口返回 200，Bridge 的 7823 端口拒绝连接。原面板仅在连接成功后添加风格选项，且 PNG 路径还需先完成交换目录选择。现有日志中没有能归因于本插件的启动异常堆栈。

| 对照 v1.53.0 | 0.2.0 路径 | 验收层级 |
| --- | --- | --- |
| ui/diffusion.py、ui/widget.py、style.py | 面板启动与重连、服务状态、风格过滤和采样参数 | 真实 HTTP 查询返回 7 个模型、21 个 LoRA、7 个匹配风格。编译后 JS 的离线、重连、风格切换事件测试通过。 |
| ui/style.py、style.py | 独立风格选择、创建、复制、编辑、删除、checkpoint、LoRA、提示词、常规和实时采样参数 | 真实编辑接口列出 20 个预设及 13 个可见采样预设。通过临时副本验证修改、重新加载、旧版本拒绝及删除。内置风格通过副本修改。 |
| ui/generation.py、model/jobs.py | 生成／优化和选区模式显示，按文档分组的历史缩略图、预览、应用与丢弃 | CPU 协议测试通过，包括结果保留。尚未在 24.7 人工验证缩略图点击、选区事件和回写。历史仅在本次面板会话内可选。 |

**Photoshop 24.7 复核步骤**  
1. 更新 CCX，启动同一份工程中的 Bridge，打开插件。面板应显示服务状态和实际资源数量。切换两个风格，检查采样参数随选择改变。
2. 打开风格设置，复制一个预设，修改步数和一个 LoRA 的权重，保存后重新打开同一预设核对数值。删除测试副本后，内置预设应仍可选择。
3. 打开独立的 512×512 测试文档，在无选区、矩形选区、强度小于 100% 三种状态间切换，核对主操作标签。检查 300～400px 宽面板的滚动及按钮点击。暂缓 GPU 验收期间仅操作这些控件。
4. GPU 获准后再提交测试。记录风格、参数、历史缩略图、图层尺寸和偏移，比较选区外透明度。失败时保留面板的错误文本、Bridge 控制台输出及 Photoshop 设置目录 `Logs/UXPLogs_*.log` 中本插件对应的堆栈。

当前 Windows 窗口工具在内核启动时报告 `setup refresh had errors`。0.2.0 的 Photoshop 点击、GPU 推理及图层回写均待实机验收。2024、2025 共享 Manifest v5、API v2 和 Imaging 能力检测路径，仅做代码兼容评估。完整多工作区、Control、Regions、Edit、自定义模式、队列和跨会话历史仍在开发。

## 0.1.0 历史核验（2026-12-05）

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

## UI 与功能对照（截至 0.4.0）

以下路径相对上游的 `ai_diffusion`。状态描述区分代码接入和实际验收。

| 上游界面或功能 | 对照源码 | 当前移植进度 |
| --- | --- | --- |
| 工作区、连接、设置入口 | ui/diffusion.py、ui/widget.py | 已接入生成、放大工作区切换及本机 Bridge 连接。欢迎页和完整设置待移植。 |
| 风格行、正负提示词、强度、主操作、进度、错误 | ui/generation.py、ui/region.py | 已按原有上下顺序实现第一版。读取上游图标及中文词条，提供中英文。尺寸、主题、折叠、快捷键等交互尚未逐项对齐。 |
| 生成、优化 | backend/workflow.py、backend/resolution.py | 使用原版提示词合并、采样、工作尺寸和构图器。选区外 alpha 限制、偏移回填、结果预览及应用代码已接入。 |
| Fill、Expand、Add Content、Remove Content、Replace Background、Refine Region | ui/generation.py、backend/workflow.py | Imaging 路径上传合成画布或图层及逐像素蒙版，采用上游 context 和 inpaint 逻辑；已核验 Fill、Refine Region 构图。各模式仍缺少真实出图验收。 |
| Styles、模型管理 | ui/style.py、style.py、backend/resources.py、backend/comfy_client.py | 已接入原版预设、架构推断、文本编码器/VAE 匹配、提示词 LoRA 解析与缺失资源诊断。面板支持创建、编辑、复制和删除项目内的风格。 |
| 队列、历史、应用 | ui/generation.py、model/jobs.py | 当前任务排队/执行进度、错误、单结果预览、应用和丢弃。多任务队列控制、跨会话历史和批量结果待开发。 |
| Edit、自定义生成 | ui/actions.py、ui/custom_workflow.py | 上游核心含对应分支，PS 的图像引用、参数绑定、图导入与管理未接入。 |
| Control Layers、Regions | ui/control.py、ui/region.py、layer.py | 已接入图层绑定、控制预处理、区域提示词及范围编辑。模拟宿主测试覆盖新结果绑定、等待期间手动改绑、嵌套图层 PNG 隔离与导出异常清理。Photoshop 实机待验收。 |
| Upscale、Animation、Live | ui/upscale.py、ui/animation.py、ui/live.py | 已接入普通放大和分块细化工作区。动画帧映射、实时文档订阅与延迟合并待开发。 |

## 核心复用与宿主边界

- 资源注册表和架构规则位于 backend/resources.py，使用纯 Python 和固定版本预设。工作流图构建器本身仍引用图像类型，不能将整个 backend 当作零 Qt 依赖的包。
- 工作尺寸、风格、采样、图像编解码、模型发现与 ComfyUI HTTP/WebSocket 客户端沿用上游实现。项目 venv 提供 PyQt5，Bridge 的事件循环处理 Qt 网络事件。构建脚本仅在运行副本中替换 Krita 的扩展注册入口和日志、数据目录。
- Krita 的 Document、Node 及 Qt 控件由 Photoshop UXP 适配器和面板承担。文档切换、裁剪坐标、图层透明度与选区采用宿主数据，不依赖 Krita 测试占位模块。

## 兼容路径与后续验收

Adobe 在 24.2 记录了 Imaging Beta，在 24.4 记录了 Beta 构建的模块更名。版本号不能单独证明零售版暴露了所需方法。插件逐项检查 imaging 和 imaging_beta，选区功能另查 getSelection。宿主启动版本来自 UXP host.version。[Adobe Photoshop API 变更记录](https://developer.adobe.com/photoshop/uxp/ps_reference/changelog/)

Imaging 路径可读取合成或指定图层，使用实际 sourceBounds 对齐透明区域。在选区内将上游输出 alpha 限制在捕获的蒙版覆盖范围。网络等待位于 Modal 外，新建图层和像素写入位于 Modal 内。24.0–24.3 及未提供完整 Imaging 的构建采用 PNG 交换路径，仅面向无选区的 8 位 sRGB 合成画布；该路径尚未在早期小版本验证。[Adobe Imaging 文档](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/imaging)

Manifest v5 使用 API v2、限定域名的 HTTP 权限及项目交换目录的用户选择权限。合成画布 PNG 通过另存副本导出，结果通过跨文档复制图层应用；交换文件逐个清理。WebSocket 由 Bridge 连接到 ComfyUI，UXP 面板使用 fetch，进度来自上游任务事件。控件使用 UXP HTML 和内置 Spectrum slider、progressbar。[Adobe Document API](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/classes/document)

下一次宿主验收需记录实际选择的像素路径，覆盖透明图层、羽化和非矩形选区、颜色配置、文档切换、生成失败及重试。GPU 可用后，再分别记录 PS 2023 的完整生成回写与同参数上游效果；2024、2025 继续单独标记为未实测。
