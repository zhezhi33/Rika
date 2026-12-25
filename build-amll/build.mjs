import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {patchCore} from "./patch-core.mjs";
const dir=path.dirname(fileURLToPath(import.meta.url));
const corePath=path.join(dir,"node_modules/@applemusic-like-lyrics/core/dist/amll-core.mjs");
const core=patchCore(fs.readFileSync(corePath,"utf8"));
await esbuild.build({
  absWorkingDir:dir, entryPoints:["src/bridge.jsx"], bundle:true, format:"iife", minify:true,
  legalComments:"eof",loader:{".jsx":"jsx"},jsx:"automatic",
  define:{"process.env.NODE_ENV":'"production"'},target:["chrome110"],
  outfile:"../vendor/amll-full/amll-full.js",logLevel:"info",
  plugins:[{name:"rika-lyric-patch",setup(build){build.onLoad({filter:/amll-core\.mjs$/},args=>{
    assert.equal(path.resolve(args.path).toLowerCase(),path.resolve(corePath).toLowerCase());
    return {contents:core,loader:"js",resolveDir:path.dirname(args.path)};
  });}}]
});
