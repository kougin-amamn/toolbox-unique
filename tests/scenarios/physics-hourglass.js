/* 砂時計の通し試験(docs/design/physics-hourglass.md の T-04〜T-06・T-10・T-11)。初めの画面に時間とボタンだけがある・ひっくり返す・
   タップとドラッグの違い・時間を止める・色・細かさ・傾き・設定を覚える・WebGL2 が無い時の案内・端末を逆さにした時を、日本語と英語で確かめる。
   使い方: node tests/scenarios/physics-hourglass.js */
const { launch, report, splitErrors } = require('../lib/harness');

const PAGE = 'tools/physics-hourglass/physics-hourglass.html';
const GL = ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'];

/* 画面の砂時計の所を撮り、画像の中身で変わったかを見る */
const pictureOf = async (page) =>
  (await page.screenshot({ clip: { x: 40, y: 60, width: 310, height: 620 } })).toString('base64');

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
      const secondsOf = async () => {
        const [m, sec] = (await text('timeText')).split(':');
        return +m * 60 + +sec;
      };
      await page.waitForFunction(() => document.getElementById('levelText').textContent, null, {
        timeout: 20000,
      });
      await page.waitForTimeout(500);

      /* T-10 初めの画面には、砂時計・時間・ひっくり返すボタンだけがある */
      const shown = await page.evaluate(() =>
        [...document.querySelectorAll('main button, main input, main select, main p')]
          .filter((el) => !el.hidden)
          .map((el) => el.id)
          .join(' '),
      );
      if (shown !== 'timeText flipBtn')
        problems.push(`${locale}: T-10 初めの画面にある物(${shown})`);

      const first = await pictureOf(page);
      await page.waitForTimeout(1300);
      if ((await secondsOf()) !== 0) problems.push(`${locale}: T-04 返す前に時間が進む`);
      await page.click('#flipBtn');
      await page.waitForFunction(
        () => document.getElementById('timeText').textContent > '00:02',
        null,
        {
          timeout: 60000,
        },
      );
      if ((await pictureOf(page)) === first) problems.push(`${locale}: T-04 絵が変わらない`);

      /* なぞるだけではひっくり返らず、押すとひっくり返って時間が戻る */
      await page.mouse.move(195, 300);
      await page.mouse.down();
      await page.mouse.move(260, 310, { steps: 5 });
      await page.mouse.up();
      if ((await secondsOf()) < 2) problems.push(`${locale}: T-04 なぞっただけで時間が戻った`);
      await page.mouse.click(195, 300);
      await page.waitForTimeout(200);
      if ((await secondsOf()) !== 0) problems.push(`${locale}: T-04 押しても時間が戻らない`);
      await page.waitForFunction(
        () => document.getElementById('timeText').textContent > '00:01',
        null,
        {
          timeout: 60000,
        },
      );

      await page.click('#setBtn');
      await page.click('#pauseBtn');
      await expect('pauseBtn', /^(再開|Resume)$/, 'T-04 止めた時のボタン');
      const stopped = await secondsOf();
      await page.waitForTimeout(1300);
      if ((await secondsOf()) !== stopped) problems.push(`${locale}: T-04 止めても時間が進む`);
      await page.click('#pauseBtn');
      await expect('pauseBtn', /^(時間を止める|Stop time)$/, 'T-04 再開した時のボタン');
      await page.click('#shakeBtn');
      await page.click('[data-color="#d5a363"]');
      await page.locator('#tiltSideRange').fill('10');
      await expect('tiltSideText', /^10°$/, 'T-05 傾きの表示');
      await page.selectOption('#levelSelect', 'coarse');
      await page.waitForFunction(
        () => /2,200/.test(document.getElementById('levelText').textContent),
        null,
        {
          timeout: 20000,
        },
      );
      await expect('timeText', /^00:00$/, 'T-05 細かさを変えると初めに戻る');
      await page.reload();
      await page.waitForFunction(
        () => /2,200/.test(document.getElementById('levelText').textContent),
        null,
        {
          timeout: 20000,
        },
      );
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

    /* T-11 スマホのふりをして、端末の向きのデータを流す。逆さで落ち始め、横で時間が止まり、砂時計は人から見て正しい向きになる */
    const phone = await site.open('index.html');
    await phone.page.addInitScript(() => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) =>
        query === '(pointer: coarse)' ? { matches: true } : original(query);
      window.testBeta = 70;
      window.testGamma = 0;
      setInterval(
        () =>
          dispatchEvent(
            new DeviceOrientationEvent('deviceorientation', {
              alpha: 0,
              beta: window.testBeta,
              gamma: window.testGamma,
            }),
          ),
        20,
      );
    });
    await phone.page.goto(site.base + '/' + PAGE);
    const hold = (beta, gamma) =>
      phone.page.evaluate(
        ([b, g]) => ([window.testBeta, window.testGamma] = [b, g]),
        [beta, gamma],
      );
    const phoneNow = () =>
      phone.page.evaluate(() => ({
        time: document.getElementById('timeText').textContent,
        turn: document.querySelector('.content').style.getPropertyValue('--turn'),
        isButtonHidden: document.getElementById('flipBtn').hidden,
        isGuideHidden: document.getElementById('guideText').hidden,
      }));
    await phone.page.waitForTimeout(3000);
    let now = await phoneNow();
    if (!now.isButtonHidden || now.isGuideHidden || now.time !== '00:00')
      problems.push('T-11 センサーの画面にならない ' + JSON.stringify(now));
    await hold(-70, 0);
    await phone.page.waitForFunction(
      () => document.getElementById('timeText').textContent > '00:01',
      null,
      { timeout: 30000 },
    );
    now = await phoneNow();
    if (now.turn !== '180deg') problems.push('T-11 逆さにしても画面が回らない ' + now.turn);
    await hold(0, 90);
    await phone.page.waitForTimeout(500);
    const lying = (await phoneNow()).time;
    await phone.page.waitForTimeout(2200);
    if ((await phoneNow()).time !== lying) problems.push('T-11 横に寝かせても時間が進む');
    await hold(70, 0);
    await phone.page.waitForTimeout(1500);
    now = await phoneNow();
    if (now.turn !== '0deg') problems.push('T-11 戻しても画面が戻らない ' + now.turn);
    problems.push(...splitErrors(phone.logs).real);
  } finally {
    await site.close();
  }
  process.exitCode = report('砂時計(ja / en)', problems) ? 0 : 1;
})();
