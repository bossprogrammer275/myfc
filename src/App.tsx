import { useEffect, useRef, useState } from 'react';
import { FootballScene, type HudSnapshot } from './engine/FootballScene';

const EMPTY_HUD: HudSnapshot = {
  status: 'Preparing test scene…',
  playerSpeed: 0,
  ballSpeed: 0,
  distanceToBall: 0,
  movement: 'Idle',
  possession: false,
  animationStatus: 'FBX clips loading…',
};

const LOCOMOTION_PREVIEWS = [
  ['idle', 'Idle'],
  ['walk', 'Walk'],
  ['jog', 'Jog'],
  ['run', 'Run'],
  ['sprint', 'Sprint'],
  ['dribble', 'Dribble (jog fallback)'],
] as const;

const ACTION_PREVIEWS = [
  ['receive', 'Receive'],
  ['turnWithBall', 'Turn with ball'],
  ['header', 'Header'],
  ['passRight', 'Pass R'],
  ['passLeft', 'Pass L'],
  ['shootRight', 'Shoot R'],
  ['shootLeft', 'Shoot L'],
] as const;

function previewAnimation(key: string): void {
  window.dispatchEvent(
    new CustomEvent('myfc:animation-preview', { detail: key }),
  );
}

function changeSurface(surface: 'dry' | 'wet' | 'longGrass'): void {
  window.dispatchEvent(
    new CustomEvent('myfc:surface-change', { detail: surface }),
  );
}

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
          <span className="test-tag">PLAYER TEST</span>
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
            <span>POSSESSION</span>
            <strong className="movement-value">{hud.possession ? 'ON' : 'LOOSE'}</strong>
          </div>
        </div>
        <p className="animation-status">{hud.animationStatus}</p>
      </section>

      <aside className="controls-panel">
        <div className="panel-heading">
          <span>GAMEPLAY CONTROLS</span>
          <span className="test-tag">KEYBOARD</span>
        </div>
        <div className="control-row"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd><span>Move / face direction</span></div>
        <div className="control-row"><kbd>ALT</kbd><span>Walk slowly</span></div>
        <div className="control-row"><kbd>SHIFT</kbd><span>Sprint</span></div>
        <div className="control-row"><kbd>SPACE</kbd><span>Shoot with nearest foot</span></div>
        <div className="control-row"><kbd>E</kbd><span>Force left-foot shot</span></div>
        <div className="control-row"><kbd>Q</kbd><span>Pass with nearest foot</span></div>
        <div className="control-row"><kbd>G</kbd><span>Force left-foot pass</span></div>
        <div className="control-row"><kbd>H</kbd><span>Header when ball is close</span></div>
        <div className="control-row"><kbd>K</kbd><span>Knuckleball on next shot</span></div>
        <div className="control-row"><kbd>T</kbd><span>Turn with the ball</span></div>
        <div className="control-row"><kbd>R</kbd><span>Reset player and ball</span></div>
        <p className="hint">Approach a slow ball to take possession. The ball is held by a spring-damped foot socket, not parented to the player.</p>
      </aside>

      <aside className="animation-test-panel">
        <div className="panel-heading">
          <span>ANIMATION VISUAL TEST</span>
          <span className="test-tag">PREVIEW</span>
        </div>
        <span className="preview-caption">LOCOMOTION</span>
        <div className="animation-buttons locomotion-buttons">
          {LOCOMOTION_PREVIEWS.map(([key, label]) => (
            <button key={key} type="button" onClick={() => previewAnimation(key)}>
              {label}
            </button>
          ))}
        </div>
        <span className="preview-caption">FOOTBALL ACTIONS</span>
        <div className="animation-buttons">
          {ACTION_PREVIEWS.map(([key, label]) => (
            <button key={key} type="button" onClick={() => previewAnimation(key)}>
              {label}
            </button>
          ))}
        </div>
        <span className="preview-caption">BALL SURFACE PHYSICS</span>
        <div className="animation-buttons surface-buttons">
          <button type="button" onClick={() => changeSurface('dry')}>Dry</button>
          <button type="button" onClick={() => changeSurface('wet')}>Wet</button>
          <button type="button" onClick={() => changeSurface('longGrass')}>Long grass</button>
        </div>
      </aside>

      <footer className="footer-note">
        <span>ONE PLAYER</span><i /> <span>ONE BALL</span><i /> <span>240 HZ PHYSICS</span>
      </footer>
    </main>
  );
}
