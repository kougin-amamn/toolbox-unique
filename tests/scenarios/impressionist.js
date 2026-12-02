/* 印象派アトリエの通し試験(docs/design/impressionist.md の T-07・T-08。段1 の範囲)。
   試験用の画像を解析して「仕組みを見る」の各表示が出る・取り消せる・壊れた画像と WebGL2 が無い時の案内・外への通信が無いことを、
   日本語と英語で確かめる。使い方: node tests/scenarios/impressionist.js */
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
        if (!/^(https?:\/\/(127\.0\.0\.1|localhost)|data:|blob:)/.test(r.url())) outside.push(r.url());
      });
      await page.waitForFunction(() => window.I18n && I18n.isReady());
      await page.waitForTimeout(300);
      if (!(await page.isHidden('#unsupportedText'))) problems.push(`${locale}: WebGL2 があるのに使えないと出る`);

      /* 解析して、各表示に切り替えられる */
      await page.click('[data-sample="rings"]');
      await page.waitForFunction(() => !document.getElementById('otherBtn').hidden, null, { timeout: 30000 });
      const status = (await page.textContent('#statusText')).trim();
      if (!/解析しました|Analyzed/.test(status)) problems.push(`${locale}: 解析の結果が「${status}」`);
      const pressed = await page.getAttribute('[data-map="direction"]', 'aria-pressed');
      if (pressed !== 'true') problems.push(`${locale}: 解析の後に方向場が選ばれていない`);
      const seen = new Set();
      for (const map of ['original', 'luminance', 'smoothed', 'tone', 'color', 'gradient', 'direction', 'importance']) {
        await page.click(`[data-map="${map}"]`);
        const pixel = await page.evaluate(() => {
          const c = document.getElementById('preview');
          return Array.from(c.getContext('2d').getImageData(300, 200, 1, 1).data).join(',');
        });
        seen.add(pixel);
        const legend = (await page.textContent('#legendText')).trim();
        if (!legend || /\{/.test(legend)) problems.push(`${locale}: ${map} の説明が「${legend}」`);
      }
      if (seen.size < 5) problems.push(`${locale}: 表示を切り替えても画像がほとんど変わらない(${seen.size})`);

      /* 取り消し */
      await page.click('#otherBtn');
      await page.click('[data-sample="sky"]');
      await page.click('#cancelBtn');
      if (await page.isHidden('#startScreen')) problems.push(`${locale}: 取り消しても最初に戻らない`);

      /* 壊れた画像 */
      await page.setInputFiles('#fileInput', {
        name: 'broken.jpg',
        mimeType: 'image/jpeg',
        buffer: Buffer.from('not really a jpeg'),
      });
      await page.waitForFunction(() => document.getElementById('startStatus').textContent.trim().length > 0);
      await page.waitForTimeout(300);
      const broken = (await page.textContent('#startStatus')).trim();
      if (!/壊れている|damaged/.test(broken)) problems.push(`${locale}: 壊れた画像の案内が「${broken}」`);

      if (outside.length) problems.push(`${locale}: 外への通信がある: ${outside.join(' ')}`);
      if (!logs.some((l) => /解析を終えました\(合計 \d+ms/.test(l))) problems.push(`${locale}: 解析のログが無い`);
      if (!logs.some((l) => /解析を取り消しました/.test(l))) problems.push(`${locale}: 取り消しのログが無い`);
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
    if (!logs.some((l) => /WebGL2 が使えない/.test(l))) problems.push('WebGL2 が無い時の警告のログが無い');
    await context.close();
  } finally {
    await site.close();
  }
  process.exit(report('印象派アトリエ(段1)', problems) ? 0 : 1);
})();
