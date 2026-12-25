# Rika

Rika 是支持本地音乐、网易云音乐和 QQ 音乐的 Windows 桌面播放器。

[下载 Rika 2.0.3](https://github.com/zhezhi33/Rika/releases/tag/v2.0.3) · 提供安装版和免安装版

## 功能

- **曲库与搜索**：支持网易云音乐、QQ 音乐扫码登录和本地音乐导入；搜索歌曲、歌手、专辑和歌单，查看 MV。
- **日推与收藏**：每日推荐、历史日推日历、红心音乐、歌单收藏；支持歌单内搜索、排序、播放全部和随机播放。
- **个人音乐库**：本地歌曲、下载列表、播放历史、听歌统计与排行，以及网易云云盘入口。
- **播放与队列**：顺序播放、随机播放和单曲循环；管理播放队列、选择音质与输出设备。符合条件的本地或已下载歌曲支持无缝衔接。
- **下载与缓存**：支持单曲或批量下载、导出 M3U；已播放音频的缓存上限可设为 1–20 GB，也可更改目录或清理。
- **歌词与封面**：AMLL 全屏歌词和流体背景；支持逐字歌词、翻译和音译（视音源提供情况），以及动态封面、封面展开动画与可自定义的桌面歌词。
- **桌面控制**：迷你播放器、系统托盘、全局快捷键；可选 Steam 播放状态集成。
- **界面与主题**：经典和新版布局、可调侧栏、浅色和深色主题、自定义配色；玻璃透明度、背景模糊和播放条外观可调。日推可选日出日落或天气背景，天气联网默认不开启。
- **账号与互动**：双平台账号管理、个人主页和私信；提供 Rika 一起听房间，以及网易云一起听分享链接的交接入口。

## 关于仓库

本仓库包含 Rika 应用源码、构建脚本和 Windows 发行包。当前源码基于已发布的 2.0.3，已排除登录信息、本机数据和构建产物。

## 开发与构建

- 使用 Node.js 20 或更新版本运行 npm ci 安装依赖，再运行 npm run app 启动。
- 运行 npm run check 检查语法，npm test 运行基础测试。
- 在 Windows 安装 .NET SDK 后，运行 npm run dist 构建安装版与免安装版。
- 后续发行使用版本号：标签为 v2.0.3 这类格式，发行标题、安装包和免安装包文件名不附日期。

## 致谢

- [Apple Music-like Lyrics（AMLL）](https://github.com/amll-dev/applemusic-like-lyrics)：歌词界面与流体背景。
- [AMLL TTML 歌词库](https://github.com/amll-dev/amll-ttml-db)：TTML 歌词数据。
- [NeteaseCloudMusicApiEnhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) 与 [QQ Music API](https://github.com/yakult-green-tea/qq-music-api)：音乐平台接入。
- [Open-Meteo](https://open-meteo.com/) 与 [GeoJS](https://www.geojs.io/)：可选天气数据、城市搜索和 IP 地区估算。
- [Electron](https://www.electronjs.org/)：Windows 桌面运行框架。
