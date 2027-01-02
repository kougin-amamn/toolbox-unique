# 試験

公開しないフォルダです(`.assetsignore` で除外)。必要な物(Node・Python・Playwright と Chromium)は開発環境に入っている物を使います。CDN のライブラリは読み込まず、止めるか `stubs/` の偽物に差し替えます。

| コマンド | 確かめること | かかる時間の目安 |
| --- | --- | --- |
| `node tests/core.js` | 計算部分(`*-core.js` と `common/env.js`)の試験を全部(ほとんどは砂時計の計算) | 20秒 |
| `node tests/core.js env` | 名前が `env` で始まる試験だけ | 1秒 |
| `node tests/smoke.js tools/<slug>` | そのページの起動・昼夜のテーマ・テーマボタン・幅 390px・環境情報12行・エラーが無いこと | 1ページ2〜3秒 |
| `node tests/smoke.js all` | 一覧・ランチャー・全ツールで同じ確認 | 2〜3分 |
| `node tests/smoke.js tools/<slug> --logs` | 上に加えて、各ページのログを出す | — |
| `node tests/scenarios/flicker-checker.js` | チラつきチェッカー: 偽のカメラで、許可済みなら開いてすぐ測る・誤検出しない・ボタンの幅・校正の案内・英語の画面 | 10秒 |
| `node tests/scenarios/handwriting-diagnosis.js` | 筆跡診断: マウスで4つのお題を書き、書き直し・結果の3つの見出し・再生・もう一度・ログに座標が無い・英語の画面 | 15秒 |
| `node tests/scenarios/impressionist.js` | 印象派アトリエ(段4): 合成画像を描き終える・飛ばす・層ごと・比較・高さと法線の表示・保存・プリセットとスライダーと効果での描き直し・設定を覚える・仕組みの表示・取り消し・壊れた画像・WebGL2 が無い時・外への通信が無い | 90秒 |
| `node tests/scenarios/physics-hourglass.js` | 砂時計: 初めの画面・ひっくり返す・タップとドラッグ・時間を止める・色・細かさ・傾き・設定を覚える・WebGL2 が無い時・英語の画面 | 40秒 |
| `node tests/scenarios/music-box.js` | オルゴール: ハンドルで進む・戻る・鳴った数・穴を開ける・テープ・紙を送る・長押しの拡大・カードの保存と設定・壊れた保存データ・保存できない時・キーボード・英語の画面 | 50秒 |

出力は合格なら `OK <名前>` の1行、不合格なら理由を並べます。

## 中身

| 場所 | 役割 |
| --- | --- |
| `lib/harness.js` | サイトを http で配信し、ページを開いてログを集める共通部品(`launch()` → `open(パス, 設定)`) |
| `core/*.test.js` | 計算部分の試験(`assert` を使う。1ファイル1対象) |
| `scenarios/*.js` | ツールごとの通し試験 |
| `stubs/` | CDN のライブラリの偽物を置く所(今は無い。smartools の `tests/stubs/` を参考にする) |

## 書き足す時

- 計算部分を作ったら `core/<slug>.test.js` を足す。
- 画面の操作が複雑なツール(通信・カメラ・音)は `scenarios/<slug>.js` を足し、`lib/harness.js` の `open()` を使う。
