# 設計書の一覧

書く前に [設計書の型と書き方](./template.md) を読みます。新しい設計書を書いたら、ここに1行足します。

## 共通部品

* [ログの仕組み](./log-system.md) - ログの仕組み(common/log.js・autolog.js)
* [環境の判定](./env.md) - OS・ブラウザ・端末の判定と環境情報の表(common/env.js)
* [端末の機能](./device.md) - 振動・コピー・カメラ・センサーなどの部品(common/device.js)
* [ページの土台](./page-base.md) - ヘッダのボタンと読み込み確認(common/site.js・各ページの HTML)
* [Material 3 Expressive に合わせた見た目](./m3-expressive.md) - 色・形・動き・文字の共通トークン(common/site.css・tool.css)。段 1 は確認中
* [ツールの並べ替え](./tool-sort.md) - 一覧の並び順(分類・最近・よく使う・名前。common/tool-usage.js)
* [多言語化(日本語・英語)](./i18n.md) - 画面の文の言語(lang/*.json・common/i18n.js)
* [ページを離れる時の終了処理](./page-exit.md) - 画面を離れる時の保存と後片付け(common/device.js)。段 2 まで実装
* [ブラウザの対応と許可の確認](./support-check.md) - Env.supports・Env.permissionOf(common/env.js)

## ツール

* [チラつきチェッカー](./flicker-checker.md) - 照明のチラつき(フリッカー)をカメラの縞模様で調べる(tools/flicker-checker)
* [筆跡診断](./handwriting-diagnosis.md) - 画面に書いた字の書き方を測り、書き癖カルテ・筆跡鑑定の項目・筆跡診断を出す(設計中)
* [印象派アトリエ](./impressionist.md) - 写真から光・色・形の流れを読み取り、筆触を重ねて印象派風の絵に描き直す(設計中)
* [ほかの道具への切り替え](./tool-switcher.md) - ツールのページのヘッダから、別の道具へ直接移る(common/tool-kit.js)
* [ビート解析](./beat-analyzer.md) - 曲の拍の時刻とテンポを自前の解析で求め、再生に合わせた光・波形・テンポの変化・拍の一覧で見せる(tools/beat-analyzer)
* [デフォルメ工房](./deform-studio.md) - 画像を平らな色の面にし、形を単純に・輪郭線を太く・選んだ所を大きく(小さく)ゆがめてデフォルメする(tools/deform-studio)
* [砂時計](./physics-hourglass.md) - 「アナログをデジタルに」。端末を逆さにすると、1粒ずつ計算した砂が約3分で落ちる木製の砂時計(tools/physics-hourglass)
* [オルゴール](./music-box.md) - 「アナログをデジタルに」。紙のカードに穴を開け、ハンドルを指で回して鳴らす15音の手回しオルゴール(tools/music-box)
* [オルゴールの実装計画](./music-box-plan.md) - オルゴールを作る手順(7つの作業と、その試験)

## 引き継いだ設計書について

共通部品の設計書は [smartools](https://github.com/kougin-amamn/smartools/tree/main/docs/design) から写した物です(2026-12-02)。中の「実装の記録」や 3D ランチャーの話は、smartools での記録として残しています。smartools のツールとランチャーの設計書は写していません。
