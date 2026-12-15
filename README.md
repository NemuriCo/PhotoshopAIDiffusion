# AI Diffusion

适用于 Adobe Photoshop 的社区插件，使用本地 ComfyUI 在画布上生成、重绘和放大图像。项目基于 Acly 和贡献者的 Krita AI Diffusion v1.53.0。[上游项目](https://github.com/Acly/krita-ai-diffusion/tree/v1.53.0)

[安装与连接](#安装与连接) · [主要功能](#主要功能) · [从源码构建](#从源码构建)

> **实测环境**　Windows 版 Photoshop 2023（24.7）。Photoshop 2024 和 2025 是兼容目标，实机验收待完成。

## 安装与连接

1. 在 ComfyUI Manager 中分别搜索并安装以下四个扩展，装完后重启 ComfyUI。

   - [Photoshop AI Diffusion Bridge](https://registry.comfy.org/nodes/photoshop-ai-diffusion-bridge) 连接 Photoshop 和 ComfyUI。
   - `comfyui-tooling-nodes` 提供基础生成节点。
   - [`comfyui-inpaint-nodes`](https://github.com/Acly/comfyui-inpaint-nodes) 用于识别和加载 MAT、Fooocus 局部重绘模型。
   - [`comfyui_controlnet_aux`](https://github.com/Fannovel16/comfyui_controlnet_aux) 提供控制图预处理节点。即使没有手动添加控制层，Anime 局部重绘也可能调用其中的 `InpaintPreprocessor`。

2. 登录 Creative Cloud，双击下载的 `.ccx` 文件并确认安装，再重启 Photoshop。 [下载发布版](https://github.com/NemuriCo/PhotoshopAIDiffusion/releases)
3. 将模型按分类放入 `ComfyUI/models`，在 Photoshop 打开「增效工具 → AI Diffusion → AI 图像生成」，点「连接」。 [模型、GGUF 与旧版迁移说明](docs/RELEASE-README.md)

[打包与分发](docs/RELEASING.md)

**已有模型仍提示缺少 MAT 或 Fooocus？** 确认模型位于正在运行的 `ComfyUI/models/inpaint/`，并检查 ComfyUI 启动日志中 `comfyui-inpaint-nodes` 是否出现 `IMPORT FAILED`。节点加载成功后，在 Photoshop 插件的「设置 → 连接」中点「刷新模型」。

## 插件更新

打开面板时默认每天最多检查一次正式版。0.16.1 起优先读取 GitHub 上的静态版本文件，读取失败时再查询 GitHub API。手动检查失败时可点「前往发布页面」。检查无需连接 ComfyUI，不会上传画布、提示词或预设。在「设置 → 插件」可关闭自动检查，也可随时点击「检查更新」。

有新版本时，点击面板提示查看更新说明，再点「下载更新」。双击下载的 CCX，通过 Creative Cloud 确认安装，然后重启 Photoshop。旧版用户首次升级需从 [正式版下载页](https://github.com/NemuriCo/PhotoshopAIDiffusion/releases/latest) 获取 CCX。Bridge 请在 ComfyUI Manager 单独更新。

## 主要功能

- **生成与局部编辑**　支持文生图、选区重绘、填充和扩图。可使用风格预设、LoRA、控制层和区域提示词。中文提示词可按需翻译。
- **画布预览与历史**　点击历史缩略图可在画布上预览，应用后写入图层。随 PSD 保存的结果在重开文档后仍可预览和应用。
- **图像放大**　支持超分和分块细化，结果可应用到当前文档或打开为新文档。
- **实时、动画与自定义工作流**　支持实时预览与录制、逐帧处理已有动画，以及导入 ComfyUI 工作流。

## 从源码构建

在 Windows 上准备 Python 3.11 或 3.12 和 Node.js/npm。从 Git 仓库构建时还需要 Git（含 Git LFS），源码 ZIP 已含固定版本的上游源码。

```powershell
.\scripts\setup.cmd
.\package-ccx.cmd
```

构建结果在 `dist/packages/`。从工程目录安装可运行 `.\install-ccx.cmd`。

本地验证可运行 `npm test` 和 `.\.venv\Scripts\python.exe -m unittest discover -s tests`。[功能对照与实测记录](docs/STATUS.md)

## 许可证

本项目采用 GNU GPL v3。分发安装包时，请同时提供对应版本的源码。[许可证](LICENSE) · [署名与来源](NOTICE.md)
