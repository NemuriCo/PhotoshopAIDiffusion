# AI Diffusion

适用于 Adobe Photoshop 的社区插件，使用本地 ComfyUI 在画布上生成、重绘和放大图像。项目基于 Acly 和贡献者的 Krita AI Diffusion v1.53.0。[上游项目](https://github.com/Acly/krita-ai-diffusion/tree/v1.53.0)

[安装与连接](#安装与连接) · [主要功能](#主要功能) · [从源码构建](#从源码构建)

> **实测环境**　Windows 版 Photoshop 2023（24.7）。Photoshop 2024 和 2025 是兼容目标，实机验收待完成。

## 安装与连接

准备同一版本的 `.ccx` 安装包和 `-source.zip` 源码包。Bridge 可以放在任意目录。[打包与分发](docs/RELEASING.md)

1. **准备 Bridge。** 解压源码包，在解压目录中运行 `.\scripts\setup.cmd --bridge-only`。需要 Python 3.11 或 3.12。
2. **安装并打开插件。** 安装 `.ccx` 后重启 Photoshop，在「增效工具 → AI Diffusion → AI 图像生成」打开面板。
3. **连接本地 ComfyUI。** 启动 ComfyUI，再点面板上的「连接」。首次启动 Bridge 时，选择包含 `start-bridge.cmd` 的项目目录，并在 Adobe 的提示中允许启动。

ComfyUI 默认地址为 `127.0.0.1:8188`。在「设置 → 连接」可以改地址、重新选择 Bridge 文件夹、管理 Bridge，以及检测模型和缺失资源。也可双击 `start-bridge.cmd` 手动启动，运行日志在 `.runtime/logs`。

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
