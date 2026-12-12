---
name: webxr-https
description: 为 WebXR 作品准备用户自行操作的 HTTPS 部署。适用于在 Quest、PICO 或其他 VR/AR 设备的 WebXR 浏览器打开作品，以及检查托管地址、证书和 XR 入口。
---

# 用 HTTPS 发布 WebXR 作品

用同一个 HTTPS 作品地址覆盖支持所需 WebXR 模式的设备。在 Quest、PICO 等设备的内置浏览器中打开地址，再点击作品页的「进入 XR」。随包样板请求 `immersive-vr` 和 `local-floor`，设备能显示网页与实际进入 XR 是两项验收。

## 准备发布文件

1. 核对用户要发布的作品和预览版本。Cindy WebXR 工程可通过 `project_action` 的 `build_preview` 生成当前快照，再用 `status` 核对成功的 `attempt.buildId`。静态文件位于工程的 `.webxr/builds/<buildId>/site/`，同层的 `manifest.json` 记录对应的文件哈希。其他工程采用自身的静态构建输出。
2. 用户要求准备发布物时，将 `index.html` 和作品实际引用的模块、样式及资源复制到新的本地发布目录。保留文件的相对路径和大小写，核对页面或资源中的外部依赖也使用可访问的 HTTPS。发布目录只包含作品运行所需的公开文件。工程历史、构建报告、开发配置和凭据留在工作区。
3. 提供发布目录、构建版本和入口 `index.html`。局域网试玩地址用于 Windows 版妙趣象 XR 浏览器的接收流程。设备浏览器使用用户发布后的 HTTPS 地址。

## 给用户一条符合现有环境的路径

- **托管服务提供 HTTPS 地址。** 用户可将发布目录上传至支持静态站点的服务，使用服务提供的 HTTPS 子域名。例如 Cloudflare Pages 的 Direct Upload 可以上传静态文件夹并分配 `pages.dev` 地址。用户自行选择项目可见性并在相同的设备网络上核对可达性。 [Cloudflare Pages 直接上传](https://developers.cloudflare.com/pages/get-started/direct-upload/)
- **使用已有 HTTPS 站点。** 用户可将发布目录放到现有静态站点的子路径。确认直接打开作品目录或 `index.html` 时，脚本与资源仍能按相对路径加载。
- **用户管理域名和服务器。** 按实际托管方案准备 DNS 记录和服务配置，记录域名、静态目录或端口。连接托管服务时使用其要求的记录。自行提供 TLS 时，核对域名所有权验证、证书签发与续期、设备信任链及 HTTPS 可达性。已有反向代理时，将作品路由指向专门托管发布目录的静态服务。普通静态站点也可以由 Caddy 直接服务。 [Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https)

已有公网域名和服务器时，可以提供这样的 Caddyfile 示例。用户替换域名与部署目录，按其环境核对 DNS、ACME 验证和端口后应用。

```caddyfile
xr.example.com {
    root * /srv/webxr
    file_server
}
```

助手可准备本地文件和配置草稿，按用户提供的网址做只读检查。实际上传、发布、修改 DNS、签发证书、应用代理配置及维护账号权限由用户在托管平台或服务器上操作。

## 核对可访问与可试玩

1. 核对最终网址使用 HTTPS，证书的域名和有效期匹配，目标设备信任证书链。用普通浏览器打开入口，观察模块、纹理与模型是否加载，记录 404、证书、混合内容或跨域错误。
2. 在目标设备浏览器中打开同一地址。查看「进入 XR」是否可用，进入后点选一个目标并正常退出。可用开发工具时，查看 `isSecureContext`、`navigator.xr` 和 `await navigator.xr.isSessionSupported('immersive-vr')`，以实际进入结果核对样板要求。
3. 交付时写明已检查的 URL、构建、设备型号和浏览器版本。仅完成网页访问时，记录沉浸试玩待验证。 [Meta WebXR 的 HTTPS 要求](https://developers.meta.com/vr/documentation/web/port-vr-xr/) · [PICO 4 Ultra 开发者资料](https://developer.picoxr.com/pico4-ultra/) · [WebXR Device API](https://www.w3.org/TR/webxr/)
