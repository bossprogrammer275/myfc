import { useEffect, useRef, useState } from 'react';
import { FootballScene, type HudSnapshot } from './engine/FootballScene';

const EMPTY_HUD: HudSnapshot = {
  status: 'Preparing test scene…',
  playerSpeed: 0,
  ballSpeed: 0,
  distanceToBall: 0,
  movement: 'Idle',
};

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hud, setHud] = useState<HudSnapshot>(EMPTY_HUD);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const game = new FootballScene(canvas, setHud);

    void game.start().catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : 'Unknown engine error';
      setHud((current) => ({
        ...current,
        status: message,
      }));
    });

    return () => game.dispose();
  }, []);

  return (
    <main className="game-shell">
      <canvas ref={canvasRef} className="game-canvas" aria-label="3D football player test field" />

      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">M</span>
          <div>
            <strong>MYFC</strong>
            <span>PLAYER LAB / TEST 001</span>
          </div>
        </div>
        <div className="connection">
          <span className="status-dot" />
          <span>{hud.status}</span>
        </div>
      </header>

      <section className="hud-panel" aria-live="polite">
        <div className="panel-heading">
          <span>LIVE TELEMETRY</span>
          <span className="test-tag">MOVEMENT TEST</span>
        </div>
        <div className="metrics">
          <div className="metric">
            <span>PLAYER SPEED</span>
            <strong>{hud.playerSpeed.toFixed(1)} <small>m/s</small></strong>
          </div>
          <div className="metric">
            <span>BALL SPEED</span>
            <strong>{hud.ballSpeed.toFixed(1)} <small>m/s</small></strong>
          </div>
          <div className="metric">
            <span>BALL DISTANCE</span>
            <strong>{hud.distanceToBall.toFixed(2)} <small>m</small></strong>
          </div>
          <div className="metric">
            <span>MOVEMENT</span>
            <strong className="movement-value">{hud.movement}</strong>
          </div>
        </div>
      </section>

      <aside className="controls-panel">
        <div className="panel-heading">
          <span>CONTROLS</span>
          <span className="test-tag">KEYBOARD</span>
        </div>
        <div className="control-row"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>Move player</span></div>
        <div className="control-row"><kbd>ALT</kbd><span>Walk slowly</span></div>
        <div className="control-row"><kbd>SHIFT</kbd><span>Sprint</span></div>
        <div className="control-row"><kbd>SPACE</kbd><span>Right-foot kick</span></div>
        <div className="control-row"><kbd>E</kbd><span>Left-foot kick</span></div>
        <div className="control-row"><kbd>R</kbd><span>Reset player and ball</span></div>
        <p className="hint">Keep the ball close while moving to test automatic foot touches. The ball remains a Rapier rigid body.</p>
      </aside>

      <footer className="footer-note">
        <span>ONE PLAYER</span><i /> <span>ONE BALL</span><i /> <span>RAPIER PHYSICS</span>
      </footer>
    </main>
  );
}
