---
type: Plan
title: オルゴールの実装計画
description: オルゴールを作る手順(7つの作業と、その試験)
tags: [ツール, 音]
status: draft
resource: tools/music-box/
---

# オルゴール Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 紙のカードに穴を開け、ハンドルを指で回して鳴らす15音のオルゴールを作る。

**Architecture:** 画面に頼らない計算(穴・通過・角度・波形)を `MusicBoxCore` に分け、Node で試す。画面は平面の canvas 1枚で、紙の位置(行。小数)を1つだけ持ち、ハンドルも紙の移動もこれを動かす。音は歯ごとに作った波形を、穴が通った時刻に予約して鳴らす。

**Tech Stack:** 素の JavaScript・Canvas 2D・Web Audio。試験は Node の `assert` と Playwright。

**Spec:** [オルゴール 設計書](./music-box.md)

## Global Constraints

- 外部のライブラリ・画像・録音・外との通信を使わない。ビルドもしない。
- 名前は「オルゴール」、英名は「Music Box」、slug は `music-box`。
- 色・文字・名前は `docs/ui.md` と `docs/naming.md` に従い、整形は Prettier。
- データは `.json` に置く(`tools/music-box/music-box-cards.json`)。
- 15音(C5〜C7 の幹音)、128行、8行で1回転、同じ歯は 0.12 秒以内に続けて鳴らない、自分のカードは10枚まで。
- 画面の文はすべて `lang/en.json` の `tools.music-box.text` に英訳を足す。ログは日本語のまま。
- 作業は `music-box` ブランチで行う。`main` への push は公開になるので、利用者の確認の後。

## Review Focus

- ハンドルを回している途中で指が画面の外に出る・着信で切れる(`pointercancel`): 紙が止まり、次に触れた所から続けられる → Task 3
- ハンドルを回しながら、別の指で紙に触れる: 紙の位置が飛ばず、回す操作が優先される → Task 4
- とても速く回して、1コマで何行も進む: 穴を飛ばさず、重ねても鳴らさない → Task 1
- 画面の向きを変える: 紙の位置・穴・選んだカードが変わらない → Task 5
- 壊れた保存データ・古い形のデータで開く: 元のデータを残して見本で始まり、そう知らせる → Task 5

## ファイル

| ファイル | 作る作業 |
| --- | --- |
| `tools/music-box/music-box-core.js`・`tests/core/music-box.test.js` | 1・2 |
| `tools/music-box/music-box-cards.json` | 3 |
| `tools/music-box/music-box.html`・`.css`・`.js`・`tests/scenarios/music-box.js` | 3〜6 |
| `app-icon-music-box.svg`・`index-data.json`・`lang/*.json`・`tests/README.md` | 3(ひな形と登録)・7 |

---

### Task 1: カードと通過の計算

**Files:** Create `tools/music-box/music-box-core.js`, Test `tests/core/music-box.test.js`

**Interfaces — Produces:**
- `MusicBoxCore`(`window` と `module.exports`。`physics-hourglass-core.js` と同じ出し方)
- `ROWS = 128`, `TEETH = 15`, `ROWS_PER_TURN = 8`, `PLUCK_GAP = 0.12`
- `createCard(id, name) → { id, name, rows: string[] }`(全部 `0`)
- `toggleCell(card, row, tooth) → card`
- `crossingsOf(card, from, to) → { row, tooth, ratio }[]`
- `canPluck(lastTime, time) → boolean`(`lastTime` が `null` なら `true`)
- `turnOf(before, after) → number`(度)
- `parseCard(value) → card | null`

- [ ] **Step 1: 失敗する試験を書く**

```js
const a = require('assert');
const C = require('../../tools/music-box/music-box-core.js');
const at = (card, row, tooth) => card.rows[row][tooth];

/* T-01 */
const empty = C.createCard('a', 'A');
const one = C.toggleCell(empty, 3, 2);
a.equal(at(empty, 3, 2), '0', 'T-01 元のカードを変えない');
let card = one;
const seen = [1, 2, 3].map(() => {
  const now = at(card, 3, 2);
  card = C.toggleCell(card, 3, 2);
  return now;
});
a.deepEqual(seen.concat(at(card, 3, 2)), ['1', '2', '3', '2'], 'T-01 穴→テープ→開け直し→テープ');

/* T-02 */
const tune = [[0, 1], [2, 5], [2, 9], [7, 3]].reduce((c, [r, t]) => C.toggleCell(c, r, t), empty);
const names = (list) => list.map((x) => x.row + ':' + x.tooth).join(' ');
a.equal(names(C.crossingsOf(tune, -1, 8)), '0:1 2:5 2:9 7:3', 'T-02 一度に進めても飛ばさない');
let steps = [];
for (let i = -10; i < 80; i++) steps = steps.concat(C.crossingsOf(tune, i / 10, (i + 1) / 10));
a.equal(names(steps), '0:1 2:5 2:9 7:3', 'T-02 分けても1回ずつ');
a.equal(names(C.crossingsOf(tune, 8, -1)), '7:3 2:5 2:9 0:1', 'T-02 逆回し');
a.equal(C.crossingsOf(tune, 2, 2).length, 0, 'T-02 止まっていれば鳴らない');
a.equal(C.crossingsOf(tune, 1, 3)[0].ratio, 0.5, 'T-02 通った所');
a.equal(C.crossingsOf(C.toggleCell(one, 3, 2), 0, 8).length, 0, 'T-02 テープは鳴らない');

/* T-03・T-04 */
a.equal(C.turnOf(350, 10), 20, 'T-03 右回りの境目');
a.equal(C.turnOf(10, 350), -20, 'T-03 左回りの境目');
a.equal(C.canPluck(1, 1.1), false, 'T-04 0.12 秒より前');
a.equal(C.canPluck(1, 1.13), true, 'T-04 0.12 秒より後');
a.equal(C.canPluck(null, 0), true, 'T-04 初めて');

/* T-05 */
a.deepEqual(C.parseCard(JSON.parse(JSON.stringify(tune))), tune, 'T-05 保存して戻す');
for (const bad of [null, 1, {}, { ...tune, rows: tune.rows.slice(1) }, { ...tune, rows: tune.rows.map(() => '9') }])
  a.equal(C.parseCard(bad), null, 'T-05 形が違う');
```

- [ ] **Step 2:** `node tests/core.js music-box` → `NG`(モジュールが無い)
- [ ] **Step 3:** 上の関数を作る。通過は「始点を含めず終点を含める」。逆では行だけ逆順にし、同じ行の中は歯の番号順。
- [ ] **Step 4:** `node tests/core.js music-box` → `OK music-box.test.js`
- [ ] **Step 5:** commit「オルゴール: カードと通過の計算」

### Task 2: 歯の音

**Files:** Modify `music-box-core.js`, `tests/core/music-box.test.js`

**Interfaces — Produces:** `frequencyOf(tooth) → number`(Hz)、`toneOf(tooth, sampleRate) → Float32Array`

- [ ] **Step 1: 失敗する試験を書く**

```js
/* T-06 */
a.ok(Math.abs(C.frequencyOf(0) - 523.25) < 2, 'T-06 低い端は C5');
a.ok(Math.abs(C.frequencyOf(14) - 2093) < 8, 'T-06 高い端は C7');
for (let tooth = 0; tooth < C.TEETH; tooth++) {
  const tone = C.toneOf(tooth, 48000);
  const peak = tone.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  a.ok(peak > 0.1 && peak <= 1, `T-06 ${tooth}: 大きさ`);
  a.equal(tone[0], 0, `T-06 ${tooth}: 0 から始まる`);
  a.ok(tone.slice(-480).every((v) => Math.abs(v) < 0.002), `T-06 ${tooth}: 終わりが静か`);
  a.deepEqual(C.toneOf(tooth, 48000), tone, `T-06 ${tooth}: いつも同じ音`);
}
```

- [ ] **Step 2:** 実行して `NG` を確かめる
- [ ] **Step 3:** 基音・6.27 倍・17.55 倍の減衰する正弦波を足す。標本化周波数の半分を超える倍音は入れない。歯ごとのずれ(音程 ±3 セント以内)は歯の番号から決め、乱数を使わない。
- [ ] **Step 4:** 実行して `OK` を確かめる
- [ ] **Step 5:** commit「オルゴール: 歯の音」

### Task 3: 見本を回して鳴らす

**Files:** `node scripts/new-tool.js music-box オルゴール "Music Box"` でひな形(設計書は既にあるのでそのまま残る)。Create `music-box-cards.json`, `tests/scenarios/music-box.js`。Modify `index-data.json`(`{"cat": "odd", "slug": "music-box", "tags": []}` を最後に)、`lang/ja.json`・`lang/en.json`(題と説明)

**Interfaces:**
- Consumes: Task 1・2 の全部、`ToolKit.addCleanup`
- Produces(`music-box.js` の中): `state = { card, position }`、`movePaper(rows, isSounding)`、`draw()`。要素 `#paper`(canvas)・`#crank`(`role="slider"`)・`#guideText`・`#rewindBtn`・`#problemText`。`#paper` の `data-position`(小数1桁)・`data-card`(選んでいるカードの id)を試験が読む

- [ ] **Step 1:** 見本を作る。「きらきら星」、id は `twinkle`、主旋律は歯 7〜12、伴奏は歯 0〜6、四分音符は2行。`tests/core` に「`parseCard` を通り、穴が 42 個以上ある」(T-05)を足して `OK` にする
- [ ] **Step 2:** 失敗する通し試験を書く。`AudioBufferSourceNode.prototype.start` を包んで鳴った数を数え、日本語と英語で確かめる:
  - 開いた直後に `data-card` が `twinkle`、画面にあるのは `paper crank guideText` だけ(T-07・R-09)
  - ハンドルを右に1回転 → `data-position` が 8.0、鳴った数が見本の最初の8行の穴の数と同じ(R-03)
  - 左に1回転 → 0.0 に戻り、また鳴る(R-04)。さらに左へ回しても 0.0 のまま
  - 回している途中で `pointercancel` → 位置が止まり、別の角度で触れ直しても飛ばない
  - エラーのログが無い
- [ ] **Step 3:** 実行して `NG` を確かめる
- [ ] **Step 4:** 紙・櫛歯・箱・ハンドルを描き、回す操作と音をつなぐ。鳴らす時刻は「1コマ前からの経過 × `ratio`」を今の音の時刻に足した所。動いている間だけ描く。音が使えない時は「一度画面をタップすると音が出ます」を `#guideText` に出す。紙の終わりで `#rewindBtn`(紙を頭に戻す)を出す
- [ ] **Step 5:** `node tests/scenarios/music-box.js` と `node tests/smoke.js tools/music-box` が `OK`
- [ ] **Step 6:** 縦 390×844・横 844×390・幅 1280 を撮り、重なりと切れが無いか見る
- [ ] **Step 7:** commit「オルゴール: 見本を回して鳴らす」

### Task 4: 穴を開ける・ふさぐ・紙を送る

**Files:** Modify `music-box.js`・`.css`・`tests/scenarios/music-box.js`

**Interfaces:** Consumes `state`・`movePaper`・`toggleCell`。Produces `cellAt(x, y) → { row, tooth } | null`、`punch(row, tooth)`

- [ ] **Step 1:** 失敗する通し試験を書く:
  - 空いた所をタップ → 音が1回鳴り、そこを回すと鳴る数が1つ増える(R-01)。もう一度タップ → 元の数に戻る(R-02)
  - 8px を超えて縦に動かす → 位置だけ変わり、鳴らず、穴も変わらない(R-06)
  - 0.35 秒押し続ける → `#lensText` に音の名前が出る。1列ずらすと名前が変わり、離した所に開く(R-07)
  - ハンドルを押さえたまま別の指で紙に触れる → 位置も穴も変わらない
- [ ] **Step 2:** 実行して `NG` を確かめる
- [ ] **Step 3:** 実装する。開けた時は切る音・切りくず・`ToolKit.vibrate()`。「動きを減らす」では切りくずと歯の震えを出さない
- [ ] **Step 4:** 実行して `OK` を確かめる
- [ ] **Step 5:** commit「オルゴール: 穴を開ける・ふさぐ」

### Task 5: カードの保存と設定

**Files:** Modify `music-box-core.js`・`music-box.html`・`.js`・`.css`・両方の試験

**Interfaces — Produces:** `parseSave(text) → { cards, current, volume, guide } | null`(core。`version` が 1 でない・JSON でない・どれか1枚でも `parseCard` を通らない時は `null`)。要素 `#cardSelect`・`#newCardBtn`・`#deleteCardBtn`・`#volumeRange`

- [ ] **Step 1:** `tests/core` に `parseSave` の試験(正しい形・`'{'`・`version: 2`・壊れた1枚を含む)を足す。通し試験に次を足す:
  - 見本に穴を開ける → 自分のカードになり、`#cardSelect` で `twinkle` に戻すと元のまま
  - 開き直す → 穴・テープ・選んだカード・音量が残る(R-08)
  - 画面の向きを変える → 位置とカードが同じ
  - 10枚ある時は `#newCardBtn` が押せない。捨てる時は確かめ、やめれば残る
  - 壊れたデータで開く → `music-box-broken` に元の文が移り、`#problemText` に知らせが出て、見本を回せる
  - `localStorage.setItem` が失敗する → `#problemText` に理由が出て、回せる(R-11)
- [ ] **Step 2:** 実行して `NG` を確かめる
- [ ] **Step 3:** 実装する。穴を変えて 0.3 秒後にまとめて保存し、画面を離れる時は `ToolKit.addSave` で待たずに保存する。カードの名前は「カード 1」から順に付ける
- [ ] **Step 4:** 両方の試験が `OK`
- [ ] **Step 5:** commit「オルゴール: カードの保存と設定」

### Task 6: キーボードと読み上げ

**Files:** Modify `music-box.html`・`.js`・`.css`・`tests/scenarios/music-box.js`

- [ ] **Step 1:** 失敗する通し試験を書く(R-10): `#paper` で矢印キーと Enter → `#liveText`(`aria-live="polite"`)に「3行目 ソ 穴を開けました」の形で出て、ます目が変わる。`#crank` で右矢印 → 1行進んで鳴り、左矢印 → 戻る。`#crank` の `aria-valuenow` が行の番号になる
- [ ] **Step 2:** 実行して `NG` を確かめる
- [ ] **Step 3:** 実装する。選んでいるます目は、キーボードで使っている時だけ枠で見せる
- [ ] **Step 4:** 実行して `OK` を確かめる
- [ ] **Step 5:** commit「オルゴール: キーボードと読み上げ」

### Task 7: 仕上げ

**Files:** Modify `app-icon-music-box.svg`、`lang/en.json`、`tests/README.md`、`docs/design/music-box.md`・`index.md`

- [ ] **Step 1:** アイコン(穴の開いた紙とハンドル)を描き、設定に「仕組み」の説明を入れる(歯が紙の穴で弾かれて鳴る事、音は計算で作っている事、実物との違い)
- [ ] **Step 2:** 英語の画面を開き、日本語が残っていないか確かめる。Prettier で整える
- [ ] **Step 3:** `node tests/core.js`、`node tests/smoke.js all`、`node tests/scenarios/music-box.js` がすべて `OK`
- [ ] **Step 4:** 設計書に「実装の記録」を書き、`tests/README.md` に試験の行を足す
- [ ] **Step 5:** commit して `music-box` に push。T-09(実機)は利用者に頼み、確認の後に `main` へ取り込む
