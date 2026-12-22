#!/usr/bin/env node
/**
 * Rika Player / 夜航播放器 · 命令行入口
 *
 * npm 全局安装后敲 `rika-player` 就会起一个本机服务：
 *   1. 界面        http://127.0.0.1:8080
 *   2. 网易云 API  http://127.0.0.1:3000
 *   3. QQ 音乐 API http://127.0.0.1:3200
 *
 * 端口被占用时会自动往后找空闲端口，实际地址以启动日志为准；
 * 也可以用环境变量固定：WEB_PORT / NC_PORT / QQ_PORT。
 *
 * 登录凭据默认写在用户数据目录（Windows: %APPDATA%\rika-player，
 * 其他系统: ~/.config/rika-player），也可设置 RIKA_DATA_DIR。
 */

const os = require('os')
const path = require('path')

if (!process.env.RIKA_DATA_DIR) {
  const base = process.platform === 'win32'
    ? (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : path.join(os.homedir(), '.config')
  process.env.RIKA_DATA_DIR = process.env.YEHANG_DATA_DIR || path.join(base, 'rika-player')
}

process.env.RIKA_DATA_DIR = path.resolve(process.env.RIKA_DATA_DIR)
require('fs').mkdirSync(process.env.RIKA_DATA_DIR, { recursive: true })
process.chdir(process.env.RIKA_DATA_DIR)

const { startServer } = require('../server.js')

startServer({ autoPort: true }).catch((err) => {
  console.error('启动失败：' + (err && err.message ? err.message : err))
  process.exit(1)
})
