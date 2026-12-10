// Lists the source-list entries that need a person: flk texts due for the manual download-and-import check
// and entries with no official text yet. (Automatic-sync failures are in the sync report.)
// Usage: node scripts/law-review-due.mjs [--out file.md] [--today YYYY-MM-DD]
import fs from 'node:fs';
import { FLK, loadSources, todayInChina } from './lib/law-text.mjs';
import { readReviewLog } from './lib/review-log.mjs';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
};
const today = arg('--today') || todayInChina();
const days = (from) => Math.round((Date.parse(today) - Date.parse(from)) / 86400000);

export const MANUAL_REVIEW_DAYS = 90;

const log = readReviewLog();
const manual = [];
const pending = [];
for (const s of loadSources()) {
  const last = log[s.id]?.checkedAt;
  if (s.publisher === 'pending') {
    pending.push(`- ${s.shortTitle}：${s.pending}`);
  } else if (s.publisher === 'flk') {
    const every = s.reviewEveryDays || MANUAL_REVIEW_DAYS;
    if (!last || days(last) >= every) {
      manual.push(`- [ ] ${s.shortTitle}（${last ? `上次核对 ${last}` : '尚未人工核对'}${s.manualReason ? `；${s.manualReason}` : ''}）${s.flk ? ` ${FLK}/detail?id=${s.flk}` : ''}`);
    }
  }
}

const out = [
  `## 法规库待人工处理（${today}）`,
  '',
  `### 到期需在 flk 人工核对（${manual.length}）`,
  '',
  '在自己的浏览器打开链接，下载 Word 文件放进 `law-imports/`（文件名可用清单 id），然后运行 `node scripts/import-flk-manual.mjs` 查看差异，确认后加 `--write`。',
  '',
  ...(manual.length ? manual : ['- 无']),
  '',
  `### 尚无官方文本、暂未收录（${pending.length}）`,
  '',
  ...(pending.length ? pending : ['- 无']),
  '',
].join('\n');

if (arg('--out')) fs.writeFileSync(arg('--out'), out);
console.log(out);
