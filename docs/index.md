---
okf_version: "0.2"
---

# 文書の一覧

このフォルダは、サイトを作る人(と AI)向けの文書の束です。考え方・デザイン・仕様は [smartools](https://github.com/kougin-amamn/smartools) から引き継いでいます(コンセプトだけ変えた。2026-12-02)。形は [OKF(Open Knowledge Format)](https://github.com/GoogleCloudPlatform/open-knowledge-format) に合わせ、各文書の先頭に `type`・`title`・`description` などを書きます。公開サイトには出しません。必要な物だけ読みます。

## 考え方

* [サービスコンセプト「ちょっと変わった道具を、確かに。」](./service-concept.md) - toolbox-unique が何のためにあり、何を大切にするか。いちばん上の考え方
* [デザインコンセプト「機能美」](./design-concept.md) - 見た目と操作の考え方(Material 3 Expressive に沿う)。サービスコンセプトの次に優先する

## 決まり

* [作業の進め方](./workflow.md) - 新しいツールの作り方と、設計書・試験をどこまでやるか
* [サイトの構成](./site.md) - フォルダ・読み込み順・一覧(index-data.json)・ランチャー・公開の仕組み
* [共通部品の使い方](./common.md) - common/ の部品(ToolKit・site.js がすること)を使う・直す時
* [画面の決まり](./ui.md) - 配色・ヘッダ・設定シート・ボタン・アイコンを作る時
* [ログの書き方](./logging.md) - ツールでログを書く時の決まり
* [名前の付け方](./naming.md) - 関数・変数・公開名の決まり(略さない)
* [ソースの整形](./format.md) - Prettier の設定と、整形しない物
* [ブラウザと端末の注意](./lessons.md) - カメラ・センサー・音・描画・iPhone など、つまずきやすい機能を使う時
* [用語集](./glossary.md) - 設計書と文書で使う言葉

## 設計書

* [設計書の一覧](./design/index.md) - アプリと共通部品の設計書(作る前に書く)と、その型

## 履歴

* [決定の履歴](./log.md) - サイト全体に関わる決定を日付順に(なぜそうなったかを後から追うため)

## ほか

* [試験の動かし方](../tests/README.md) - 試験の種類と動かし方(docs の束の外)
