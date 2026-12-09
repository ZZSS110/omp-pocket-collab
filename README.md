# OMP Pocket 主机插件 v0.6.0-beta.8

修复默认历史库授权误判。当前 OMP 会话在另一个目录、项目子目录未创建或某个项目目录不可读取，不再拦住独立验证过的默认历史库。仍只向选定手机提供只读历史；不开放非默认 OMP 存储布局，不改变实时协作权限，不关闭会话。

已切换公开 Git 更新源的主机：在终端运行 `omp plugin upgrade omp-pocket`。重新打开 OMP 后用 `/pocket history on` 开启。无须更新手机或中继。仍在用本地归档安装的主机先运行一次：

```bash
omp plugin install 'https://github.com/ZZSS110/omp-pocket-collab.git#host-plugin'
```
