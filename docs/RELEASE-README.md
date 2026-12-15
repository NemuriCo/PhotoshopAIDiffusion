# AI Diffusion 安装说明

已实测 Windows 版 Photoshop 2023（24.7）。请先准备 Photoshop、Adobe Creative Cloud 桌面应用、本机 ComfyUI 和 ComfyUI Manager。 [Creative Cloud 官方下载](https://helpx.adobe.com/cn/download-install/apps/download-install-apps/creative-cloud-apps/download-creative-cloud-desktop-app-using-direct-links.html) · [ComfyUI Manager 安装说明](https://docs.comfy.org/installation/install_custom_node)

## 安装与连接

1. 在 ComfyUI Manager 中分别搜索并安装以下四个扩展，装完后重启 ComfyUI。

   - [Photoshop AI Diffusion Bridge](https://registry.comfy.org/nodes/photoshop-ai-diffusion-bridge) 连接 Photoshop 和 ComfyUI。
   - `comfyui-tooling-nodes` 提供基础生成节点。
   - [`comfyui-inpaint-nodes`](https://github.com/Acly/comfyui-inpaint-nodes) 用于识别和加载 MAT、Fooocus 局部重绘模型。
   - [`comfyui_controlnet_aux`](https://github.com/Fannovel16/comfyui_controlnet_aux) 提供控制图预处理节点。即使没有手动添加控制层，Anime 局部重绘也可能调用其中的 `InpaintPreprocessor`。

2. **安装 Photoshop 插件。** 双击随发布提供的 `AI-Diffusion-<版本>.ccx`，在 Creative Cloud 桌面应用里确认安装，再重新打开 Photoshop。 [Adobe 插件安装说明](https://developer.adobe.com/uxp/guides/how-to/distribution/install/)
3. **放好模型。** 将模型按原文件夹结构合并到 `ComfyUI/models`。例如，`checkpoints` 合并到 `ComfyUI/models/checkpoints`。使用公用模型库时，将对应分类映射到运行中的 ComfyUI，再重启 ComfyUI。 [ComfyUI 模型路径配置](https://github.com/Comfy-Org/ComfyUI/blob/master/extra_model_paths.yaml.example)
4. **连接 Photoshop。** 启动 ComfyUI，在 Photoshop 打开「增效工具 → AI Diffusion → AI 图像生成」，点「连接」。默认 ComfyUI 地址为 `127.0.0.1:8188`。Bridge 随 ComfyUI 启动和退出。连接后，在「设置 → 连接 → 检测模型」确认模型已识别。

**已有模型仍提示缺少 MAT 或 Fooocus？** 确认模型位于正在运行的 `ComfyUI/models/inpaint/`，并检查 ComfyUI 启动日志中 `comfyui-inpaint-nodes` 是否出现 `IMPORT FAILED`。节点加载成功后，在 Photoshop 插件的「设置 → 连接」中点「刷新模型」。

## 插件更新

打开面板时默认每天最多检查一次正式版。0.16.1 起优先读取 GitHub 上的静态版本文件，读取失败时再查询 GitHub API。手动检查失败时可点「前往发布页面」。检查无需连接 ComfyUI，不会上传画布、提示词或预设。在「设置 → 插件」可关闭自动检查，也可随时点击「检查更新」。

有新版本时，点击面板提示查看更新说明，再点「下载更新」。双击下载的 CCX，通过 Creative Cloud 确认安装，然后重启 Photoshop。旧版用户首次升级需从 [正式版下载页](https://github.com/NemuriCo/PhotoshopAIDiffusion/releases/latest) 获取 CCX。Bridge 请在 ComfyUI Manager 单独更新。

## 按需安装的节点

- 主模型或文本编码器使用 `.gguf` 时，在 Manager 安装 **ComfyUI-GGUF**。例如，Flux 2 Klein 使用 `Qwen3-4B-Q4_K_M.gguf` 时需要它。Anime 和使用 `.safetensors` 主模型及编码器的 Krea 2 Turbo 可以跳过。 [ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF)
- 需要参考图功能时安装 `ComfyUI_IPAdapter_plus`，安装后重启 ComfyUI。

## 已装过旧版 Bridge

先确认 Manager 能安装当前版本。退出 ComfyUI，将旧的 `ComfyUI/custom_nodes/photoshop-ai-diffusion-bridge` 移到 `custom_nodes` 外备份。旧目录里的 `.runtime/data` 含有设置和自定义预设。以前通过脚本独立启动过 Bridge 的，也先退出那个进程，再按上面的步骤安装。

若 Manager 提示无法解析 `latest`，等 Registry 版本审核及本机索引同步后再试。同步期间可以继续使用原来的 Bridge。能安装但连接失败时，查看 ComfyUI 启动日志中的 `Photoshop AI Diffusion Bridge`，确认本机端口 `7823` 已启动。

## 对应源码

`AI-Diffusion-<版本>-source.zip` 是 Photoshop 插件的对应源码。Bridge 源码和许可证见其独立仓库。 [Bridge 源码](https://github.com/NemuriCo/PhotoshopAIDiffusion-Bridge)
