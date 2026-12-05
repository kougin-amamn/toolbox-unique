/* ビート解析の通し試験(docs/design/beat-analyzer.md の T-05)。試しの音を Worker で解析し、拍・BPM・
   再生に合わせた表示・一覧・前の結果の利用・Worker が無い時の画面の側での解析・短すぎる音・拍の無い音・
   壊れたファイルの案内・外へ通信しないことを、日本語と英語で確かめる。使い方: node tests/scenarios/beat-analyzer.js */
const { launch, report, splitErrors } = require('../lib/harness');
const C = require('../../tools/beat-analyzer/beat-analyzer-core');

const PAGE = 'tools/beat-analyzer/beat-analyzer.html';

function wavFile(name, samples) {
  return { name, mimeType: 'audio/wav', buffer: Buffer.from(C.wavOf(samples, 44100)) };
}

async function waitResult(page) {
  await page.waitForFunction(
    () =>
      !document.getElementById('resultScreen').hidden ||
      document.getElementById('startStatus').textContent.trim(),
    null,
    { timeout: 20000 },
  );
}

(async () => {
  const site = await launch(['--autoplay-policy=no-user-gesture-required']);
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      const { page, logs, context } = await site.open(PAGE, { locale });
      const outside = [];
      page.on('request', (r) => {
        if (!r.url().startsWith(site.base) && !/^(blob|data):/.test(r.url())) outside.push(r.url());
      });
      await page.click('#sampleBtn');
      await waitResult(page);
      if (await page.isHidden('#resultScreen')) {
        problems.push(`${locale}: 結果が出ない: ${await page.textContent('#startStatus')}`);
        await context.close();
        continue;
      }
      const bpm = parseFloat(await page.textContent('#bpmText'));
      if (Math.abs(bpm - 120) > 1) problems.push(`${locale}: BPM が ${bpm}`);
      const rows = await page.$$eval('#beatRows tr', (r) =>
        r.map((tr) => tr.children[1].textContent),
      );
      if (rows.length !== 39) problems.push(`${locale}: 拍の行が ${rows.length}`);
      else if (rows[10] !== C.timeTextOf(5.5).replace(/\d$/, '') + rows[10].slice(-1))
        problems.push(`${locale}: 11 拍目の時刻が ${rows[10]}`);
      if (!/\((Worker)\)|(Worker)/.test(await page.textContent('#timingsText')))
        problems.push(
          `${locale}: Worker で解析していない: ${await page.textContent('#timingsText')}`,
        );

      /* 位置を移すと、直前の拍と光が合う */
      await page.evaluate(() => (document.getElementById('player').currentTime = 5.26));
      await page.waitForTimeout(400);
      const beatText = (await page.textContent('#beatText')).trim();
      const expected = locale === 'ja-JP' ? '10 拍目' : 'Beat 10';
      if (beatText !== expected) problems.push(`${locale}: 拍の表示が「${beatText}」`);
      if ((await page.$$('#beatRows tr.now')).length !== 1)
        problems.push(`${locale}: 一覧の今の行が無い`);

      /* 再生すると光が動く */
      await page.evaluate(() => document.getElementById('player').play());
      const scales = [];
      for (let i = 0; i < 6; i++) {
        await page.waitForTimeout(90);
        scales.push(await page.$eval('#pulseDot', (d) => d.style.transform));
      }
      await page.evaluate(() => document.getElementById('player').pause());
      if (new Set(scales).size < 2) problems.push(`${locale}: 再生しても光が動かない`);

      /* 全体の帯を押すと移る */
      const box = await page.locator('#overviewCanvas').boundingBox();
      await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
      await page.waitForTimeout(200);
      const at = await page.evaluate(() => document.getElementById('player').currentTime);
      if (Math.abs(at - 15) > 0.5) problems.push(`${locale}: 帯を押した位置へ移らない(${at})`);

      if (await page.isHidden('#drumsText')) problems.push(`${locale}: 打楽器を優先した説明が無い`);
      /* 刻みを倍・半分にできる */
      const rowCount = () => page.$$eval('#beatRows tr', (r) => r.length);
      await page.click('#doubleBtn');
      const doubled = parseFloat(await page.textContent('#bpmText'));
      if (Math.abs(doubled - 240) > 2 || (await rowCount()) !== 77)
        problems.push(`${locale}: 倍にした時が ${doubled} BPM / ${await rowCount()} 拍`);
      if (!(await page.isDisabled('#doubleBtn')))
        problems.push(`${locale}: 倍のまま、さらに倍にできる`);
      await page.click('#halveBtn');
      await page.click('#halveBtn');
      const halved = parseFloat(await page.textContent('#bpmText'));
      if (Math.abs(halved - 60) > 1 || (await rowCount()) !== 20)
        problems.push(`${locale}: 半分にした時が ${halved} BPM / ${await rowCount()} 拍`);

      /* 2回目は前の結果を使い、刻みも覚えている */
      await page.click('#otherBtn');
      await page.click('#sampleBtn');
      await waitResult(page);
      if (await page.isHidden('#cachedText')) problems.push(`${locale}: 前の結果を使っていない`);
      if ((await rowCount()) !== 20)
        problems.push(`${locale}: 刻みを覚えていない(${await rowCount()} 拍)`);
      /* 解析し直すと、前の結果を使わない */
      await page.click('#reanalyzeBtn');
      await waitResult(page);
      await page.waitForTimeout(200);
      if (!(await page.isHidden('#cachedText'))) problems.push(`${locale}: 解析し直しても前の結果`);

      /* 保存の使い方: 結果は 1 件(同じ音源は上書き)、使用量と上限が出る */
      await page.click('#otherBtn');
      await page.click('#storagePanel summary');
      await page.waitForFunction(() => document.getElementById('storageQuota').textContent !== '—');
      const storage = await page.$$eval('#storagePanel dd', (d) =>
        d.map((e) => e.textContent.trim()),
      );
      if (!/^1 (件・約|items, about) \d+(\.\d)? (B|KB)$/.test(storage[0]))
        problems.push(`${locale}: 保存した結果が「${storage[0]}」`);
      if (!/^\d+(\.\d)? (B|KB|MB)$/.test(storage[1]) || !/^\d+(\.\d)? (MB|GB|TB)$/.test(storage[2]))
        problems.push(`${locale}: 使用量と上限が「${storage[1]} / ${storage[2]}」`);
      if (!((await page.$eval('#storageBar', (b) => b.value)) > 0))
        problems.push(`${locale}: 使用量の棒が 0`);

      /* 短すぎる音と壊れたファイル */
      const short = C.clickTrackOf(120, 2, 44100);
      await page.setInputFiles('#fileInput', wavFile('short.wav', short.samples));
      await waitResult(page);
      const shortText = await page.textContent('#startStatus');
      if (!/短すぎ|Too short/.test(shortText))
        problems.push(`${locale}: 短い音の案内が「${shortText}」`);
      await page.setInputFiles('#fileInput', {
        name: 'broken.mp3',
        mimeType: 'audio/mpeg',
        buffer: Buffer.from('これは音ではありません'),
      });
      await page.waitForFunction(
        (before) => {
          const text = document.getElementById('startStatus').textContent;
          return text && text !== before;
        },
        shortText,
        { timeout: 10000 },
      );
      const broken = await page.textContent('#startStatus');
      if (!/壊れて|damaged/.test(broken))
        problems.push(`${locale}: 壊れたファイルの案内が「${broken}」`);

      /* 続く正弦波には拍が無い */
      const tone = new Float32Array(10 * 44100).map(
        (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / 44100),
      );
      await page.setInputFiles('#fileInput', wavFile('tone.wav', tone));
      await page.waitForFunction(
        (before) => {
          const text = document.getElementById('startStatus').textContent;
          return text && text !== before;
        },
        broken,
        { timeout: 10000 },
      );
      const toneText = await page.textContent('#startStatus');
      if (!/拍を見つけられ|No beats/.test(toneText))
        problems.push(`${locale}: 拍の無い音の案内が「${toneText}」`);

      if (outside.length) problems.push(`${locale}: 外への通信がある: ${outside.join(' ')}`);
      if (
        !logs.some((l) =>
          /解析を終えました\(BPM 12\d\.\d \/ 拍 39 \/ ドラム優先 .*\/ Worker\)/.test(l),
        )
      )
        problems.push(`${locale}: 解析のログが無い`);
      if (!logs.some((l) => /前に解析した結果を使いました/.test(l)))
        problems.push(`${locale}: 前の結果のログが無い`);
      if (logs.some((l) => /sample\.wav|short\.wav|broken\.mp3|tone\.wav/.test(l)))
        problems.push(`${locale}: ログにファイル名`);
      const { real } = splitErrors(logs);
      if (real.length) problems.push(`${locale}: エラー: ` + real.join(' / '));
      await context.close();
    }

    /* Worker が使えない時は、画面の側で解析する */
    {
      const { page, logs, context } = await site.open(PAGE);
      await page.addInitScript(() => {
        window.Worker = undefined;
      });
      await page.reload();
      await page.waitForTimeout(300);
      await page.click('#sampleBtn');
      await waitResult(page);
      const timings = await page.textContent('#timingsText');
      if (!/画面の側/.test(timings))
        problems.push(
          `画面の側で解析していない: ${timings} ${await page.textContent('#startStatus')}`,
        );
      if (!logs.some((l) => /^warning .*画面の側で解析します/.test(l)))
        problems.push('画面の側に切り替えた警告が無い');
      const { real } = splitErrors(logs);
      if (real.length) problems.push('画面の側: エラー: ' + real.join(' / '));
      await context.close();
    }
  } finally {
    await site.close();
  }
  process.exit(report('ビート解析', problems) ? 0 : 1);
})();
