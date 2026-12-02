/* チラつきチェッカーの通し試験(docs/design/flicker-checker.md)。Chromium の偽のカメラで、
   許可済みなら開いてすぐ測る・縞の無い映像を誤検出しない・判定と数字が出る・オフとオンでボタンの幅が変わらない・校正の案内・英語の画面を確かめる。
   縞がある時の判定の正しさは tests/core/flicker-checker.test.js で見る。
   使い方: node tests/scenarios/flicker-checker.js */
const { launch, report, splitErrors } = require('../lib/harness');

const PAGE = 'tools/flicker-checker/flicker-checker.html';

(async () => {
  const site = await launch([
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
  ]);
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      const { page, logs, context } = await site.open(PAGE, { locale, permissions: ['camera'] });
      await page.waitForFunction(() => window.I18n && I18n.isReady());
      await page.waitForTimeout(1500);
      const width = () => page.evaluate(() => cameraBtn.getBoundingClientRect().width);
      const level = await page.getAttribute('#verdict', 'data-level');
      if (level === 'idle') problems.push(`${locale}: 許可済みなのに計測が始まりません`);
      /* 偽のカメラは緑の地に図形が1つ動くだけで、縞は無い(映っている物を縞と誤らない) */ else if (
        level !== 'none'
      )
        problems.push(`${locale}: 縞の無い映像を「${level}」と判定した`);
      const offWidth = await width();
      const label = (await page.textContent('#cameraBtn')).trim();
      if (label !== (locale === 'ja-JP' ? 'カメラをオフ' : 'Turn off camera'))
        problems.push(`${locale}: ボタンが「${label}」`);
      if ((await page.textContent('#levelText')).trim() === '—')
        problems.push(`${locale}: 明るさが出ません`);

      await page.click('#cameraBtn');
      if (Math.abs((await width()) - offWidth) > 0.5)
        problems.push(`${locale}: カメラのボタンの幅が変わった`);
      if (!(await page.isHidden('#stripeView'))) problems.push(`${locale}: 止めても小窓が残る`);

      /* 検出していない時の校正は、案内だけ出して保存しない */
      await page.click('#setBtn');
      await page.click('#calibrateEastBtn');
      const note = (await page.textContent('#calibrateText')).trim();
      const want =
        locale === 'ja-JP'
          ? 'チラつきが検出されている時に押してください。'
          : 'Press this while flicker is being detected.';
      if (note !== want) problems.push(`${locale}: 校正の案内が「${note}」`);
      const saved = await page.evaluate(() => localStorage.getItem('flicker-checker-readout'));
      if (saved !== null) problems.push(`${locale}: 検出していないのに校正を保存した`);

      if (locale === 'en-US') {
        const summary = (await page.textContent('.help summary')).trim();
        if (summary !== 'What is flicker?')
          problems.push('英語: 説明の見出しが「' + summary + '」');
      }
      if (!logs.some((l) => /カメラを開始しました\(背面/.test(l)))
        problems.push(`${locale}: カメラの開始のログが無い`);
      if (!logs.some((l) => /カメラを停止しました/.test(l)))
        problems.push(`${locale}: カメラの停止のログが無い`);
      const { real } = splitErrors(logs);
      if (real.length) problems.push(`${locale}: エラー: ` + real.join(' / '));
      await context.close();
    }
  } finally {
    await site.close();
  }
  process.exit(report('チラつきチェッカー', problems) ? 0 : 1);
})();
