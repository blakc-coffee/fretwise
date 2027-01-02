import { Composition } from 'remotion';
import Reel, { durationFor, type ReelProps } from './Reel.tsx';

export default function Root() {
  return <Composition id="Reel" component={Reel} width={1080} height={1920} fps={30} durationInFrames={90} defaultProps={{ song: 'am', startTick: 0 } as ReelProps} calculateMetadata={({props}) => ({ durationInFrames: durationFor(props, 30) })} />;
}

