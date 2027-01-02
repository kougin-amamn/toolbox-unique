/* オルゴールの通し試験(docs/design/music-box.md の T-07・T-08)。音は、鳴らし始めた回数を数えて確かめる。
   使い方: node tests/scenarios/music-box.js */
const { launch, report, splitErrors } = require('../lib/harness');
const C = require('../../tools/music-box/music-box-core.js');
const sample = require('../../tools/music-box/music-box-cards.json')[0];

const PAGE = 'tools/music-box/music-box.html';

/* 歯の音(1秒より長い音)を鳴らし始めた回数を window.plucks に数える */
const countPlucks = () => {
  window.plucks = 0;
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    if (this.buffer && this.buffer.duration > 1) window.plucks++;
    return start.apply(this, args);
  };
};

/* スマホと同じく、指を離すまで音を使えなくする(試験のブラウザは、触れる前から使えてしまう) */
const lockSound = () => {
  let isReleased = false;
  addEventListener('pointerup', () => (isReleased = true), true);
  const Real = window.AudioContext;
  window.AudioContext = class extends Real {
    constructor(options) {
      super(options);
      super.suspend();
    }
    resume() {
      return isReleased ? super.resume() : Promise.reject(new Error('locked'));
    }
  };
};

/* 1ページぶんの操作をまとめた物 */
function handsOf(page) {
  const centerOf = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
  };
  const hands = {
    position: async () => Number(await page.getAttribute('#paper', 'data-position')),
    plucks: () => page.evaluate(() => window.plucks),
    card: () => page.getAttribute('#paper', 'data-card'),
    /* ハンドルのまわりの点(度。0 が右、90 が下) */
    crankPoint: async (degrees) => {
      const c = await centerOf('#crank');
      const angle = (degrees * Math.PI) / 180;
      return [c.x + Math.cos(angle) * c.width * 0.33, c.y + Math.sin(angle) * c.width * 0.33];
    },
    holdCrank: async (degrees) => {
      await page.mouse.move(...(await hands.crankPoint(degrees)));
      await page.mouse.down();
    },
    swing: async (from, to) => {
      const steps = Math.max(2, Math.round(Math.abs(to - from) / 15));
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(...(await hands.crankPoint(from + ((to - from) * i) / steps)));
        await page.waitForTimeout(40);
      }
      await page.waitForTimeout(60);
    },
    /* ハンドルを度数だけ回して離す。正が右回り */
    turn: async (degrees) => {
      await hands.holdCrank(0);
      await hands.swing(0, degrees);
      await page.mouse.up();
    },
    /* ます目のまん中の点。紙の左右には半列ずつの余白があり、下の端の 74px は櫛歯 */
    cellPoint: async (row, tooth) => {
      const box = await page.locator('#paper').boundingBox();
      const paperWidth = Math.min(box.width - 12, 560),
        pitch = paperWidth / (C.TEETH + 1);
      const position = await hands.position();
      return [
        box.x + (box.width - paperWidth) / 2 + (tooth + 1) * pitch,
        box.y + box.height - 74 - (row + 0.5 - position) * pitch,
      ];
    },
    tap: async (row, tooth) => {
      await page.mouse.click(...(await hands.cellPoint(row, tooth)));
      await page.waitForTimeout(150);
    },
    /* turn() の間に鳴った数 */
    plucksIn: async (action) => {
      const before = await hands.plucks();
      await action();
      return (await hands.plucks()) - before;
    },
    /* 音を使えるようにする(ハンドルを押して離すだけ。紙は動かない) */
    wake: async () => {
      await hands.turn(0);
      await page.waitForTimeout(300);
    },
  };
  return hands;
}
const near = (value, wanted) => Math.abs(value - wanted) <= 0.11;
const holesIn = (rows) => rows.join('').split('').filter(C.isHole).length;

async function checkCranking(site, locale, problems) {
  const { page, logs, context } = await site.open(PAGE, { locale, wait: 100, init: countPlucks });
  const hands = handsOf(page);
  const expect = (isGood, what) => isGood || problems.push(`${locale}: ${what}`);
  await page.waitForSelector('#paper[data-card]');

  expect((await hands.card()) === 'twinkle', 'R-09 初めに見本が入っていない');
  const shown = await page.evaluate(() =>
    [...document.querySelectorAll('main [id]')]
      .filter((el) => el.checkVisibility() && !el.closest('[aria-hidden], .live-text'))
      .map((el) => el.id)
      .join(' '),
  );
  expect(shown === 'paper crank guideText', `T-07 初めの画面にある物(${shown})`);

  await hands.wake();
  await hands.turn(360);
  expect(near(await hands.position(), 8), `R-03 1回転で8行進まない(${await hands.position()})`);
  const first = holesIn(sample.rows.slice(0, 8));
  expect((await hands.plucks()) === first, `R-03 鳴った数(${await hands.plucks()} / ${first})`);

  await hands.turn(-360);
  expect(near(await hands.position(), 0), 'R-04 逆に回しても戻らない');
  expect((await hands.plucks()) === first * 2, `R-04 逆で鳴った数(${await hands.plucks()})`);
  await hands.turn(-180);
  expect((await hands.position()) === 0, 'R-04 紙の端より前へ戻った');

  /* 回している途中で指が取り消された時 */
  await hands.holdCrank(0);
  await hands.swing(0, 90);
  const before = await hands.position();
  await page.evaluate(() =>
    document
      .getElementById('crank')
      .dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })),
  );
  await hands.swing(90, 200);
  expect((await hands.position()) === before, 'R-03 取り消した後も動く');
  await page.mouse.up();
  await hands.holdCrank(270);
  await hands.swing(270, 315);
  await page.mouse.up();
  expect(near(await hands.position(), before + 1), 'R-03 触れ直した時に飛ぶ');

  const errors = splitErrors(logs).real;
  if (errors.length) problems.push(`${locale}: エラー ${errors.join(' / ')}`);
  await context.close();
}

async function checkPunching(site, locale, problems) {
  const { page, logs, context } = await site.open(PAGE, { locale, wait: 100, init: countPlucks });
  const hands = handsOf(page);
  const expect = (isGood, what) => isGood || problems.push(`${locale}: ${what}`);
  await page.waitForSelector('#paper[data-card]');
  await hands.wake();
  const original = holesIn(sample.rows.slice(0, 8));
  const turnBoth = async () => {
    const count = await hands.plucksIn(() => hands.turn(360));
    await hands.turn(-360);
    return count;
  };

  /* 空いた所(5行目のレ)を押すと穴が開いて1回鳴り、もう一度押すとふさがる */
  expect((await hands.plucksIn(() => hands.tap(5, 1))) === 1, 'R-01 開けた時に1回鳴らない');
  expect((await turnBoth()) === original + 1, 'R-01 開けた穴が鳴らない');
  expect((await hands.plucksIn(() => hands.tap(5, 1))) === 0, 'R-02 ふさいだ時に鳴る');
  expect((await turnBoth()) === original, 'R-02 ふさいだ穴が鳴る');
  await hands.tap(5, 1);
  expect((await turnBoth()) === original + 1, 'R-02 テープの上から開けた穴が鳴らない');
  await hands.tap(5, 1);

  /* 紙を縦に動かす: 鳴らず、穴も開かない */
  const [x, y] = await hands.cellPoint(9, 1);
  const pitch = y - (await hands.cellPoint(10, 1))[1];
  const dragged = await hands.plucksIn(async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + pitch * 4, { steps: 8 });
    await page.waitForTimeout(150); // 止めてから離す(勢いを付けない)
    await page.mouse.up();
    await page.waitForTimeout(300);
  });
  expect(dragged === 0, 'R-06 紙を動かした時に鳴る');
  expect(near(await hands.position(), 4), `R-06 紙が指に付いてこない(${await hands.position()})`);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - pitch * 4, { steps: 8 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect((await turnBoth()) === original, 'R-06 紙を動かした時に穴が変わる');

  /* 長押し: 音の名前が出て、ずらした所に開く */
  await page.mouse.move(...(await hands.cellPoint(6, 1)));
  await page.mouse.down();
  await page.waitForTimeout(500);
  const names = locale === 'ja-JP' ? ['レ', 'ミ'] : ['D', 'E'];
  const lens = async () => (await page.textContent('#lensText')).trim();
  expect(await page.isVisible('#lensText'), 'R-07 長押しで拡大が出ない');
  expect((await lens()) === names[0], `R-07 音の名前(${await lens()})`);
  await page.mouse.move(...(await hands.cellPoint(6, 2)), { steps: 4 });
  await page.waitForTimeout(80);
  expect((await lens()) === names[1], `R-07 ずらした時の名前(${await lens()})`);
  expect((await hands.plucksIn(() => page.mouse.up())) === 1, 'R-07 離した所に開かない');
  expect(!(await page.isVisible('#lensText')), 'R-07 離しても拡大が残る');
  expect((await turnBoth()) === original + 1, 'R-07 開いた穴の数');

  /* ハンドルを持っている間に、別の指で紙に触れる */
  await hands.holdCrank(0);
  const held = await hands.position();
  const [fingerX, fingerY] = await hands.cellPoint(7, 1);
  await page.evaluate(
    ([clientX, clientY]) => {
      const touch = (type, dy) =>
        document.getElementById('paper').dispatchEvent(
          new PointerEvent(type, {
            pointerId: 9,
            pointerType: 'touch',
            bubbles: true,
            clientX,
            clientY: clientY + dy,
          }),
        );
      touch('pointerdown', 0);
      touch('pointerup', 0);
      touch('pointerdown', 0);
      touch('pointermove', 60);
      touch('pointerup', 60);
    },
    [fingerX, fingerY],
  );
  await page.waitForTimeout(200);
  await page.mouse.up();
  expect((await hands.position()) === held, 'R-06 回している間に別の指で紙が動く');
  expect((await turnBoth()) === original + 1, 'R-01 回している間に別の指で穴が開く');

  const errors = splitErrors(logs).real;
  if (errors.length) problems.push(`${locale}: エラー ${errors.join(' / ')}`);
  await context.close();
}

async function checkKeeping(site, locale, problems) {
  const { page, logs, context } = await site.open(PAGE, { locale, wait: 100, init: countPlucks });
  const hands = handsOf(page);
  const expect = (isGood, what) => isGood || problems.push(`${locale}: ${what}`);
  const savedOf = () => page.evaluate(() => JSON.parse(localStorage.getItem('music-box')));
  const ready = () => page.waitForSelector('#paper[data-card]');
  await ready();
  await hands.wake();

  /* 見本に穴を開けると、写しが自分のカードになる */
  await hands.tap(5, 1);
  await hands.tap(6, 1);
  await hands.tap(6, 1);
  const own = await hands.card();
  expect(own !== 'twinkle', 'R-08 見本がそのまま書き換わる');
  await page.click('#setBtn');
  await page.locator('#volumeRange').fill('40');
  await page.selectOption('#cardSelect', 'twinkle');
  await page.click('#settingsClose');
  const count = await hands.plucksIn(() => hands.turn(360));
  expect(count === holesIn(sample.rows.slice(0, 8)), `R-08 見本の穴が変わった(${count})`);
  await page.click('#setBtn');
  await page.selectOption('#cardSelect', own);
  await page.click('#settingsClose');

  /* 画面の向きを変えても、位置とカードは同じ */
  await hands.turn(360);
  const held = await hands.position();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(300);
  expect((await hands.position()) === held, 'R-08 向きを変えると位置が変わる');
  expect((await hands.card()) === own, 'R-08 向きを変えるとカードが変わる');
  await page.setViewportSize({ width: 390, height: 844 });

  /* 開き直すと、穴・テープ・カード・音量が残っている */
  await page.reload();
  await ready();
  expect((await hands.card()) === own, 'R-08 選んだカードが残らない');
  const kept = await savedOf();
  expect(kept.cards[0].rows[5][1] === '1', 'R-08 穴が残らない');
  expect(kept.cards[0].rows[6][1] === '2', 'R-08 テープが残らない');
  expect((await page.inputValue('#volumeRange')) === '40', 'R-08 音量が残らない');

  /* 捨てる: やめれば残り、確かめれば消える */
  await page.click('#setBtn');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.click('#deleteCardBtn');
  expect((await hands.card()) === own, 'R-08 やめたのに捨てられた');
  page.once('dialog', (dialog) => dialog.accept());
  await page.click('#deleteCardBtn');
  expect((await hands.card()) === 'twinkle', 'R-08 捨てた後に見本へ戻らない');
  expect(await page.isDisabled('#deleteCardBtn'), 'R-08 見本を捨てられる');

  /* 10枚まで。いっぱいの時に見本へ穴を開けても、見本は変わらず知らせが出る */
  for (let i = 0; i < 10; i++) await page.click('#newCardBtn');
  expect(await page.isDisabled('#newCardBtn'), 'R-08 11枚目を作れる');
  const names = (await savedOf()).cards.map((card) => card.name);
  expect(new Set(names).size === 10, `R-08 カードの名前が重なる(${names})`);
  await page.selectOption('#cardSelect', 'twinkle');
  await page.click('#settingsClose');
  await hands.tap(5, 1);
  expect((await hands.card()) === 'twinkle', 'R-08 いっぱいの時に写しができる');
  expect(await page.isVisible('#problemText'), 'R-11 いっぱいの知らせが無い');

  const errors = splitErrors(logs).real;
  if (errors.length) problems.push(`${locale}: エラー ${errors.join(' / ')}`);

  /* 壊れた保存データ: 元の文を取っておき、見本で始まって回せる */
  await page.evaluate(() => {
    window.addEventListener('pagehide', () => localStorage.setItem('music-box', '{"cards":'));
  });
  await page.reload();
  await ready();
  expect((await hands.card()) === 'twinkle', 'R-11 壊れた時に見本で始まらない');
  expect(await page.isVisible('#problemText'), 'R-11 壊れた知らせが無い');
  const broken = await page.evaluate(() => localStorage.getItem('music-box-broken'));
  expect(broken === '{"cards":', `R-11 元の文が残らない(${broken})`);
  await hands.turn(180);
  expect(near(await hands.position(), 4), 'R-11 壊れた時に回せない');
  await context.close();

  /* 保存できない時 */
  const full = await site.open(PAGE, {
    locale,
    wait: 100,
    init: () => {
      Storage.prototype.setItem = function () {
        throw new DOMException('full', 'QuotaExceededError');
      };
    },
  });
  await full.page.waitForSelector('#paper[data-card]');
  const fullHands = handsOf(full.page);
  await fullHands.tap(5, 1);
  await full.page.waitForTimeout(500);
  expect(await full.page.isVisible('#problemText'), 'R-11 保存できない知らせが無い');
  await fullHands.turn(180);
  expect(near(await fullHands.position(), 4), 'R-11 保存できない時に回せない');
  await full.context.close();
}

async function checkKeyboard(site, locale, problems) {
  const { page, logs, context } = await site.open(PAGE, { locale, wait: 100, init: countPlucks });
  const hands = handsOf(page);
  const expect = (isGood, what) => isGood || problems.push(`${locale}: ${what}`);
  await page.waitForSelector('#paper[data-card]');
  await page.waitForFunction(() => window.I18n && I18n.isReady());
  const live = async () => (await page.textContent('#liveText')).trim();
  const isJapanese = locale === 'ja-JP';
  const press = async (...keys) => {
    for (const key of keys) await page.keyboard.press(key);
    await page.waitForTimeout(200);
  };

  /* 紙: 選ぶ場所は1行目の低いドから始まる。上が先の行、右が高い音 */
  await page.focus('#paper');
  await press('ArrowUp', 'ArrowUp', 'ArrowRight');
  const opened = isJapanese ? '3行目 レ 穴を開けました' : 'Row 3, D: hole punched';
  const taped = isJapanese ? '3行目 レ テープでふさぎました' : 'Row 3, D: covered with tape';
  const plucked = await hands.plucksIn(() => press('Enter'));
  expect((await live()) === opened, `R-10 開けた知らせ(${await live()})`);
  expect(plucked === 1, 'R-10 キーで開けた時に鳴らない');
  await press('Enter');
  expect((await live()) === taped, `R-10 ふさいだ知らせ(${await live()})`);

  /* 見えない行を選ぶと、紙が付いてくる */
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(200);
  expect((await hands.position()) > 20, 'R-10 選んだ行が画面の外に出る');
  for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(200);
  expect((await hands.position()) === 0, 'R-10 紙が頭へ戻らない');

  /* ハンドル */
  await page.focus('#crank');
  const sounded = await hands.plucksIn(() => press('ArrowRight'));
  expect(sounded === holesIn(sample.rows.slice(0, 1)), `R-10 1行進めた時の音(${sounded})`);
  const row = () => page.getAttribute('#crank', 'aria-valuenow');
  expect((await row()) === '1', `R-10 行の番号(${await row()})`);
  await press('ArrowLeft');
  expect((await row()) === '0', 'R-10 キーで戻らない');

  const errors = splitErrors(logs).real;
  if (errors.length) problems.push(`${locale}: エラー ${errors.join(' / ')}`);
  await context.close();
}

/* 本物と同じ指の操作。音は、指を離すまで使えない */
async function checkTouching(site, problems) {
  const expect = (isGood, what) => isGood || problems.push(what);
  const openTouch = async () => {
    const opened = await site.open(PAGE, { wait: 100, init: countPlucks });
    await opened.context.addInitScript(lockSound);
    await opened.page.reload();
    await opened.page.waitForSelector('#paper[data-card]');
    const client = await opened.context.newCDPSession(opened.page);
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    const touch = (type, ...points) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ id, x, y })),
      });
    const hands = handsOf(opened.page);
    const crankBy = async (degrees) => {
      await touch('touchStart', await hands.crankPoint(0));
      for (let a = 15; a <= degrees; a += 15) {
        await touch('touchMove', await hands.crankPoint(a));
        await opened.page.waitForTimeout(40);
      }
      await opened.page.waitForTimeout(60);
      await touch('touchEnd');
      await opened.page.waitForTimeout(200);
    };
    return { ...opened, hands, touch, crankBy };
  };

  /* 音が使えるようになる前に回しても、指を離した後は鳴る */
  const first = await openTouch();
  await first.page.waitForTimeout(3000);
  await first.crankBy(360);
  const later = await first.hands.plucksIn(() => first.crankBy(360));
  expect(later >= 5, `R-03 初めて回した後に鳴らない(${later})`);
  await first.context.close();

  /* 開いて初めての操作が、紙のタップでも鳴る */
  const tapped = await openTouch();
  await tapped.touch('touchStart', await tapped.hands.cellPoint(5, 1));
  await tapped.touch('touchEnd');
  await tapped.page.waitForTimeout(500);
  expect((await tapped.hands.plucks()) === 1, 'R-01 開いて初めてのタップで鳴らない');

  /* タップのつもりで少しずれても、紙が飛んでいかない */
  const [x, y] = await tapped.hands.cellPoint(9, 3);
  await tapped.touch('touchStart', [x, y]);
  await tapped.touch('touchMove', [x, y + 5]);
  await tapped.touch('touchMove', [x, y + 22]);
  await tapped.touch('touchEnd');
  await tapped.page.waitForTimeout(1200);
  const slipped = await tapped.hands.position();
  expect(slipped < 2, `R-06 ずれたタップで紙が飛ぶ(${slipped})`);
  await tapped.context.close();

  /* 知らせが出ても、紙もハンドルも動かない。回しても知らせは残る */
  const broken = await site.open(PAGE, { wait: 100 });
  const placesOf = (page) =>
    page.evaluate(() => {
      const paper = document.getElementById('paper');
      const ratio = paper.height / paper.getBoundingClientRect().height / devicePixelRatio;
      return [
        document.getElementById('crank').getBoundingClientRect().top,
        ratio.toFixed(2),
      ].join();
    });
  await broken.page.waitForSelector('#paper[data-card]');
  const usual = await placesOf(broken.page);
  await broken.page.evaluate(() => localStorage.setItem('music-box', '{"cards":'));
  await broken.page.reload();
  await broken.page.waitForSelector('#paper[data-card]');
  await broken.page.waitForTimeout(200);
  expect((await placesOf(broken.page)) === usual, 'R-11 知らせで紙かハンドルが動く');
  await handsOf(broken.page).turn(90);
  await broken.page.waitForTimeout(600);
  expect(await broken.page.isVisible('#problemText'), 'R-11 回しただけで知らせが消える');
  await broken.page.click('#problemClose');
  expect(!(await broken.page.isVisible('#problemText')), 'R-11 知らせを閉じられない');
  await broken.context.close();

  /* 2つのタブで開いても、もう一方で作ったカードを消さない */
  const one = await site.open(PAGE, { wait: 300 });
  const other = await one.context.newPage();
  await other.goto(one.page.url());
  await other.waitForSelector('#paper[data-card]');
  await handsOf(other).tap(5, 1);
  await other.waitForTimeout(500);
  await handsOf(one.page).tap(5, 3);
  await one.page.waitForTimeout(500);
  const cards = await one.page.evaluate(() => JSON.parse(localStorage.getItem('music-box')).cards);
  expect(cards.length === 2, `R-08 別のタブのカードが消える(${cards.length}枚)`);
  await one.context.close();

  /* キーで選ぶ所は、今見えている紙から始まる */
  const keyed = await site.open(PAGE, { wait: 300 });
  await keyed.page.focus('#crank');
  for (let i = 0; i < 60; i++) await keyed.page.keyboard.press('ArrowRight');
  await keyed.page.waitForTimeout(200);
  await keyed.page.focus('#paper');
  await keyed.page.keyboard.press('ArrowUp');
  await keyed.page.waitForTimeout(200);
  const stayed = await handsOf(keyed.page).position();
  expect(near(stayed, 60), `R-10 キーを押すと紙が戻る(${stayed})`);
  await keyed.context.close();

  /* 音量を最大にして5つ同時に鳴らしても、音割れしない */
  const loud = await site.open(PAGE, {
    wait: 100,
    init: () => {
      const row = '101010100010000';
      const rows = Array.from({ length: 128 }, (_, i) => (i === 0 ? row : '0'.repeat(15)));
      const card = { id: 'card-1', name: 'カード 1', rows };
      const save = { version: 1, cards: [card], current: 'card-1', volume: 100, guide: 2 };
      localStorage.setItem('music-box', JSON.stringify(save));
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (target, ...rest) {
        if (target instanceof AudioDestinationNode) {
          window.meter = this.context.createAnalyser();
          window.meter.fftSize = 32768;
          connect.call(this, window.meter);
        }
        return connect.call(this, target, ...rest);
      };
    },
  });
  await loud.page.waitForSelector('#paper[data-card]');
  await handsOf(loud.page).wake();
  await loud.page.focus('#crank');
  await loud.page.keyboard.press('ArrowRight');
  await loud.page.waitForTimeout(450);
  const peak = await loud.page.evaluate(() => {
    const wave = new Float32Array(window.meter.fftSize);
    window.meter.getFloatTimeDomainData(wave);
    return wave.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  });
  expect(peak > 0.2 && peak <= 1, `R-03 音の大きさの山(${peak.toFixed(2)})`);
  await loud.context.close();
}

(async () => {
  const site = await launch();
  const problems = [];
  try {
    for (const locale of ['ja-JP', 'en-US']) {
      await checkCranking(site, locale, problems);
      await checkPunching(site, locale, problems);
      await checkKeeping(site, locale, problems);
      await checkKeyboard(site, locale, problems);
    }
    await checkTouching(site, problems);
  } finally {
    await site.close();
  }
  process.exitCode = report('music-box', problems) ? 0 : 1;
})();
