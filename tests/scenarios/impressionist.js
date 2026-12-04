/* 印象派アトリエの通し試験(docs/design/impressionist.md の T-07・T-08。段4 の範囲)。
   試験用の画像を解析して筆で描き終える・最後まで飛ばす・層ごとの表示・比較・プリセットとスライダーと効果の切り替えでの描き直し・
   保存・設定を覚える・「仕組みを見る」の各表示・取り消し・壊れた画像と WebGL2 が無い時の案内・外への通信が無いことを、
   日本語と英語で確かめる。
   使い方: node tests/scenarios/impressionist.js */
const { launch, report, splitErrors } = require('../lib/harness');

const PAGE = 'tools/impressionist/impressionist.html';
const GL = ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'];

(async () => {
  const site = await launch(GL);
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      const { page, logs, context } = await site.open(PAGE, { locale });
      const outside = [];
      page.on('request', (r) => {
        if (!/^(https?:\/\/(127\.0\.0\.1|localhost)|data:|blob:)/.test(r.url()))
          outside.push(r.url());
      });
      await page.waitForFunction(() => window.I18n && I18n.isReady());
      await page.waitForTimeout(300);
      if (!(await page.isHidden('#unsupportedText')))
        problems.push(`${locale}: WebGL2 があるのに使えないと出る`);

      /* 解析して、筆で描き終える(途中で最後まで飛ばす) */
      await page.click('[data-sample="rings"]');
      await page.waitForFunction(() => !document.getElementById('skipBtn').hidden, null, {
        timeout: 30000,
      });
      await page.waitForTimeout(400);
      await page.click('#skipBtn');
      await page.waitForFunction(() => !document.getElementById('otherBtn').hidden, null, {
        timeout: 120000,
      });
      const status = (await page.textContent('#statusText')).trim();
      if (!/描き終えました|Finished/.test(status))
        problems.push(`${locale}: 描画の結果が「${status}」`);
      const pressed = await page.getAttribute('[data-map="painting"]', 'aria-pressed');
      if (pressed !== 'true') problems.push(`${locale}: 描き終えた時に絵が選ばれていない`);
      if (await page.isHidden('#layerChips')) problems.push(`${locale}: 層ごとの表示が出ない`);
      /* 絵は下地の色だけでなく、画素の色がばらついている(筆が描かれている) */
      const paintedColors = await page.evaluate(() => {
        const c = document.getElementById('paint');
        const copy = document.createElement('canvas');
        copy.width = c.width;
        copy.height = c.height;
        copy.getContext('2d').drawImage(c, 0, 0);
        const d = copy.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const set = new Set();
        for (let i = 0; i < d.length; i += 4 * 97)
          set.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4));
        return set.size;
      });
      if (paintedColors < 20) problems.push(`${locale}: 絵に色が少ない(${paintedColors})`);
      await page.click('[data-layer="0"]');
      if ((await page.getAttribute('[data-layer="0"]', 'aria-pressed')) !== 'true')
        problems.push(`${locale}: 下塗りまでの表示に切り替わらない`);
      /* 比較: 値を上げると元の写真が重なり、0 に戻すと消える */
      await page.$eval('#compareRange', (el) => {
        el.value = '50';
        el.dispatchEvent(new Event('input'));
      });
      if (!(await page.$eval('#preview', (el) => !el.hidden && el.classList.contains('overlay'))))
        problems.push(`${locale}: 比較で元の写真が重ならない`);
      await page.$eval('#compareRange', (el) => {
        el.value = '0';
        el.dispatchEvent(new Event('input'));
      });
      if (!(await page.isHidden('#preview')))
        problems.push(`${locale}: 比較を 0 にしても元の写真が残る`);

      /* 高さと法線は絵の canvas に出し、絵と違う画像になる。絵に戻すと元に戻る */
      const paintPixels = () =>
        page.evaluate(() => {
          const c = document.getElementById('paint'),
            copy = document.createElement('canvas');
          copy.width = c.width;
          copy.height = c.height;
          copy.getContext('2d').drawImage(c, 0, 0);
          return Array.from(copy.getContext('2d').getImageData(200, 150, 1, 1).data).join(',');
        });
      const asPainted = await paintPixels();
      await page.click('[data-map="height"]');
      if (await page.isHidden('#paint')) problems.push(`${locale}: 高さが絵の canvas に出ない`);
      const asHeight = await paintPixels();
      await page.click('[data-map="normal"]');
      const asNormal = await paintPixels();
      await page.click('[data-map="painting"]');
      if (asHeight === asPainted || asNormal === asPainted || asHeight === asNormal)
        problems.push(`${locale}: 高さ・法線の表示が絵と変わらない`);
      if ((await paintPixels()) !== asPainted) problems.push(`${locale}: 絵に戻しても元に戻らない`);

      /* 保存(長辺 1024px の PNG) */
      await page.selectOption('#saveSize', '1024');
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#saveBtn')]);
      if (!/^impressionist-\d{8}T\d{4}\.png$/.test(download.suggestedFilename()))
        problems.push(`${locale}: 保存の名前が「${download.suggestedFilename()}」`);

      /* プリセット・スライダー・効果を変えると描き直す(アニメーションは飛ばす) */
      const finishedCount = () => logs.filter((l) => /描き終えました\(筆/.test(l)).length;
      async function waitRepaint(before, label) {
        const start = Date.now();
        while (finishedCount() <= before && Date.now() - start < 90000)
          await page.waitForTimeout(200);
        await page.waitForFunction(() => !document.getElementById('saveBtn').disabled, null, {
          timeout: 30000,
        });
        if (finishedCount() <= before) problems.push(`${locale}: ${label}で描き直さない`);
      }
      let before = finishedCount();
      await page.click('[data-preset="renoir"]');
      await waitRepaint(before, 'プリセット');
      if ((await page.getAttribute('[data-preset="renoir"]', 'aria-pressed')) !== 'true')
        problems.push(`${locale}: 選んだプリセットに印が付かない`);
      before = finishedCount();
      await page.$eval('[data-value="division"]', (el) => {
        el.value = '0';
        el.dispatchEvent(new Event('change'));
      });
      await waitRepaint(before, 'スライダー');
      if ((await page.getAttribute('[data-preset="renoir"]', 'aria-pressed')) !== 'false')
        problems.push(`${locale}: スライダーを動かしてもプリセットの印が残る`);
      before = finishedCount();
      await page.click('#detailBtn');
      await page.click('[data-effect="light"]');
      await page.click('[data-effect="texture"]');
      await page.click('#settingsClose');
      await waitRepaint(before, '効果の切り替え');
      const saved = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('impressionist-settings')),
      );
      if (
        !saved ||
        saved.values.division !== 0 ||
        saved.effects.light !== false ||
        saved.effects.texture !== false ||
        saved.preset !== null
      )
        problems.push(`${locale}: 設定を覚えていない: ${JSON.stringify(saved)}`);
      if (!logs.some((l) => /保存しました\(1024×768 \/ PNG/.test(l)))
        problems.push(`${locale}: 保存のログが無い`);

      const seen = new Set();
      for (const map of [
        'original',
        'luminance',
        'smoothed',
        'tone',
        'color',
        'gradient',
        'direction',
        'importance',
        'error',
      ]) {
        await page.click(`[data-map="${map}"]`);
        const pixel = await page.evaluate(() => {
          const c = document.getElementById('preview');
          return Array.from(c.getContext('2d').getImageData(300, 200, 1, 1).data).join(',');
        });
        seen.add(pixel);
        const legend = (await page.textContent('#legendText')).trim();
        if (!legend || /\{/.test(legend)) problems.push(`${locale}: ${map} の説明が「${legend}」`);
      }
      if (seen.size < 6)
        problems.push(`${locale}: 表示を切り替えても画像がほとんど変わらない(${seen.size})`);

      /* 取り消し */
      await page.click('#otherBtn');
      await page.click('[data-sample="sky"]');
      await page.click('#cancelBtn');
      if (await page.isHidden('#startScreen'))
        problems.push(`${locale}: 取り消しても最初に戻らない`);

      /* 壊れた画像 */
      await page.setInputFiles('#fileInput', {
        name: 'broken.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('not really a jpeg'),
      });
      await page.waitForFunction(
        () => document.getElementById('startStatus').textContent.trim().length > 0,
      );
      await page.waitForTimeout(300);
      const broken = (await page.textContent('#startStatus')).trim();
      if (!/壊れている|damaged/.test(broken))
        problems.push(`${locale}: 壊れた画像の案内が「${broken}」`);

      if (outside.length) problems.push(`${locale}: 外への通信がある: ${outside.join(' ')}`);
      if (!logs.some((l) => /解析を終えました\(合計 \d+ms/.test(l)))
        problems.push(`${locale}: 解析のログが無い`);
      if (!logs.some((l) => /描き終えました\(筆 \d+本/.test(l)))
        problems.push(`${locale}: 描き終えたログが無い`);
      const layerLogs = logs.filter((l) => /層を描きました/.test(l)).length;
      if (layerLogs < 5 || layerLogs % 5)
        problems.push(`${locale}: 層のログが5つずつでない(${layerLogs})`);
      if (!logs.some((l) => /(解析|描画)を取り消しました/.test(l)))
        problems.push(`${locale}: 取り消しのログが無い`);
      const { real } = splitErrors(logs);
      if (real.length) problems.push(`${locale}: エラー: ` + real.join(' / '));
      await context.close();
    }

    /* WebGL2 が無い時は、案内を出して写真を選べない */
    const { page, logs, context } = await site.open(PAGE);
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, options) {
        return kind === 'webgl2' ? null : original.call(this, kind, options);
      };
    });
    await page.reload();
    await page.waitForTimeout(500);
    if (await page.isHidden('#unsupportedText')) problems.push('WebGL2 が無いのに案内が出ない');
    if (!(await page.isHidden('#fileLabel'))) problems.push('WebGL2 が無いのに写真を選べる');
    if (!logs.some((l) => /WebGL2 が使えない/.test(l)))
      problems.push('WebGL2 が無い時の警告のログが無い');
    await context.close();
  } finally {
    await site.close();
  }
  process.exit(report('印象派アトリエ(段4)', problems) ? 0 : 1);
})();
