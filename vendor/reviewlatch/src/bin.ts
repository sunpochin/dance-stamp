#!/usr/bin/env node
/* 檔案用途：跨 Node/Bun 打包用 CLI 執行入口；所在層：CLI；主要關聯：cli.ts、package.json。 */
import { main } from './cli.ts';

// 獨立入口避免 Bun --target=node 將 import.meta.main 編譯成在 Node ESM 報錯的 __require.main。
process.exitCode = main(process.argv.slice(2));
