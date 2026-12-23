import { Text } from 'ink';
import { useState, useEffect } from 'react';
import { level, type Buddy } from '../personal/buddy.js';
import { mint } from './display.js';

export function Companion({ pet, mood }: { pet: Buddy; mood: string }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (process.env.CYT_REDUCED_MOTION === '1' || process.env.INK_SCREEN_READER === 'true') return;
    const timer = setInterval(() => setFrame(f => (f + 1) % 8), 480);
    return () => clearInterval(timer);
  }, []);
  const face = frame === 7 ? '-.-' : mood.match(/\((.*?)\)/)?.[1] ?? '^.^';
  const body = { cat: '/\\(' + face + ')/\\', bot: '[' + face + ']', owl: '<(' + face + ')>' }[pet.style];
  return <Text color={mint} wrap="truncate-end">  {body}{frame % 2 ? '~' : ' '} {pet.name} Lv.{level(pet)} · {mood.replace(/^\(.*?\) /, '')}</Text>;
}
