/* 筆跡診断の通し試験(docs/design/handwriting-diagnosis.md の T-08)。マウスで4つのお題を手本どおりに書き、
   書き直し・次へ・結果の3つの見出し・再生・もう一度が動くこと、ログに座標が出ないことを、日本語と英語で確かめる。
   使い方: node tests/scenarios/handwriting-diagnosis.js */
const { launch, report, splitErrors } = require('../lib/harness');
const data = require('../../tools/handwriting-diagnosis/handwriting-diagnosis-data.json');

const PAGE = 'tools/handwriting-diagnosis/handwriting-diagnosis.html';

/* 手本の画(0〜1)を、書く枠の中(0.2〜0.8)に置いてマウスでなぞる */
async function draw(page, corners, box) {
  const at = ([x, y]) => [
    box.x + (0.2 + x * 0.6) * box.height,
    box.y + (0.2 + y * 0.6) * box.height,
  ];
  await page.mouse.move(...at(corners[0]));
  await page.mouse.down();
  for (let i = 1; i < corners.length; i++) await page.mouse.move(...at(corners[i]), { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(120);
}

async function writeTask(page, task) {
  const box = await page.locator('#padCanvas').boundingBox();
  if (task.free) {
    /* 名前の代わりに「三」のような字を3つ並べる */
    for (const x of [0, 0.8, 1.6])
      for (const y of [0.1, 0.4, 0.7])
        await draw(
          page,
          [
            [x, y],
            [x + 0.5, y],
          ],
          box,
        );
    return;
  }
  for (const s of task.strokes) await draw(page, [s.from].concat(s.via || [], [s.to]), box);
}

(async () => {
  const site = await launch();
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      const { page, logs, context } = await site.open(PAGE, { locale });
      await page.waitForFunction(() => !document.getElementById('startBtn').disabled);
      await page.click('#startBtn');

      /* 書き直すと線が消え、「次へ」が押せなくなる */
      const box = await page.locator('#padCanvas').boundingBox();
      await draw(
        page,
        [
          [0, 0],
          [1, 1],
        ],
        box,
      );
      if (await page.isDisabled('#nextBtn')) problems.push(`${locale}: 書いても「次へ」が押せない`);
      await page.click('#clearBtn');
      if (!(await page.isDisabled('#nextBtn')))
        problems.push(`${locale}: 書き直しても「次へ」が押せる`);

      for (const task of data.tasks) {
        await writeTask(page, task);
        await page.click('#nextBtn');
      }
      if (await page.isHidden('#resultScreen')) {
        problems.push(`${locale}: 結果が出ない`);
        await context.close();
        continue;
      }
      const chart = await page.locator('#chartItems .item').count();
      const expert = await page.locator('#expertItems .item').count();
      const wantChart = data.items.filter((i) => i.group === 'chart').length;
      const wantExpert = data.items.filter((i) => i.group === 'expert').length;
      if (chart !== wantChart || expert !== wantExpert)
        problems.push(`${locale}: 項目の数が違う(${chart} / ${expert})`);
      const values = await page.locator('.item-value').allTextContents();
      if (values.some((v) => /NaN|undefined|null/.test(v)))
        problems.push(`${locale}: おかしな値がある: ${values.join(' | ')}`);
      const absent = await page.locator('.item-value.absent').allTextContents();
      /* マウスなので筆圧だけが測れない(手本どおりに書いたので、ほかは測れる) */
      if (absent.length !== 1) problems.push(`${locale}: 測れない項目: ${absent.join(' | ')}`);
      const order = (await page.locator('#expertItems .item-value').nth(6).textContent()).trim();
      const asModel = locale === 'ja-JP' ? '永は手本どおり' : '永: as in the model';
      if (!order.startsWith(asModel)) problems.push(`${locale}: 筆順が「${order}」`);
      if ((await page.locator('#readingList li').count()) < 1)
        problems.push(`${locale}: 診断が無い`);
      if ((await page.locator('.replay .chip').count()) !== 4)
        problems.push(`${locale}: 再生が4つない`);
      await page.locator('.replay .chip').first().click();
      await page.waitForTimeout(300);

      if (locale === 'en-US') {
        const title = (
          await page.locator('#resultScreen .section-title').first().textContent()
        ).trim();
        if (title !== 'Handwriting chart') problems.push('英語: 見出しが「' + title + '」');
        const name = (await page.locator('.item-name').first().textContent()).trim();
        if (name !== 'Character size') problems.push('英語: 項目名が「' + name + '」');
      }

      await page.click('#againBtn');
      if (await page.isHidden('#introScreen')) problems.push(`${locale}: もう一度で最初に戻らない`);

      if (logs.filter((l) => /お題を書き終えました/.test(l)).length !== 4)
        problems.push(`${locale}: お題のログが4つない`);
      if (!logs.some((l) => /結果を出しました\(測れた項目 \d+/.test(l)))
        problems.push(`${locale}: 結果のログが無い`);
      if (logs.some((l) => /"x"|points|\d\.\d{4}/.test(l)))
        problems.push(`${locale}: ログに座標らしき物がある`);
      const { real } = splitErrors(logs);
      if (real.length) problems.push(`${locale}: エラー: ` + real.join(' / '));
      await context.close();
    }
  } finally {
    await site.close();
  }
  process.exit(report('筆跡診断', problems) ? 0 : 1);
})();
