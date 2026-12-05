/* 保存容量メーターの通し試験(docs/design/storage-meter.md の T-02)。値と棒が出る、IndexedDB に書くと
   「調べ直す」で使用量が増える、内訳、estimate が無い時の案内を、日本語と英語で確かめる。
   使い方: node tests/scenarios/storage-meter.js */
const { launch, report, splitErrors } = require('../lib/harness');

const PAGE = 'tools/storage-meter/storage-meter.html';
const SIZE = /^\d+(\.\d)? (B|KB|MB|GB|TB)$/;

(async () => {
  const site = await launch();
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      const { page, logs, context } = await site.open(PAGE, { locale });
      await page.waitForFunction(() => document.getElementById('quotaText').textContent !== '—');
      const usage = (await page.textContent('#usageText')).trim();
      const quota = (await page.textContent('#quotaText')).trim();
      if (!SIZE.test(usage) || !SIZE.test(quota))
        problems.push(`${locale}: 使用量と上限が「${usage} / ${quota}」`);
      if (!(await page.textContent('#percentText')).trim()) problems.push(`${locale}: 割合が無い`);
      if (
        !(await page.textContent('#originText')).includes(
          site.base.replace(/\/$/, '').replace(/\/[^/]*$/, ''),
        )
      )
        problems.push(`${locale}: オリジンが無い`);

      /* 1MB ほど IndexedDB に書くと、調べ直した使用量が増える */
      const before = await page.evaluate(() => navigator.storage.estimate().then((e) => e.usage));
      await page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const open = indexedDB.open('storage-meter-test', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('s');
            open.onsuccess = () => {
              const tx = open.result.transaction('s', 'readwrite');
              tx.objectStore('s').put(
                new Uint8Array(1024 * 1024).map((_, i) => i * 7),
                'x',
              );
              tx.oncomplete = () => resolve();
              tx.onerror = () => reject(tx.error);
            };
          }),
      );
      await page.click('#refreshBtn');
      await page.waitForTimeout(500);
      const after = await page.evaluate(() => navigator.storage.estimate().then((e) => e.usage));
      if (!(after > before))
        problems.push(`${locale}: 書いても使用量が増えない(${before} → ${after})`);
      if ((await page.textContent('#usageText')).trim() === usage)
        problems.push(`${locale}: 調べ直しても表示が変わらない(${usage})`);
      const details = await page.$$eval('#detailList dt', (d) => d.map((e) => e.textContent));
      if (!details.includes('IndexedDB'))
        problems.push(`${locale}: 内訳に IndexedDB が無い: ${details.join(',')}`);
      if (!logs.some((l) => /使用量を調べました\(使用量 .* \/ 上限 .*\)/.test(l)))
        problems.push(`${locale}: 結果のログが無い`);
      const { real } = splitErrors(logs);
      if (real.length) problems.push(`${locale}: エラー: ` + real.join(' / '));
      await context.close();
    }

    /* estimate が無いブラウザ */
    {
      const { page, logs, context } = await site.open(PAGE);
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'storage', { value: undefined });
      });
      await page.reload();
      await page.waitForTimeout(300);
      const text = await page.textContent('#status');
      if (!/調べられません/.test(text)) problems.push(`estimate が無い時の案内が「${text}」`);
      if (!logs.some((l) => /^warning .*調べられませんでした/.test(l)))
        problems.push('estimate が無い時の警告が無い');
      await context.close();
    }
  } finally {
    await site.close();
  }
  process.exit(report('保存容量メーター', problems) ? 0 : 1);
})();
