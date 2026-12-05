/* 保存容量メーターの計算の試験(docs/design/storage-meter.md の T-01) */
const a = require('assert');
const C = require('../../tools/storage-meter/storage-meter-core');

a.deepStrictEqual(
  [0, 1023, 1024, 1536, 10 * 1024 * 1024, 5.5 * 1024 ** 3, NaN, -5].map(C.bytesTextOf),
  ['0 B', '1023 B', '1.0 KB', '1.5 KB', '10 MB', '5.5 GB', '0 B', '0 B'],
  '単位の書き方',
);
a.strictEqual(C.percentTextOf(0, 1000), '0%', '使っていない');
a.strictEqual(C.percentTextOf(72 * 1024, 10 * 1024 ** 3), '0.01% 未満', 'とても小さい');
a.strictEqual(C.percentTextOf(5, 100), '5.00%', '10% 未満は小数 2 桁');
a.strictEqual(C.percentTextOf(55, 100), '55.0%', '10% 以上は小数 1 桁');
a.strictEqual(C.percentTextOf(5, 0), null, '上限が分からない');
a.deepStrictEqual(
  C.detailRowsOf({ caches: 10, indexedDB: 300, other: 20 }),
  [
    { key: 'indexedDB', label: 'IndexedDB', bytes: 300 },
    { key: 'other', label: 'other', bytes: 20 },
    { key: 'caches', label: 'キャッシュ(Cache Storage)', bytes: 10 },
  ],
  '内訳は多い順、知らない名前はそのまま',
);
a.deepStrictEqual(C.detailRowsOf(undefined), [], '内訳が無い');
