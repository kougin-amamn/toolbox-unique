---
type: Guide
title: "サイトの構成"
description: "フォルダ・読み込み順・一覧(index-data.json)・ランチャー・公開の仕組み"
tags: ["構成", "公開"]
status: stable
resource: "index-data.json"
---

# サイトの構成(フォルダ・読み込み順・一覧・ランチャー・公開)

## フォルダ

```
(リポジトリの根 = サイトの根)
├── index.html / index.css / index.js   一覧ページ(icons/app-icon-home.svg)
├── index-data.json       ツールの一覧(これだけが一覧の元)
├── og-image.png          共通の OGP 画像(1200×630)
├── wrangler.jsonc / .assetsignore   Cloudflare の公開設定(公開しない)
├── common/               共通部品(ここにだけ置き、ツールにコピーしない)
│   ├── log.js            全ページ・最初に読む: ログ・log.step・押下の自動ログ
│   ├── env.js            全ページ: 端末・ブラウザ・接続の判定(window.Env)
│   ├── site.css / site.js / themes.json   全ページ: 配色・ヘッダ・テーマ・カラーテーマ・環境情報・デバッグ画面
│   ├── tool.css / tool-kit.js             ツールだけ: 土台・ToolKit・設定シート・戻るボタン
│   └── device.js         ツールだけ: 端末の機能(tool-kit.js が読む。HTML に書かない)
├── tools/<slug>/         ツールごと(slug は英小文字とハイフン)
│   ├── <slug>.html / .css / .js / app-icon-<slug>.svg
│   ├── <slug>-core.js    DOM を使わない計算(Node で試す。ある時だけ)
│   └── <slug>-<役割>.js / <slug>-data.json(要る時だけ)
├── launchers/            ツールを呼ぶ画面(デスクトップ風)と launcher-common.js
├── docs/                 文書(公開しない)
├── tests/                試験(公開しない)
└── scripts/              道具とひな形(公開しない)
```

- ツールは `../../common/<ファイル>` と、自分の `./ファイル` だけを参照する。`../` は common とサイトの根(`index-data.json`・`og-image.png`)にだけ使い、ほかのツールのフォルダには入らない(サブフォルダに置いても動くように相対パスにする)。
- 大きくなって役割が混ざったら `<slug>-<役割>.js` に分ける(ピアノは `piano-core.js` と `piano.js`)。変わるデータ(一覧・辞書)は JSON にして fetch する。ブラウザが自分で読むファイル(AudioWorklet・Web Worker)も別ファイル。

## 読み込み順(ひな形どおり)

`<head>`: `site.css` → `tool.css` → `<slug>.css`

`<body>` の最後: CDN のライブラリ → `log.js` → `env.js` → `site.js` → `tool-kit.js`(→ `device.js` を自分で読む)→ 読み込み確認 → core・データ → `<slug>.js`

ランチャーと一覧ページは `log.js` → `env.js` → `site.js`(tool-kit.js は読まない)。

読み込み確認(ひな形にある `(window.ToolKit && window.ToolKit.media) || …`、ランチャーと一覧は `window.log || …`)は、共通ファイルが読めない時(スマホでファイルを直接開いた時など)に画面の先頭へ案内を出すだけ([design/page-base.md](./design/page-base.md))。ヘッダのテーマ・デバッグ・カラーテーマ・環境情報のボタンは `site.js` が足すので HTML に書かない。

## 一覧(index-data.json)

1行1ツールの JSON(JS に埋め込まない)。**言語によらない情報だけ**を持つ(並び順・分類・札・slug。2026-11-17)。新しいツールは自分の分類の並びに1行足す。

```json
{"cat": "invisible", "slug": "flicker-checker", "tags": ["needs-camera", "needs-https"]}
```

- 名前と説明は `lang/<言語>.json` の `tools.<slug>.title` / `desc` だけに書く(日本語も `lang/ja.json`)。ここには書かない(試験 `tests/core/lang.test.js` が見る)。
- `tags` は任意(無ければ書かない)。`href` / `icon` は省くと `tools/<slug>/<slug>.html` と `tools/<slug>/app-icon-<slug>.svg`。
- 札(画面の文は `lang` の `tags`): `needs-camera`(要 カメラ) / `needs-microphone`(要 マイク) / `needs-location`(要 位置情報) / `needs-sensor`(要 センサー) / `needs-https`(要 https) / `needs-internet`(要 外部通信)。**「オフライン可」は付けない**(オフラインは目標にしない)。
- 分類(この順。画面の文は `lang` の `categories`): `invisible`(見えないものを調べる) / `experiment`(実験・遊び) / `odd`(ちょっと変わった道具)。変わり種のツールに合わせて smartools から変えた(2026-12-02)
- 一覧ページは分類ごとに出てきた順に並べ、カードに名称・説明・タグを出す(英名は出さない。多言語化で英語の画面があるため。2026-11-15)(カードは `data-log` に名称)。描画の作りは変えない。

## head と SEO

ひな形の `{{…}}` を埋める。説明は70〜120字で機能と特徴を具体的に、meta・og・ld+json の3か所を同じにする。機能が変わったら3か所とも直す。別名(日本語・英語)を title・説明・`alternateName` に入れる。オフライン対応はうたわない。

## ランチャー

- ランチャーは一覧(index.html)とデスクトップ風(`launchers/launcher-desktop.html`)だけ。3D ランチャーは置かない(2026-12-02。[service-concept.md](./service-concept.md))。
- 一覧のヘッダと「表示・並び順」の行は、下へ動かしても上に残る(説明の文だけ流れる)。
- 一覧の上の「表示」の選ぶ欄(プルダウン)に、`launchers/launchers.json` のランチャーが並び、選ぶとそのランチャーを開く。
- `launcher-common.js` だけが一覧とツールの場所を知っている(`ROOT='../'`)。一覧のアイコンは `Launcher.markEl(tool)`(SVG、読めない時は文字)を使い、自分で描かない。デスクトップのアイコン名は日本語名だけ(`nameOf`)。
- 各ランチャーは開いた時に `localStorage['launcher-return'] = {href, title}` を保存し、ツールの戻るボタン(tool-kit.js)がそこへ戻る。title は h1 の日本語の部分だけ。ツールに個別の戻るボタンやリンクを足さない。
- 操作ログは自動(一覧のパネルは `data-log-group="一覧"`、一覧のリンクは `data-log=<名前>`)。手で書くのはキー操作とデスクトップのメニュー項目だけ。
- デスクトップ風ランチャーはアイコンの位置とフォルダ(`folders: [{id, name, tools: [slug…]}]`、1ツールは1フォルダまで)を `launcher-desktop-core.js` で localStorage に保存する。
- ランチャーのファイル名を変える時は localStorage のキー(`launcher-desktop-state` など)を変えない。

## 公開

- 公開先: https://toolbox-unique.kougin-amann.workers.dev/
- リポジトリ `kougin-amamn/toolbox-unique` の `main` に push すると、Cloudflare(Workers の静的配信、`wrangler.jsonc`)が公開する。Cloudflare 側は利用者が設定した(Workers & Pages → GitHub → `toolbox-unique`、`npx wrangler deploy`)。smartools と同じ(2026-12-02)。
- 公開しない物は `.assetsignore` に書く(`docs`・`tests`・`scripts` など)。
- `wrangler.jsonc` を消さない。無いと wrangler が自動設定でサイトの種類を推測し、組み立てに失敗することがある(Jekyll と誤った。2026-12-02)。
- どのページも相対パスで参照する(`/` から始まるパスを使わない)。
