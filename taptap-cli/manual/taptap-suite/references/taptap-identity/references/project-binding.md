# 项目绑定

项目绑定把当前目录固定到一个真实厂商/应用，保存在 `.taptap/project.json`，只含环境、profile、厂商/应用 ID、包类型/运行时和核对时间等非凭证数据。

```bash
taptap-cli app +bind-project --dev-id <id> --app-id <id>
taptap-cli app +current-project
taptap-cli app +current-project --refresh
taptap-cli app +unbind-project
```

- `+bind-project` 先按当前账号核对应用属于该厂商；只有一个候选也不会静默绑定。
- scope 优先级：显式参数 → 当前项目绑定 → profile 已选 scope；显式换厂商时不得混入旧 app。
- `+current-project --refresh` 只在 `getMiniAppInfo` 可用时读取实时身份；不可用或失败时标记为 stale，不把绑定当作新鲜成功。
- `+unbind-project` 只清项目绑定，不退出登录；清凭证用 `auth logout`。
- 换凭证后重新核对归属；本地绑定不是权限。
