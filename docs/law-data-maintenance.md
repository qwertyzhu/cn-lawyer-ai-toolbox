# 离线法规库的更新与维护

收录清单在 `scripts/law-sources.json`，每一项标明文本从哪里来：

| publisher | 含义 | 怎么更新 |
|---|---|---|
| `auto` | 全文刊登在 court.gov.cn（含 ipc.court.gov.cn）或 gov.cn，可经 HTTPS 读取 | 每周一 GitHub Actions 自动重新读取；有变化时开 PR 等人确认 |
| `flk` | 只有国家法律法规数据库（flk.npc.gov.cn）有可用的现行文本 | 人工：在自己的浏览器下载 Word 文件后导入 |
| `pending` | 三家官方发布方都没有可用文本 | 暂不收录，`pending` 字段写明原因；不用非官方来源补 |

`auto` 项的 `edition` 是官方页面上必须出现的版本字样（文号、修正日期等）。页面上找不到这个字样时同步会失败并保留原文本，避免把旧版当成现行版。

## 每周自动同步

`.github/workflows/law-sync.yml` 每周一 09:00（北京时间）运行，也可以在 Actions 页面手动运行：

1. `node scripts/sync-official-laws.mjs --write --report sync-report.md`：逐项读取 `auto` 来源（每 2 秒一个请求，User-Agent 写明本项目），解析条文、检查条号连续和版本字样，与库里的文本逐条对比；同时列出最高法司法解释栏目和人大网法律文件栏目近 45 天的新文件，供判断是否加入清单。人大网只能经 HTTP 访问，未加密取得的文本可能在传输中被篡改，所以它的栏目只用来提示有新法或新版本，正文一律走 flk 人工导入；`auto` 来源不是 `https://` 时同步会直接报错。
2. `node scripts/build-laws-data.mjs && npm test`：结构校验和全部测试，不通过则不开 PR。
3. 文本有变化时推送 `law-sync/日期` 分支并开 PR，PR 正文是同步报告。不会直接改 main。
4. `node scripts/law-review-due.mjs`：列出到期需人工核对的 flk 项和 pending 项，写进运行摘要，并在“法规库人工核对提醒” issue 里留言。

需要在仓库 Settings → Actions → General 里打开 “Allow GitHub Actions to create and approve pull requests”，否则第 3 步会失败。用 `GITHUB_TOKEN` 开的 PR 不会自动触发 CI，合并前请手动运行一次或本地 `npm test`。

## flk 人工核对

flk.npc.gov.cn 对程序请求有验证，robots.txt 也不允许抓取，所以脚本不访问它，也不使用浏览器 cookie。

1. 运行 `npm run laws:due`，看哪些条目到期（默认 90 天一次）。
2. 在自己的浏览器打开条目后面的 flk 链接，点“下载”保存 Word 文件到仓库根目录的 `law-imports/`（已在 .gitignore 中）。文件名可以直接用清单 id，例如 `law_lawyers.docx`；也可以保留 flk 给的文件名，脚本按标题匹配。
3. `npm run laws:import-flk`：只显示每个文件对应哪一项、哪些条文新增/删除/改动，不写入。
4. 确认无误后 `node scripts/import-flk-manual.mjs --write`，再 `npm run build:data && npm test`，提交 PR。导入记录（文件名、SHA-256、日期）写在文档的 `provenance` 和 `scripts/law-review-log.json` 里。

## 应用内更新

构建时 `build-laws-data.mjs` 生成 `data/laws-manifest.json`（法规包的 SHA-256、条文数、日期）。应用每次打开法规页时先取 manifest：

- 本机已验证的法规包与 manifest 一致：直接使用，不重复下载。
- 不一致：下载新法规包，SHA-256、结构和条文数都通过才启用，并保存为“最后一次验证通过”的副本。
- 下载或校验失败：继续使用原副本，法规页显示“最新法规包未通过校验，已继续使用 X 版本”。
- 离线：使用本机已验证副本。

数据日期超过 60 天，法规页会提示“离线法规库已 N 天未更新”。“检查更新”按钮可以手动重新检查。
