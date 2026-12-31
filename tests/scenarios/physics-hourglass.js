/* 物理演算の砂時計の通し試験(docs/design/physics-hourglass.md の T-04〜T-06)。開始・一時停止・リセット・振る・色・粒の数・
   向き・設定を覚える・WebGL2 が無い時の案内を、日本語と英語で確かめる。
   使い方: node tests/scenarios/physics-hourglass.js */
const { launch, report, splitErrors } = require('../lib/harness');

const PAGE = 'tools/physics-hourglass/physics-hourglass.html';
const GL = ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'];

/* 描いた直後の絵を 2D の canvas に写し、明るさのばらつきと指紋を取る */
const pictureOf = (page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => {
          const view = document.getElementById('view');
          view.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
          view.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
          requestAnimationFrame(() => {
            const copy = document.createElement('canvas');
            copy.width = 86;
            copy.height = 157;
            copy.getContext('2d').drawImage(view, 0, 0, 86, 157);
            const d = copy.getContext('2d').getImageData(0, 0, 86, 157).data;
            const tones = new Set();
            let sum = 0;
            for (let i = 0; i < d.length; i += 4) {
              tones.add(d[i] >> 3);
              sum = (sum * 31 + d[i]) >>> 0;
            }
            done({ tones: tones.size, sum });
          });
        }),
      ),
  );

(async () => {
  const site = await launch(GL);
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      const { page, logs, context } = await site.open(PAGE, { locale, wait: 1500 });
      await page.waitForFunction(() => window.I18n && I18n.isReady());
      const text = async (id) => (await page.textContent('#' + id)).trim();
      const expect = async (id, pattern, what) => {
        const now = await text(id);
        if (!pattern.test(now)) problems.push(`${locale}: ${what}(「${now}」)`);
      };
      await page.waitForTimeout(200);
      await expect('startBtn', /^(開始|Start)$/, 'T-04 最初のボタン');
      const first = await pictureOf(page);
      if (first.tones < 15) problems.push(`${locale}: T-04 絵が描けていない(${first.tones})`);

      await page.click('#startBtn');
      await page.waitForFunction(() => document.getElementById('progress').value > 5, null, {
        timeout: 60000,
      });
      await page.click('#shakeBtn');
      await page.click('#startBtn');
      await expect('startBtn', /^(再開|Resume)$/, 'T-04 一時停止のボタン');
      const fallen = await page.evaluate(() => document.getElementById('progress').value);
      await page.waitForTimeout(400);
      if ((await page.evaluate(() => document.getElementById('progress').value)) !== fallen)
        problems.push(`${locale}: T-04 止めても砂が落ちる`);
      const later = await pictureOf(page);
      if (later.sum === first.sum) problems.push(`${locale}: T-04 絵が変わらない`);
      await page.click('#resetBtn');
      await expect('timeText', /^00:00$/, 'T-04 リセット');

      await page.click('[data-color="#d5a363"]');
      await page.focus('#view');
      await page.keyboard.press('ArrowRight');
      await page.click('#setBtn');
      await page.locator('#countRange').fill('500');
      await page.locator('#countRange').dispatchEvent('change');
      await page.locator('#tiltSideRange').fill('10');
      await expect('tiltSideText', /^10°$/, 'T-05 傾きの表示');
      await page.keyboard.press('Escape');
      await expect('releasedText', /^0 \/ 500 (粒|grains)$/, 'T-05 粒の数');
      await page.reload();
      await page.waitForTimeout(1200);
      await expect('releasedText', /^0 \/ 500 (粒|grains)$/, 'T-05 粒の数を覚えている');
      if ((await page.getAttribute('[data-color="#d5a363"]', 'aria-pressed')) !== 'true')
        problems.push(`${locale}: T-05 砂の色を覚えていない`);

      if (locale === 'en-US') {
        const left = await page.evaluate(() =>
          [...document.querySelectorAll('main, #settings')]
            .map((el) => el.textContent)
            .join('')
            .match(/[ぁ-んァ-ン一-龠]+/g),
        );
        if (left) problems.push('en-US: 日本語が残っている ' + left.slice(0, 5));
      }
      problems.push(...splitErrors(logs).real);
      await context.close();
    }
    const context = await site.open('index.html');
    await context.page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
        return kind === 'webgl2' ? null : original.call(this, kind, ...rest);
      };
    });
    await context.page.goto(site.base + '/' + PAGE);
    await context.page.waitForTimeout(800);
    if (!/WebGL2/.test(await context.page.textContent('#problemText')))
      problems.push('T-06 WebGL2 が無い時の案内が出ない');
  } finally {
    await site.close();
  }
  process.exitCode = report('physics-hourglass(ja / en)', problems) ? 0 : 1;
})();
