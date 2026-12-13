---
type: Log
title: "決定の履歴"
description: "サイト全体に関わる決定を日付順に。今の決まりは各文書が正で、ここは「なぜそうなったか」を追うための記録"
---

# 決定の履歴

サイト全体に関わる決定を、新しい順に書きます。今の決まりは各文書(`ui.md`・`site.md` や設計書)が正です。ここは、なぜそうなったかを後から追うための記録です。1つの設計書の中だけの決定は、その設計書の「決めてほしいこと」「実装の記録」に書きます。

2026-12-01 より前の決定(共通部品・配色・ログ・多言語化など)は、引き継ぎ元の [smartools の決定の履歴](https://github.com/kougin-amamn/smartools/blob/main/docs/log.md) にあります。

## 2026-12-13

- カラーテーマ(ヘッダのカラーボタンで配色を選ぶ機能)をなくした。利用者の決定: このサービスは独自性をうたうので、配色を選ばせず、案A 紺紫×ミントの1つにする。`common/site.js` のカラーテーマの処理・`common/themes.json`・`site.css` の一覧の見た目・`lang` の `site.colorTheme`・試験 `color-theme.js`・設計書 `design/color-theme.md` を消した。ライト⇄ダークのテーマは残す。環境情報の吹き出しが使っていた `.color-menu` は `.header-menu` に名前を変えた。以前に選んだ配色(`localStorage['site-color']`)は読まなくなる。smartools の `common/` とは、ここで分かれる。

## 2026-12-02

- smartools の共通の考え方・デザイン・仕様を引き継いだ(`common/`・`docs/`・`scripts/`・`tests/` の土台・`lang/`・一覧ページ)。引き継いだ時の smartools の版は `6f04b64`。
- コンセプトだけを「変わり種のツール」に変えた([service-concept.md](./service-concept.md))。定番の道具は smartools に置く。
- 3D ランチャー(本棚・美術館)は引き継がない。ランチャーは一覧とデスクトップ風だけ。
- 分類を変わり種に合わせて `invisible`(見えないものを調べる)・`experiment`(実験・遊び)・`odd`(ちょっと変わった道具)にした(AI が決めた。変えてよい)。
- 公開は smartools と同じ Cloudflare Workers の静的配信(`wrangler.jsonc`・`.assetsignore`)。初めは GitHub Pages 向けに `_config.yml` を置いたが、Cloudflare の自動設定が Jekyll のサイトと誤って組み立てに失敗したので、`wrangler.jsonc` を置いて `_config.yml` を消した([site.md](./site.md))。
- 最初のツールとして、チラつきチェッカーを型に合わせて作り直した([design/flicker-checker.md](./design/flicker-checker.md))。
