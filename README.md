# toolbox-unique

ちょっと変わった道具を集めた、ブラウザだけで使えるツール集です。

- 公開: https://toolbox-unique.kougin-amann.workers.dev/(Cloudflare Workers。`main` に push すると公開。設定は `wrangler.jsonc`)
- 考え方・デザイン・仕様は [smartools](https://github.com/kougin-amamn/smartools) から引き継ぎ、コンセプトだけを「変わり種のツール」にしています。
- 作る人向けの文書は [docs/index.md](docs/index.md)、試験は [tests/README.md](tests/README.md) にあります。
- 新しいツールは `node scripts/new-tool.js <slug> <名称> <英名>` で作ります(手順は [docs/workflow.md](docs/workflow.md))。
