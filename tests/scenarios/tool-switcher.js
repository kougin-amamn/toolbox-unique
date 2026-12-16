/* ほかの道具への切り替えの通し試験(docs/design/tool-switcher.md の T-01)。ヘッダのボタンで一覧が開き、
   今の道具に印があり、押すとほかの道具へ移る。Escape と外側で閉じる。英語の名前。使い方: node tests/scenarios/tool-switcher.js */
const fs = require('fs');
const path = require('path');
const { launch, report, splitErrors } = require('../lib/harness');

const tools = JSON.parse(fs.readFileSync(path.join(__dirname, '../../index-data.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../../lang/en.json'), 'utf8'));

(async () => {
  const site = await launch();
  const problems = [];
  try {
    const { page, logs, context } = await site.open('tools/beat-analyzer/beat-analyzer.html');
    /* ツールのページはヘッダを隠しているので、つまみで出す */
    await page.click('.bar-handle');
    await page.waitForTimeout(400);
    const ids = await page.$$eval('.site-bar button', (b) => b.map((x) => x.id).join(' '));
    if (!/toolsBtn infoBtn themeBtn dbgBtn$/.test(ids))
      problems.push(`ヘッダのボタンの並びが ${ids}`);
    await page.click('#toolsBtn');
    await page.waitForSelector('#toolsMenu .tools-item');
    const items = await page.$$eval('#toolsMenu .tools-item', (e) =>
      e.map((x) => ({
        tag: x.tagName,
        current: x.getAttribute('aria-current'),
        text: x.textContent,
        href: x.getAttribute('href'),
      })),
    );
    if (items.length !== tools.length)
      problems.push(`道具の数が ${items.length}(一覧は ${tools.length})`);
    const current = items.filter((i) => i.current === 'page');
    if (current.length !== 1 || current[0].tag !== 'SPAN' || !/ビート解析/.test(current[0].text))
      problems.push(`今の道具の印: ${JSON.stringify(current)}`);
    if ((await page.getAttribute('#toolsBtn', 'aria-expanded')) !== 'true')
      problems.push('開いた印が無い');
    if ((await page.evaluate(() => document.activeElement.className)) !== 'tools-item')
      problems.push('開いた時に最初の道具へ移らない');
    const broken = await page.$$eval(
      '#toolsMenu img',
      (imgs) => imgs.filter((i) => !i.complete || !i.naturalWidth).length,
    );
    if (broken) problems.push(`読めないアイコンが ${broken}`);

    await page.keyboard.press('Escape');
    if (!(await page.isHidden('#toolsMenu'))) problems.push('Escape で閉じない');
    if ((await page.evaluate(() => document.activeElement.className)) !== 'bar-handle')
      problems.push('閉じた後(ヘッダも隠れる)、つまみに戻らない');
    await page.click('.bar-handle');
    await page.waitForTimeout(400);
    await page.click('#toolsBtn');
    await page.mouse.click(5, 600);
    if (!(await page.isHidden('#toolsMenu'))) problems.push('外側で閉じない');

    /* ほかの道具へ移る(外側を押すとヘッダも隠れるので、つまみから) */
    await page.click('.bar-handle');
    await page.waitForTimeout(400);
    await page.click('#toolsBtn');
    await page.waitForSelector('#toolsMenu:not([hidden])');
    await Promise.all([page.waitForNavigation(), page.click('#toolsMenu a.tools-item >> nth=0')]);
    const first = tools.find((t) => t.slug !== 'beat-analyzer').slug;
    if (!page.url().includes(`/tools/${first}/${first}.html`))
      problems.push(`移った先が ${page.url()}`);
    if (!logs.some((l) => /道具の切り替え 1/.test(l))) problems.push('押したログが無い');

    /* 一覧へのリンク */
    const all = await page.getAttribute('#toolsMenu .tools-all', 'href');
    if (!/\/index\.html$/.test(all)) problems.push(`一覧へのリンクが ${all}`);
    const { real } = splitErrors(logs);
    if (real.length) problems.push('エラー: ' + real.join(' / '));
    await context.close();

    /* 英語では英語の名前 */
    const english = await site.open('tools/deform-studio/deform-studio.html', { locale: 'en-US' });
    await english.page.waitForTimeout(500);
    await english.page.click('.bar-handle');
    await english.page.waitForTimeout(400);
    await english.page.click('#toolsBtn');
    await english.page.waitForSelector('#toolsMenu .tools-item');
    const names = await english.page.$$eval('#toolsMenu .tools-item', (e) =>
      e.map((x) => x.textContent.trim()),
    );
    const expected = tools.map((t) => en.tools[t.slug].title);
    if (names.join('|') !== expected.join('|')) problems.push(`英語の名前が ${names.join('|')}`);
    const title = (await english.page.textContent('#toolsMenu .header-menu-title')).trim();
    if (title !== en.site.otherTools) problems.push(`英語の見出しが ${title}`);
    await english.context.close();
  } finally {
    await site.close();
  }
  process.exit(report('ほかの道具への切り替え', problems) ? 0 : 1);
})();
