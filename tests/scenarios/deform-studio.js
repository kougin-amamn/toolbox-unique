/* デフォルメ工房の通し試験(docs/design/deform-studio.md の T-05)。見本で結果が出る、設定を変えると処理し直す、
   ゆがみを置く・戻す(押す・キーボード)、表示の切り替え、保存、壊れた画像の案内を、日本語と英語で確かめる。
   境界線の表示も確かめる。使い方: node tests/scenarios/deform-studio.js */
const { launch, report, splitErrors } = require('../lib/harness');

const PAGE = 'tools/deform-studio/deform-studio.html';

/* 「処理しました」のログが count 件になるまで待つ */
async function waitRuns(page, logs, count) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (logs.filter((l) => /処理しました/.test(l)).length >= count) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

/* 表示している canvas の画素の平均の差 */
async function viewSignature(page) {
  return page.$eval('#view', (c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4 * 97) sum += d[i] + 3 * d[i + 1] + 7 * d[i + 2];
    return sum;
  });
}

(async () => {
  const site = await launch();
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      const { page, logs, context } = await site.open(PAGE, { locale });
      const done = locale === 'ja-JP' ? /できました/ : /Done/;
      await page.click('#sampleBtn');
      if (!(await waitRuns(page, logs, 1))) {
        problems.push(`${locale}: 見本の結果が出ない: ${await page.textContent('#status')}`);
        await context.close();
        continue;
      }
      if (!done.test(await page.textContent('#status')))
        problems.push(`${locale}: 終わりの案内が無い`);
      if (!(await page.textContent('#statsText')).trim())
        problems.push(`${locale}: 色数と面の数が無い`);
      if (await page.isDisabled('#saveBtn')) problems.push(`${locale}: 保存できない`);
      const resultView = await viewSignature(page);
      await page.click('[data-view="source"]');
      const sourceView = await viewSignature(page);
      if (resultView === sourceView) problems.push(`${locale}: 結果が元の画像と同じ`);

      /* 境界線: 形の種類ごとの数が出る */
      await page.click('[data-view="shape"]');
      const legend = await page.$$eval('#legend span', (e) => e.map((x) => x.textContent));
      if (legend.length !== 5 || !/\d/.test(legend[0]))
        problems.push(`${locale}: 境界線の凡例が ${legend.join(',')}`);
      if ((await viewSignature(page)) === resultView)
        problems.push(`${locale}: 境界線の絵が結果と同じ`);
      await page.click('[data-view="source"]');
      if (!(await page.isHidden('#legend'))) problems.push(`${locale}: 元の画像で凡例が出たまま`);

      /* 設定を変えると処理し直す */
      await page.$eval('#simplify', (input) => {
        input.value = '6';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      if (!(await waitRuns(page, logs, 2)))
        problems.push(`${locale}: 設定を変えても処理し直さない`);
      if ((await page.textContent('#simplifyValue')).trim() !== '6')
        problems.push(`${locale}: 値の表示が変わらない`);

      /* 元の画像を押すとゆがみを置き、1つ戻すで消える */
      const box = await page.locator('#view').boundingBox();
      await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.7);
      if (!(await waitRuns(page, logs, 3)))
        problems.push(`${locale}: ゆがみを置いても処理し直さない`);
      if (!logs.some((l) => /処理しました\(.*\/ ゆがみ 1 \//.test(l)))
        problems.push(`${locale}: ゆがみが 1 つにならない`);
      if (await page.isDisabled('#undoBtn')) problems.push(`${locale}: 1つ戻すが使えない`);
      await page.click('#undoBtn');
      if (!(await waitRuns(page, logs, 4))) problems.push(`${locale}: 戻しても処理し直さない`);
      if (!/ゆがみ 0 \//.test(logs.filter((l) => /処理しました/.test(l)).pop()))
        problems.push(`${locale}: 戻してもゆがみが残る`);

      /* キーボードでも置ける */
      await page.focus('#frame');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      if (!(await waitRuns(page, logs, 5))) problems.push(`${locale}: キーボードで置けない`);
      if (!/ゆがみ 1 \//.test(logs.filter((l) => /処理しました/.test(l)).pop()))
        problems.push(`${locale}: キーボードで置いたゆがみが無い`);

      /* 結果を表示している時に押しても置かず、元の画像に切り替わる */
      await page.click('[data-view="result"]');
      await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
      if ((await page.getAttribute('[data-view="source"]', 'aria-pressed')) !== 'true')
        problems.push(`${locale}: 結果を押しても元の画像に切り替わらない`);

      /* 保存 */
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#saveBtn')]);
      if (!/^deform-\d{8}T\d{4}\.png$/.test(download.suggestedFilename()))
        problems.push(`${locale}: 保存の名前が ${download.suggestedFilename()}`);

      /* 壊れた画像 */
      await page.click('#otherBtn');
      await page.setInputFiles('#fileInput', {
        name: 'broken.png',
        mimeType: 'image/png',
        buffer: Buffer.from('これは画像ではありません'),
      });
      await page.waitForFunction(
        () => document.getElementById('startStatus').textContent.trim(),
        null,
        {
          timeout: 10000,
        },
      );
      const broken = await page.textContent('#startStatus');
      if (!/読めません|Could not read/.test(broken))
        problems.push(`${locale}: 壊れた画像の案内が「${broken}」`);

      if (logs.some((l) => /broken\.png/.test(l))) problems.push(`${locale}: ログにファイル名`);
      const { real } = splitErrors(logs);
      if (real.length) problems.push(`${locale}: エラー: ` + real.join(' / '));
      await context.close();
    }
  } finally {
    await site.close();
  }
  process.exit(report('デフォルメ工房', problems) ? 0 : 1);
})();
