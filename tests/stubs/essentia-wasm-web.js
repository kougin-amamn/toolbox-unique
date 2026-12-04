/* 試験用の Essentia の WASM の代わり(画面の側で読む web 版。本物と同じく、呼ぶと Promise を返す) */
self.EssentiaWASM = function () {
  return Promise.resolve({ stub: true });
};
