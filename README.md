# toolbox-unique

サーバー無しで動く、HTML・CSS・JavaScript だけのツール集です。

## ツール

| ツール | フォルダ | 内容 |
| --- | --- | --- |
| チラつきチェッカー | [flicker-checker/](flicker-checker/) | 蛍光灯・LEDの明滅（フリッカー）をカメラの縞模様で調べます |

## 構成

```
index.html        ツール一覧（tools.json を読み込んで表示）
tools.json        ツールの一覧データ
flicker-checker/  チラつきチェッカー
```

ツールを追加するときは、フォルダを作って `tools.json` に1件追加します。

## 動かし方

カメラを使うツールは https か localhost で開く必要があります。

- 公開：GitHub Pages などの https で配信します
- 手元で試す：このフォルダで `python3 -m http.server` を実行し、`http://localhost:8000` を開きます
