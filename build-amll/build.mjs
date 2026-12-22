// AMLL 完整播放器界面的打包脚本
// 用 JS API 而不是命令行，避免 PowerShell 把 --define 里的引号吃掉
// （被吃掉的话 process.env.NODE_ENV 会变成未定义标识符，React 走开发分支直接报错）
import * as esbuild from "esbuild";

const outfile = "../vendor/amll-full/amll-full.js";

await esbuild.build({
  entryPoints: ["src/bridge.jsx"],
  bundle: true,
  format: "iife",
  minify: true,
  legalComments: "eof",
  loader: { ".jsx": "jsx" },
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  target: ["chrome110"],
  outfile,
  logLevel: "info",
});
