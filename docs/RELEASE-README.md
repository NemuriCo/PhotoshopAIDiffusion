# AI Diffusion 安装说明

适用环境为 Windows、Photoshop 2023（24.7）和本机 ComfyUI。安装前请准备 Photoshop、ComfyUI 及你需要的模型。

## 安装和连接

1. 退出 ComfyUI。如果以前独立启动了 Bridge，也先将它停止。
2. 将 `AI-Diffusion-*-ComfyUI-Bridge.zip` 解压到 `ComfyUI/custom_nodes`。解压后应能找到 `ComfyUI/custom_nodes/photoshop-ai-diffusion-bridge/__init__.py`。
3. 把扩展的 `requirements.txt` 装进 **ComfyUI 自己的 Python 环境**。依赖会按 Python 版本选择兼容的 PSD 解析库。Windows 便携版可以在 `ComfyUI` 目录打开 PowerShell，运行下方命令。桌面版使用 ComfyUI 环境的终端，执行同样的 `-m pip install -r` 命令并换成该环境的 Python。 [ComfyUI 扩展安装说明](https://docs.comfy.org/installation/install_custom_node)

   ```powershell
   & ..\python_embeded\python.exe -m pip install -r .\custom_nodes\photoshop-ai-diffusion-bridge\requirements.txt
   ```

4. 双击 `AI-Diffusion-*.ccx`，按 Adobe 的提示安装，再重开 Photoshop。
5. 启动本机 ComfyUI，在 Photoshop 打开「增效工具 → AI Diffusion → AI 图像生成」，点「连接」。Bridge 会随 ComfyUI 启动和退出，无需再选 Bridge 文件夹。

## 节点和模型

- 在 ComfyUI Manager 安装 `comfyui-tooling-nodes`。需要选区重绘、控制图预处理或参考图时，按功能安装 `comfyui-inpaint-nodes`、`comfyui_controlnet_aux` 或 `ComfyUI_IPAdapter_plus`。装完后重启 ComfyUI。
- 使用 `.gguf` 主模型或文本编码器时，需要在 Manager 安装 **ComfyUI-GGUF**。例如，Flux 2 Klein 使用 `Qwen3-4B-Q4_K_M.gguf` 编码提示词时，即使主模型是 `.safetensors`，也需要 GGUF。Anime 和使用 `.safetensors` 权重与编码器的 Krea 2 Turbo 可以直接跳过这一步。 [ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF)
- 连接后可在「设置 → 连接 → 检测模型」查看当前安装的模型。模型权重另外准备，仍放在 ComfyUI 的模型目录。

如果连不上，查看 ComfyUI 的启动日志。扩展成功启动时会显示 `Photoshop AI Diffusion Bridge` 和本机端口 `7823`。端口被占用时，先退出旧版独立 Bridge，再重启 ComfyUI。

`AI-Diffusion-*-source.zip` 是这一版本的对应源码。许可及上游声明见随包的 `LICENSE` 和 `NOTICE.md`。
