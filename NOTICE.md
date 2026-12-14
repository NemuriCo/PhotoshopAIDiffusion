# AI Diffusion

这是 NemuriCo 维护的社区移植，适用于 Adobe Photoshop。上游为 Acly 和贡献者发布的 Krita AI Diffusion v1.53.0，固定提交 `0217cd2197fcadbd70d7e63af25e29cc21cb7c8b`。原有源码、图标、模型注册信息、语言文件和预设保留原作者声明。[上游源码](https://github.com/Acly/krita-ai-diffusion/tree/v1.53.0)

0.14.0 的修改声明日期为 2026-12-07。本移植新增面板、文档与像素适配、Bridge、ComfyUI 扩展和构建脚本。`scripts/prepare_core.py` 生成适配后的核心，替换 Krita 注册入口与数据目录，并适配工作流参数、选区和结果处理。完整修改记录见对应版本的仓库历史。[0.14.0 对应源码](https://github.com/NemuriCo/PhotoshopAIDiffusion/tree/v0.14.0)

0.15.0 的修改声明日期为 2026-12-07，更新于 2026-12-14。本版本移除 Photoshop 面板内的独立 Bridge 管理界面，提供独立的许可证与项目源码入口，修正 Python 3.10 的 ComfyUI 扩展依赖，取消丢弃所选图像时的确认弹窗，并修复已解锁的画布预览图层无法清理的问题。[0.15.0 对应源码](https://github.com/NemuriCo/PhotoshopAIDiffusion/tree/v0.15.0)

0.16.0 的修改声明日期为 2026-12-14。新增 Photoshop 插件正式版更新检查、版本说明和下载入口，Bridge 继续由 ComfyUI Manager 管理。[0.16.0 对应源码](https://github.com/NemuriCo/PhotoshopAIDiffusion/tree/v0.16.0)

0.16.1 的修改声明日期为 2026-12-14。更新检查优先读取静态版本文件，减少 GitHub API 限流的影响。静态文件不可用时自动改用 GitHub API。手动检查失败时可直接前往发布页面。[0.16.1 对应源码](https://github.com/NemuriCo/PhotoshopAIDiffusion/tree/v0.16.1)

0.16.2 的修改声明日期为 2026-12-14。完善 Windows 安装包和升级说明。双击 CCX 无响应时，可下载 Windows ZIP，完整解压后运行 Install.cmd。生成功能不变，无需更新 Bridge。[0.16.2 对应源码](https://github.com/NemuriCo/PhotoshopAIDiffusion/tree/v0.16.2)

0.16.3 的修改声明日期为 2026-12-14。调整 Windows 安装引导并增加 Adobe 插件注册状态检查。[0.16.3 对应源码](https://github.com/NemuriCo/PhotoshopAIDiffusion/tree/v0.16.3)

本移植依 GNU 通用公共许可证第 3 版发布，接收者可依其条款使用、修改和再分发。程序按现状提供，免担保条款见随附的 `LICENSE`。构建所需的原版素材、固定依赖源码和脚本也包含在版本对应的源码包中。[GPL v3](https://www.gnu.org/licenses/gpl-3.0.en.html)

Bridge 使用上游随附的 `websockets`，固定提交 `624a36cc9c1ea1369971387d7bb23533b2797350`。其 BSD 三条款许可证及 Aymeric Augustin 和贡献者的版权声明随源码及 Bridge 核心副本提供。[websockets 许可证](https://github.com/python-websockets/websockets/blob/624a36cc9c1ea1369971387d7bb23533b2797350/LICENSE)

Adobe 和 Photoshop 是 Adobe 在美国及其他国家或地区的注册商标或商标。这里用它们说明兼容性。本项目由社区独立维护。
