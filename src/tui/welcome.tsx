import { homedir } from 'node:os';
import { memo } from 'react';
import { Box, Text, useIsScreenReaderEnabled } from 'ink';
import stringWidth from 'string-width';
import { level, type Buddy } from '../personal/buddy.js';
import { clean, gold, lilac, mint, muted } from './display.js';

const letters = [
  ' ▄██████▄  ██    ██  ████████',
  '██▀    ▀▀  ▀█▄  ▄█▀     ██',
  '██          ▀████▀      ██',
  '██▄    ▄▄     ██        ██',
  ' ▀██████▀     ██        ██',
];
const shades = ['#9df4dc', '#7be9cf', mint, '#49c7bd', '#39b2b3'];
const portraits = {
  cat: [
    ' ▄▄        ▄▄',
    ' █▀█▄▄▄▄▄▄█▀█',
    ' █  ▄    ▄  █',
    <>█ <Text color="#ffacaa">▀</Text> ▀ ▀▀ ▀ <Text color="#ffacaa">▀</Text> █</>,
    ' ▀▀▄▄▄▄▄▄▄▄▀▀',
  ],
  bot: [
    '      ██',
    ' ▄▄▄▄▄██▄▄▄▄▄',
    ' █ ▄▄▄  ▄▄▄ █',
    '█  ▀▀▀  ▀▀▀  █',
    ' ▀▀▀▀▀▀▀▀▀▀▀▀',
  ],
  owl: [
    '▄▄          ▄▄',
    ' █▀▀▀▀▄▄▀▀▀▀█',
    '█ ▐██▌  ▐██▌ █',
    ' █ ▀▀ ▀▀ ▀▀ █',
    '  ▀▀▄▄▄▄▄▄▀▀',
  ],
};

// The three paths meet at the same nodes at every terminal width.
function Timeline({ width }: { width: number }) {
  const span = Math.floor((width - 9) / 2);
  const rail = '─'.repeat(span);
  const branch = rail + '○' + rail;
  return <Box flexDirection="column" width={width}>
    <Text color={lilac}>{'   ╭' + branch + '╮'}</Text>
    <Text color={lilac}>{'   │' + ' '.repeat(branch.length) + '│'}</Text>
    <Text color={mint}>{'───●' + rail + '◆' + rail + '●───'}</Text>
    <Text color={gold}>{'   │' + ' '.repeat(branch.length) + '│'}</Text>
    <Text color={gold}>{'   ╰' + branch + '╯'}</Text>
  </Box>;
}

const Banner = memo(function Banner({ width, style }: { width: number; style: Buddy['style'] }) {
  const gap = width - 47;
  return <Box marginY={1} justifyContent="center">
    <Box width={32} flexDirection="column">
      {letters.map((row, i) => <Text key={i} color={shades[i]}>{row}
        {i === 4 && <Text color={lilac}> ▄▄▄</Text>}
      </Text>)}
    </Box>
    {gap >= 13 && <Timeline width={gap}/>}
    <Box marginLeft={1} width={14} flexDirection="column">
      {portraits[style].map((row, i) => <Text color={mint} key={i}>{row}</Text>)}
    </Box>
  </Box>;
});

type WelcomeProps = {
  cols: number; rows: number; path: string; model: string; mode: string;
  issue?: string; startup?: string; buddy?: Buddy;
};

export function Welcome({ cols, rows, path, model, mode, issue, startup, buddy }: WelcomeProps) {
  const reader = useIsScreenReaderEnabled() || process.env.INK_SCREEN_READER === 'true';
  const home = homedir();
  const location = clean(path === home ? '~' : path.startsWith(home + '/') ? '~' + path.slice(home.length) : path);
  const notices = [issue, startup].flatMap(value => value ? [clean(value)] : []);
  const noticeRows = notices.flatMap(value => value.split('\n')).reduce((n, line) =>
    n + Math.max(1, Math.ceil(stringWidth(line) / Math.max(1, cols - 2))), 0);
  const wide = !reader && cols >= 51 && rows >= 16 + noticeRows;
  const hour = new Date().getHours();
  const greeting = hour < 5 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
  const pet = buddy?.enabled ? buddy : undefined;
  const caption = pet ? 'CYT · ' + clean(pet.name) + ' Lv.' + level(pet) : 'CYT Harness';
  const route = clean(mode) + ' · ' + clean(model);
  const question = startup ? '先看看工作区？' : '从哪儿开始？';
  const space = cols - stringWidth(caption + route) - 6;
  const hello = wide && space >= stringWidth(greeting + question) + 5 ? greeting + '，' + question
    : wide && space >= stringWidth(greeting) + 3 ? greeting : '';
  return <Box flexDirection="column" paddingX={1}>
    {wide && <Banner width={Math.min(85, cols - 4)} style={pet?.style ?? 'cat'}/>}
    <Box justifyContent="space-between" flexDirection={space >= 0 ? 'row' : 'column'}>
      <Text wrap="truncate-end">
        <Text color={mint} bold>{caption}</Text>
        {hello && <Text>   {hello}</Text>}
      </Text>
      <Text color={mode === 'private' || issue ? gold : lilac} wrap="truncate-middle">{route}</Text>
    </Box>
    <Text color={muted} wrap="truncate-middle">{location}</Text>
    {notices.map((value, index) => <Text key={index} color={gold}>{value}</Text>)}
  </Box>;
}
