# 打包与分发

公开名为 AI Diffusion。介绍时可写「适用于 Adobe Photoshop 的社区插件，基于 Acly 和贡献者的 Krita AI Diffusion」。Adobe 商标用来说明兼容性。[Adobe 第三方插件商标指南](https://www.adobe.com/legal/permissions/trademarks.html#third-party-developers)

## 生成同版本安装包与源码包

交付插件改动时，同步本机 Photoshop 已安装的插件、`dist/packages` 和 `dist/releases` 的本地文件，以及 GitHub Release。核对已安装文件和发布附件与本地构建一致，确保源码包和版本标签对应同一提交。

1. 在同一个发布提交中更新插件清单、软件包版本和 `NOTICE.md` 的修改日期、版本及源码链接。签出该提交的工作目录应与提交内容一致。
2. 从该提交运行 `.\package-ccx.cmd`，构建 `dist/packages/AI-Diffusion-<版本>.ccx`。
3. 保留 `scripts/setup.cmd` 准备的上游参考仓库及其子模块，运行 `.venv\Scripts\python.exe -B scripts\package_source.py`。输出 `dist/packages/AI-Diffusion-<版本>-source.zip`。它从当前提交和固定的上游提交读取源码，包含 TypeScript、Bridge、构建脚本、上游图标原稿、语言文件及 `websockets` 源码和许可。
4. 运行 `.venv\Scripts\python.exe -B scripts\package_release.py`，从 `dist/releases/v<版本>` 取出单层目录的 Windows 安装包 `AI-Diffusion-<版本>-Windows.zip`、Photoshop `.ccx`、对应的 `-source.zip` 和 `README.md` 作为发布附件。Bridge 通过独立仓库发布到 Comfy Registry。 [Bridge 仓库](https://github.com/NemuriCo/PhotoshopAIDiffusion-Bridge)
5. 为同一提交打 `v<版本>` 标签，并在 GitHub Release 或分享页面并列提供这四个文件。下载者应能免费获取对应源码。GitHub 自动生成的 `Source code` 压缩包缺少本项目忽略的上游参考目录，请提供构建生成的 `-source.zip`。 [GPL v3 第 5、6 节](https://www.gnu.org/licenses/gpl-3.0.en.html#section5)

源码 ZIP 已含构建所需的上游源码快照。解压后可运行 `.\scripts\setup.cmd`，再运行 `.\package-ccx.cmd`。使用发布包时，在 ComfyUI Manager 安装 Bridge。 [安装说明](RELEASE-README.md)

正式发布时使用 `v<版本>` 标签，将 `AI-Diffusion-<版本>.ccx`、Windows 安装 ZIP、同版源码 ZIP 和说明上传完成后再发布为最新正式版。在同一提交中更新根目录的 `update.json`，填写版本号、简短的纯文本更新说明及 CCX 文件名。打包脚本会校验版本和文件名。

确认最新正式版附件可下载后，执行 `git push origin refs/tags/v<版本>:refs/heads/stable` 将静态更新源快进到该版本。草稿和预发布版不要更新 stable。检查 [静态版本文件](https://raw.githubusercontent.com/NemuriCo/PhotoshopAIDiffusion/stable/update.json) 与正式版一致。缓存可能延迟刷新。静态文件获取失败时，面板会回退到 GitHub Releases 的 latest 接口。

## 许可证和模型

随安装包和源码保留 `LICENSE`、`NOTICE.md`、原有版权及免担保声明。源码包和本地生成的 Bridge 核心副本均保留 `websockets` 的 BSD 三条款许可证。[项目声明](../NOTICE.md)

发行包中的模型信息用于识别和配置现有模型。模型权重、LoRA 和第三方节点由各自的作者授权，发布说明可链接原始来源。要随插件或网盘另发模型文件时，逐项检查具体版本的许可证是否允许再分发以及是否要求署名或附带声明。[模型卡与许可证](https://huggingface.co/docs/hub/model-cards)

发布说明中的实测宿主请标为 Windows 版 Adobe Photoshop 2023（24.7）。2024、2025 可列为兼容目标。插件和 Bridge 由用户配合自己安装的 Photoshop 与 ComfyUI 使用。
