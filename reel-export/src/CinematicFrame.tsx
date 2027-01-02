import { useLayoutEffect, useRef } from 'react';
import { cancelRender, continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

/** Local deterministic WebGL scene. Waits for the scene to acknowledge each rendered frame. */
export default function CinematicFrame({ file }: { file: string }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  useLayoutEffect(() => {
    const handle = delayRender(`Cinematic frame ${frame}`);
    let completed = false;
    const finish = () => { if (!completed) { completed = true; continueRender(handle); } };
    const send = () => iframe.current?.contentWindow?.postMessage({ type: 'fretwise-frame', frame, fps }, '*');
    const receive = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow) return;
      if (event.data?.type === 'fretwise-ready') {
        if (!event.data.ok) cancelRender(new Error('WebGL hand scene unavailable'));
        else send();
      }
      if (event.data?.type === 'fretwise-rendered' && event.data.frame === frame) {
        if (!event.data.ok) cancelRender(new Error(event.data.error || 'Cinematic frame failed'));
        else finish();
      }
    };
    window.addEventListener('message', receive);
    const retry = window.setInterval(() => { if (!completed) send(); }, 250);
    send();
    return () => { window.removeEventListener('message', receive); window.clearInterval(retry); finish(); };
  }, [frame, fps]);
  return <iframe ref={iframe} title="Cinematic fretboard" src={`${staticFile(file)}?render=1`} style={{ width: '100%', height: '100%', border: 0, display: 'block', background: '#0b0c0f' }} />;
}
