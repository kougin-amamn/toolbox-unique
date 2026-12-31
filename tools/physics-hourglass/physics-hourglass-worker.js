/* 砂時計の計算を画面とは別に進める Worker。HourglassCore を使い、1/30 秒ごとに粒の位置を送る。
   受け取る物: create(細かさ。番号か、自動なら null)・run(進めるか)・gravity(重力の向き)・flip(ひっくり返す)・free(使い終わった入れ物) */
importScripts('./physics-hourglass-core.js');
(function () {
  'use strict';
  const Core = self.HourglassCore,
    STEP_MS = Core.STEP_SECONDS * 1000;
  let simulation = null,
    isRunning = false,
    isLooping = false,
    turn = 0,
    nextStep = 0,
    gravity = [0, 1, 0],
    restGravity = gravity,
    free = [];

  /* いちばん粗い段を少し動かして、1回にかかる時間を測る。初めの数回は準備で遅いので捨てる */
  function measuredLevelOf() {
    const trial = Core.createSimulation(Core.LEVELS[Core.LEVELS.length - 1]);
    trial.flip(0);
    const from = performance.now();
    for (let i = 0; i < 20; i++) trial.step(0, 1, 0);
    return Core.levelFor((performance.now() - from) / 20);
  }

  function sendFrame() {
    const particles = free.pop();
    if (!particles) return;
    simulation.writeParticles(particles);
    postMessage(
      {
        type: 'frame',
        turn,
        particles,
        released: simulation.releasedOf(),
        isDone: simulation.isDone(),
      },
      [particles.buffer],
    );
  }

  function loop() {
    if (!isRunning || simulation.isResting()) {
      isLooping = false;
      restGravity = gravity;
      return;
    }
    let steps = 0;
    while (steps < 2 && performance.now() >= nextStep) {
      simulation.step(...gravity);
      nextStep += STEP_MS;
      steps++;
    }
    /* 計算が追いつかない時は、遅れを取り戻そうとせず、その分ゆっくり進める */
    nextStep = Math.max(nextStep, performance.now() - STEP_MS);
    if (steps) sendFrame();
    setTimeout(loop, Math.max(0, nextStep - performance.now()));
  }
  function startLoop() {
    if (isLooping || !isRunning || !simulation) return;
    isLooping = true;
    nextStep = performance.now();
    loop();
  }

  self.onmessage = ({ data }) => {
    if (data.type === 'create') {
      const level = data.level === null ? measuredLevelOf() : data.level;
      simulation = Core.createSimulation(Core.LEVELS[level]);
      turn = data.turn;
      free = [0, 1, 2].map(() => new Float32Array(simulation.count * 4));
      postMessage({ type: 'created', level });
      sendFrame();
    } else if (data.type === 'free') {
      if (data.particles.length === simulation.count * 4) free.push(data.particles);
    } else if (data.type === 'run') {
      isRunning = data.isRunning;
    } else if (data.type === 'gravity') {
      gravity = data.gravity;
      /* 手に持った時の細かな揺れでは起こさない。休んだ時の向きから大きく変わった時だけ起こす */
      if (simulation.isResting() && Math.hypot(...gravity.map((g, i) => g - restGravity[i])) > 0.08)
        simulation.wake();
    } else if (data.type === 'flip') {
      simulation.flip(data.axis);
      turn = data.turn;
      sendFrame();
    }
    startLoop();
  };
})();
